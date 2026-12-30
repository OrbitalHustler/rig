//! Reader authority lives with the observation, never in the prompt or worker.
use super::{CoreStore, IMPORTED, SavedName, codex::listener::history, working_directory};
use anyhow::{Context, Result, ensure};
use rig_rules::{Rows, Section, Time};
use rusqlite::{Connection, Transaction, params};
use serde_json::{Value, json};

pub(super) fn observe(
    tx: &Transaction,
    key: &str,
    rows: &Rows,
    prior: Option<rig_rules::Turn>,
    at: Time,
) -> Result<()> {
    let Some(turn) = rows.latest().turn else {
        return Ok(());
    };
    if prior == Some(turn)
        || rows.baseline == Some(turn.id)
        || matches!(turn.phase, rig_rules::Phase::Running(_))
    {
        return Ok(());
    }
    // Interrupted and cut turns go straight to the user, even in a team.
    // Other results are routed by together::record in the same transaction.
    let cut = rows.view(at).section == Some(Section::Interrupted);
    tx.execute(
        "INSERT OR IGNORE INTO summary(rig,thread,turn,phase,generation,due)
        SELECT s.rig,c.session,s.turn,s.phase,r.generation,
          CASE WHEN ? OR (SELECT count(*) FROM summary b WHERE b.rig=s.rig AND b.claimed IS NULL)>=4
          THEN ? ELSE ? END
        FROM see s JOIN conversations c USING(rig),reader r
        WHERE s.rig=? AND r.enabled",
        params![cut, at, at + 300, key],
    )?;
    Ok(())
}

pub(super) fn view(db: &Connection, now: Time, next: &mut Option<Time>) -> Result<Value> {
    let mut status=db.query_one(
        "SELECT enabled,count(claimed),coalesce(sum(input),0),coalesce(sum(cached),0),coalesce(sum(output),0),
         count(claimed)-count(input),count(lines) FROM reader LEFT JOIN summary
         ON date(claimed,'unixepoch','localtime')=date(?,'unixepoch','localtime')",
        [now],|r|Ok(json!({"enabled":r.get::<_,bool>(0)?,"calls":r.get::<_,u64>(1)?,
        "input":r.get::<_,u64>(2)?,"cached":r.get::<_,u64>(3)?,"output":r.get::<_,u64>(4)?,
        "delivered":r.get::<_,u64>(6)?,"unknown":r.get::<_,u64>(5)?,"lines":{},"pending":[],"incomplete":[]})))?;
    if status["calls"] != 0 {
        let midnight: Time = db.query_one(
            "SELECT unixepoch(?,'unixepoch','localtime','start of day','+1 day','utc')",
            [now],
            |r| r.get(0),
        )?;
        *next = Some(next.map_or(midnight, |d| d.min(midnight)));
    }
    let mut q = db.prepare(
        "SELECT c.number,a.lines,a.claimed FROM summary a JOIN conversations c
        ON c.rig=a.rig AND c.session=a.thread JOIN see s ON s.rig=a.rig
        AND s.turn=a.turn AND s.phase=a.phase JOIN reader r
        ON a.lines IS NOT NULL OR (r.enabled AND a.generation=r.generation)",
    )?;
    let mut rows = q.query([])?;
    while let Some(r) = rows.next()? {
        let key = r.get::<_, u64>(0)?.to_string();
        if let Some(lines) = r.get_ref(1)?.as_str_or_null()? {
            status["lines"][key] = serde_json::from_str(lines)?;
        } else {
            let field = if r.get::<_, Option<u64>>(2)?.is_none() {
                "pending"
            } else {
                "incomplete"
            };
            status[field].as_array_mut().unwrap().push(json!(key));
        }
    }
    Ok(status)
}

pub struct Reading {
    name_epoch: Option<i64>,
    id: i64,
    rig: String,
    pub input: Value,
    sources: Vec<(String, u64)>,
}

const CURRENT: &str = " FROM summary a JOIN reader r ON r.enabled AND r.generation=a.generation
    JOIN conversations c ON c.rig=a.rig AND c.session=a.thread
    JOIN see s ON s.rig=a.rig AND s.turn=a.turn AND s.phase=a.phase ";

impl CoreStore {
    pub(crate) fn set_summaries(&self, db: &mut Connection, enabled: bool) -> Result<Value> {
        let tx = db.transaction()?;
        if tx.execute(
            "UPDATE reader SET enabled=?,generation=generation+1 WHERE enabled<>?",
            [enabled, enabled],
        )? > 0
        {
            tx.execute("DELETE FROM summary WHERE claimed IS NULL", [])?;
        }
        tx.commit()?;
        self.see.changed();
        Ok(json!("applied"))
    }

    pub fn next_summary(&self) -> Result<Option<Reading>> {
        self.read_summary(history::excerpt)
    }

    fn read_summary(
        &self,
        read: impl FnOnce(&str, &str, &str, bool, &str, &str, bool) -> Result<history::Excerpt>,
    ) -> Result<Option<Reading>> {
        let mut db = self.writer()?;
        let target = {
            let mut stmt = db.0.prepare(&format!(
                "SELECT a.id,a.rig,c.root,c.cwd,c.session,a.turn,a.phase,c.{IMPORTED},
                NOT EXISTS(SELECT 1 FROM conversation_names WHERE rig=c.rig) AND NOT EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=c.rig),coalesce((SELECT epoch FROM chat_epoch WHERE rig=c.rig),0)
                {CURRENT} WHERE a.claimed IS NULL AND a.due<=unixepoch()
                ORDER BY a.due,a.id LIMIT 1"
            ))?;
            let mut rows = stmt.query([])?;
            let Some(row) = rows.next()? else {
                return Ok(None);
            };
            let cwd = working_directory(&db.0, row.get_ref(3)?.as_str()?, row.get(7)?)?;
            (
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                cwd,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, bool>(7)?,
                row.get::<_, bool>(8)?,
                row.get::<_, i64>(9)?,
            )
        };
        let (id, rig, root, cwd, thread, turn, phase, imported, unnamed, epoch) = target;
        let excerpt = read(&root, &cwd, &thread, imported, &turn, &phase, unnamed);
        let (input, sources) = match excerpt {
            Ok(v) => v,
            Err(e) => {
                db.0.execute("UPDATE summary SET due=unixepoch()+60 WHERE id=?", [id])?;
                return Err(e);
            }
        };
        let tx =
            db.0.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if tx.execute(
            &format!(
                "UPDATE summary SET claimed=unixepoch() WHERE id IN
            (SELECT a.id {CURRENT} WHERE a.id=? AND a.claimed IS NULL)"
            ),
            [id],
        )? == 0
        {
            return Ok(None);
        }
        tx.execute(
            "DELETE FROM summary WHERE rig=? AND claimed IS NULL AND id<?",
            params![rig, id],
        )?;
        tx.commit()?;
        self.see.changed();
        Ok(Some(Reading {
            name_epoch: unnamed.then_some(epoch),
            id,
            rig,
            input,
            sources,
        }))
    }

    pub fn finish_summary(&self, job: Reading, reply: Value) -> Result<()> {
        let mut db = self.writer()?;
        let tx =
            db.0.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let usage = &reply["usage"];
        if let (Some(input), Some(cached), Some(output)) = (
            usage["inputTokens"].as_u64(),
            usage["cachedInputTokens"].as_u64(),
            usage["outputTokens"].as_u64(),
        ) && cached <= input
        {
            tx.execute(
                "UPDATE summary SET input=?,cached=?,output=? WHERE id=?",
                params![input, cached, output, job.id],
            )?;
        }
        if tx
            .prepare(&format!("SELECT 1 {CURRENT} WHERE a.id=?"))?
            .exists([job.id])?
            && let Ok(lines) = job.lines(&reply["answer"])
        {
            tx.execute(
                "UPDATE summary SET lines=? WHERE id=?",
                params![lines.to_string(), job.id],
            )?;
            if let Some(epoch) = job.name_epoch
                && let Some(name) = reply["answer"]["title"]
                    .as_str()
                    .and_then(|s| SavedName::cli(s).ok())
            {
                tx.execute(
                    "INSERT OR IGNORE INTO conversation_names(rig,name) SELECT ?1,?2 WHERE NOT EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=?1) AND coalesce((SELECT epoch FROM chat_epoch WHERE rig=?1),0)=?3",
                    params![job.rig, name.0,epoch],
                )?;
            }
        }
        tx.commit()?;
        self.see.changed();
        self.publish(crate::versions::sequence(&db.0)?, None);
        Ok(())
    }
}

impl Reading {
    fn lines(&self, answer: &Value) -> Result<Value> {
        let mut result = json!({"partial":self.input["partial"]==true});
        for field in ["outcome", "needs", "next"] {
            let line = answer.get(field).context("Missing line")?;
            if field == "needs" && line.is_null() {
                continue;
            }
            let index = line["turn"]
                .as_u64()
                .and_then(|i| i.checked_sub(1))
                .context("Missing source")?;
            let (turn, at) = self.sources.get(index as usize).context("Unknown source")?;
            let text = line["text"].as_str().context("Missing text")?.trim();
            ensure!(
                !text.is_empty()
                    && text.chars().count() <= 160
                    && !text.chars().any(super::label_control)
            );
            result[field] = json!({"turn":turn,"at":at,"text":text});
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pages::Pages;
    use std::{fs::File, path::Path};
    fn open(dir: &Path) -> Result<CoreStore> {
        CoreStore::open(dir, File::open(dir)?)
    }
    fn add(db: &Connection, turn: &str) -> Result<()> {
        db.execute("UPDATE see SET turn=?", [turn])?;
        db.execute("INSERT INTO summary(rig,thread,turn,phase,generation,due) SELECT rig,'chat',turn,phase,generation,0 FROM see,reader",[])?;
        Ok(())
    }
    fn read(store: &CoreStore) -> Result<Option<Reading>> {
        store.read_summary(|_, _, _, _, id, _, _| Ok((json!({}), vec![(id.into(), 42)])))
    }
    fn reply() -> Value {
        json!({"usage":{"inputTokens":500,"cachedInputTokens":110,"outputTokens":34},"answer":{"title":"Crate review",
        "outcome":{"turn":1,"text":"Packed."},"next":{"turn":1,"text":"Ship."},"needs":null}})
    }
    #[test]
    fn one_claim_and_current_citations_across_restart() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path();
        let mut db = Pages::open(&path.join("pages.sqlite"))?.0;
        db.execute_batch("INSERT INTO conversations(number,rig,cwd,account,root,session,provider) VALUES(1,'a','nodes/1','local','home','chat','codex');
        INSERT INTO see(rig,turn,phase) VALUES('a','1','{}')")?;
        let store = open(path)?;
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["enabled"],
            false
        );
        store.set_summaries(&mut db, true)?;
        add(&db, "1")?;
        let stale = store.read_summary(|_, _, _, _, _, _, _| {
            store.set_summaries(&mut db, false)?;
            store.set_summaries(&mut db, true)?;
            add(&db, "2")?;
            Ok((json!({}), vec![]))
        })?;
        assert!(stale.is_none());
        add(&db, "3")?;
        let status = || view(&db, super::super::codex::listener::now(), &mut None);
        assert_eq!(status()?["pending"], json!(["1"]));
        let lost = read(&store)?.unwrap();
        assert_eq!(status()?["incomplete"], json!(["1"]));
        drop(store);
        let store = open(path)?;
        assert!(read(&store)?.is_none());
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["unknown"],
            1
        );
        assert_eq!(status()?["incomplete"], json!(["1"]));
        add(&db, "4")?;
        assert_eq!(status()?["incomplete"], json!([]));
        store.finish_summary(lost, reply())?;
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["lines"],
            json!({})
        );
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["input"],
            500
        );
        let job = read(&store)?.unwrap();
        store.finish_summary(job, reply())?;
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["lines"]["1"]["outcome"]["turn"],
            "4"
        );
        let name = || {
            db.query_one("SELECT name FROM conversation_names", [], |r| {
                r.get::<_, String>(0)
            })
        };
        assert_eq!(name()?, "Crate review");
        add(&db, "5")?;
        let job = read(&store)?.unwrap();
        db.execute("UPDATE conversation_names SET name='Mine'", [])?;
        store.finish_summary(job, reply())?;
        assert_eq!(name()?, "Mine");
        add(&db, "6")?;
        let job = read(&store)?.unwrap();
        let mut invalid = reply();
        invalid["answer"]["next"]["turn"] = json!(2);
        store.finish_summary(job, invalid)?;
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["lines"],
            json!({})
        );
        assert_eq!(status()?["incomplete"], json!(["1"]));
        assert_eq!(status()?["unknown"], 0);
        assert_eq!(status()?["delivered"], 2);
        add(&db, "7")?;
        let job = read(&store)?.unwrap();
        store.set_summaries(&mut db, false)?;
        store.set_summaries(&mut db, true)?;
        store.finish_summary(job, reply())?;
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["lines"],
            json!({})
        );
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["calls"],
            5
        );
        assert_eq!(
            view(&db, super::super::codex::listener::now(), &mut None)?["output"],
            170
        );
        db.execute("DELETE FROM conversation_names", [])?;
        add(&db, "8")?;
        let job = read(&store)?.unwrap();
        db.execute_batch("INSERT INTO chat_title_lock VALUES('a'); DELETE FROM chat_title_lock")?;
        store.finish_summary(job, reply())?;
        assert!(!db.prepare("SELECT 1 FROM conversation_names")?.exists([])?);
        Ok(())
    }

    #[test]
    fn summary_usage_expires_at_next_local_midnight() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        crate::versions::startup(&mut db)?;
        db.execute_batch("INSERT INTO conversations(number,rig,cwd,account,root,session,provider) VALUES(1,'a','','','','chat','codex');
INSERT INTO summary(rig,thread,turn,phase,generation,due,claimed) VALUES('a','chat','1','{}',1,0,unixepoch('2026-03-08','utc'));")?;
        let (start, end): (Time, Time) = db.query_one(
            "SELECT unixepoch('2026-03-08','utc'),unixepoch('2026-03-09','utc')",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        let mut next = None;
        assert_eq!(view(&db, start, &mut next)?["unknown"], 1);
        assert_eq!(next, Some(end));
        next = Some(start + 5);
        view(&db, start, &mut next)?;
        assert_eq!(next, Some(start + 5));
        next = None;
        let status = view(&db, end, &mut next)?;
        assert_eq!(status["unknown"], 0);
        assert_eq!(status["calls"], 0);
        assert_eq!(next, None);
        Ok(())
    }
}
