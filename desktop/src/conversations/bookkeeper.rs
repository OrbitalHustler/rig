//! Core owns all writes. Forks propose changes and story highlights by local message index.
use super::*;
use codex::audit::{self, Message};
use std::{sync::Arc, time::Instant};

pub(super) fn schedule(
    db: &Connection,
    rig: &str,
    now: u64,
    compact: bool,
    window: Option<u64>,
) -> Result<()> {
    db.execute("INSERT INTO bookkeeping(rig,due,compact,window_size) VALUES(?1,?2+CASE WHEN ?3 THEN 0 ELSE 300 END,?3,?4)
        ON CONFLICT(rig) DO UPDATE SET generation=generation+1,
        compact=compact OR ?3, window_size=coalesce(?4,window_size),
        due=CASE WHEN ?3 THEN ?2 ELSE coalesce(due,max(?2,last_run+300)) END",
        params![rig,now,compact,window])?;
    Ok(())
}

pub(super) struct Job {
    pub rig: String,
    pub root: String,
    pub thread: String,
    pub cwd: String,
    pub imported: bool,
    generation: i64,
    compact: bool,
    pub catch_up: bool,
    pub cursor: Option<String>,
    pub window: Option<u64>,
    pub nodes: Value,
    pub naming: Value,
}

fn nodes_for(db: &Connection, rig: &str) -> Result<Value> {
    let mut q = db.prepare(
        "WITH candidates(node) AS (
        SELECT node FROM links WHERE rig=?1 UNION SELECT node FROM conversation_home WHERE rig=?1 UNION SELECT page FROM publication WHERE rig=?1)
        SELECT p.id,p.title,p.revision,l.id,l.ended IS NULL AND l.id IS NOT NULL,l.source,
         l.first_turn,l.last_turn,s.line,s.at,
         (SELECT turn FROM publication WHERE page=p.id AND rig=?1 ORDER BY revision DESC LIMIT 1),EXISTS(SELECT 1 FROM node_title_lock WHERE node=p.id),coalesce((SELECT epoch FROM node_epoch WHERE node=p.id),0)
        FROM candidates c JOIN pages p ON p.id=c.node
        LEFT JOIN links l ON l.id=(SELECT max(id) FROM links WHERE rig=?1 AND node=c.node)
        LEFT JOIN node_status s ON s.node=c.node WHERE p.deleted IS NULL ORDER BY p.id",
    )?;
    let rows = q.query_map([rig], |r| {
        Ok(
            json!({"node":r.get::<_,i64>(0)?,"title":r.get::<_,String>(1)?,
        "revision":r.get::<_,i64>(2)?,"visit":r.get::<_,Option<i64>>(3)?,"open":r.get::<_,bool>(4)?,
        "source":r.get::<_,Option<String>>(5)?,"first":r.get::<_,Option<String>>(6)?,
        "last":r.get::<_,Option<String>>(7)?,"status":r.get::<_,Option<String>>(8)?,
        "updated":r.get::<_,Option<u64>>(9)?,"editTurn":r.get::<_,Option<String>>(10)?,"titleLocked":r.get::<_,bool>(11)?,"epoch":r.get::<_,i64>(12)?}),
        )
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

fn next(db: &Connection) -> Result<Option<Job>> {
    let mut q=db.prepare(&format!("SELECT b.rig,c.root,c.session,c.cwd,c.{IMPORTED},b.generation,b.cursor,b.window_size,b.compact
        FROM bookkeeping b JOIN conversations c USING(rig)
        WHERE b.due<=unixepoch() AND c.provider='codex' AND c.session IS NOT NULL ORDER BY b.due LIMIT 1"))?;
    let mut rows = q.query([])?;
    let Some(r) = rows.next()? else {
        return Ok(None);
    };
    let rig: String = r.get(0)?;
    let imported = r.get(4)?;
    // Existing visit cursors predate stories. Include recent context once, even
    // if the visit cursor is already at the tip. Quiet reviews count too.
    let thread: String = r.get(2)?;
    let catch_up = !db.query_one(
        "SELECT EXISTS(SELECT 1 FROM book_log WHERE rig=?1 AND json_extract(metrics,'$.storyThread')=?2)",
        params![rig,thread], |row| row.get::<_,bool>(0))?;
    Ok(Some(Job {
        catch_up,
        nodes: nodes_for(db, &rig)?,
        naming:db.query_one("SELECT (SELECT name FROM conversation_names WHERE rig=?1),EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=?1),coalesce((SELECT epoch FROM chat_epoch WHERE rig=?1),0)",[&rig],|r|Ok(json!({"title":r.get::<_,Option<String>>(0)?,"locked":r.get::<_,bool>(1)?,"epoch":r.get::<_,i64>(2)?})))?,
        rig,
        root: r.get(1)?,
        thread,
        cwd: working_directory(db, r.get_ref(3)?.as_str()?, imported)?,
        imported,
        generation: r.get(5)?,
        cursor: r.get(6)?,
        window: r.get(7)?,
        compact: r.get(8)?,
    }))
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Change {
    node: i64,
    action: String,
    first: usize,
    last: usize,
    reason: String,
    status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    title: Option<String>,
}

fn line(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
}

fn apply(db: &Connection, job: &Job, messages: &[Message], c: &Change) -> Result<()> {
    let n = job
        .nodes
        .as_array()
        .unwrap()
        .iter()
        .find(|n| n["node"] == c.node)
        .context("Unknown node")?;
    ensure!(
        (n["source"] != "manual" || c.action == "status")
            && c.first <= c.last
            && c.last < messages.len()
            && line(&c.reason)
    );
    let first = &messages[c.first];
    let last = &messages[c.last];
    ensure!(first.at <= last.at);
    let open = n["open"] == true;
    let visit = n["visit"].as_i64();
    let rig = &job.rig;
    match c.action.as_str() {
        "open" | "visit" if !open => {
            if let Some(cursor) = &job.cursor
                && let Some(processed) = messages.iter().position(|m| &m.key() == cursor)
            {
                ensure!(c.last > processed, "Replayed visit");
            }
            let closed = c.action == "visit";
            ensure!(n["last"].as_str().is_none_or(|t| t <= first.turn.as_str()));
            db.execute("INSERT INTO links(rig,node,initial,source,reason,opened,first_turn,first_item,ended,last_turn,last_item)
                VALUES(?,?,0,'bookkeeper',?,?,?,?,?,?,?)",params![rig,c.node,c.reason,first.at,first.turn,first.id,
                closed.then_some(last.at),closed.then_some(&last.turn),closed.then_some(&last.id)])?;
        }
        "close" if open => {
            ensure!(n["first"].as_str().is_none_or(|t| t <= last.turn.as_str()));
            ensure!(
                db.execute(
                    "UPDATE links SET ended=?,last_turn=?,last_item=?,source='bookkeeper',reason=?
                WHERE id=? AND ended IS NULL",
                    params![last.at, last.turn, last.id, c.reason, visit]
                )? == 1
            );
        }
        "status" if c.status.is_some() => (),
        _ => anyhow::bail!("Invalid visit"),
    }
    let proposal = c
        .title
        .as_deref()
        .and_then(|t| SavedName::cli(t).ok())
        .map(|n| n.0)
        .filter(|t| n["titleLocked"] == false && n["title"] != *t);
    db.execute("INSERT INTO node_observation(node,rig,at,fact,proposed) VALUES(?,?,unixepoch(),?,?)
       ON CONFLICT(node,rig) DO UPDATE SET at=excluded.at,fact=excluded.fact,proposed=excluded.proposed",
       params![c.node,rig,c.status.as_ref().unwrap_or(&c.reason),proposal])?;
    if let Some(status) = &c.status {
        ensure!(line(status));
        db.execute(
            "INSERT INTO node_status(node,line,rig,at) VALUES(?,?,?,unixepoch())
            ON CONFLICT(node) DO UPDATE SET line=excluded.line,rig=excluded.rig,at=excluded.at",
            params![c.node, status, rig],
        )?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Highlight {
    first: usize,
    title: String,
    body: String,
}

fn highlights(job: &Job, messages: &[Message], reply: &Value) -> Vec<Value> {
    let mut start = job.story_start(messages);
    let mut result = Vec::new();
    for value in reply["stories"].as_array().into_iter().flatten() {
        let Ok(Highlight { first, title, body }) = serde_json::from_value(value.clone()) else {
            continue;
        };
        let Some(message) = messages.get(first) else {
            continue;
        };
        if first < start
            || !line(&title)
            || title.chars().count() > 80
            || !line(&body)
            || title.trim() == body.trim()
        {
            continue;
        }
        result.push(
            json!({"title":title.trim(),"body":body.trim(),"turn":message.turn,
            "item":message.id,"at":message.at}),
        );
        start = first + 1;
    }
    result
}

impl Job {
    pub fn story_start(&self, messages: &[Message]) -> usize {
        if self.catch_up {
            return 0;
        }
        messages
            .iter()
            .position(|m| self.cursor.as_deref() == Some(&m.key()))
            .map_or(0, |i| i + 1)
    }
}

pub(super) fn stories(db: &Connection, rig: &str) -> Result<Vec<Value>> {
    let mut q = db.prepare(
        "SELECT s.value FROM book_log b JOIN conversations c USING(rig),
            json_each(b.metrics,'$.stories') s
         WHERE b.rig=?1 AND json_extract(b.metrics,'$.storyThread')=c.session
         ORDER BY b.id,s.key",
    )?;
    let mut rows = q.query([rig])?;
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let story: Value = serde_json::from_str(row.get_ref(0)?.as_str()?)?;
        if seen.insert((story["turn"].clone(), story["item"].clone())) {
            result.push(story);
        }
    }
    result.sort_by_key(|s| s["at"].as_u64());
    Ok(result)
}

fn finish(
    db: &mut Connection,
    job: &Job,
    messages: &[Message],
    reply: &Value,
    metrics: &Value,
) -> Result<bool> {
    let changes: Vec<Change> = serde_json::from_value(reply["changes"].clone())?;
    let stories = highlights(job, messages, reply);
    let mut metrics = metrics.clone();
    if !messages.is_empty() {
        metrics["storyThread"] = json!(job.thread);
        metrics["stories"] = json!(stories);
    }
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    ensure!(nodes_for(&tx, &job.rig)? == job.nodes, "Work changed");
    let mut seen = std::collections::HashSet::new();
    for change in &changes {
        ensure!(seen.insert(change.node));
        apply(&tx, job, messages, change)?;
    }
    let cursor = messages
        .last()
        .map(Message::key)
        .or_else(|| job.cursor.clone());
    ensure!(tx.execute("UPDATE bookkeeping SET cursor=?1,last_run=unixepoch(),compact=0,
        due=CASE WHEN generation!=?2 THEN unixepoch()+300 END
        WHERE rig=?3 AND cursor IS ?4 AND EXISTS(SELECT 1 FROM conversations WHERE rig=?3 AND session=?5)",
        params![cursor,job.generation,job.rig,job.cursor,job.thread])?==1);
    let mut changed = !changes.is_empty() || !stories.is_empty();
    if job.naming["locked"] == false
        && let Some(title) = reply["conversationTitle"]
            .as_str()
            .and_then(|s| SavedName::cli(s).ok())
        && job.naming["title"] != title.0
    {
        changed |= tx.execute("INSERT INTO chat_proposal(rig,proposed)
          SELECT ?1,?2 WHERE NOT EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=?1)
          AND (SELECT name FROM conversation_names WHERE rig=?1) IS ?3 AND coalesce((SELECT epoch FROM chat_epoch WHERE rig=?1),0)=?4
          ON CONFLICT(rig) DO UPDATE SET proposed=excluded.proposed WHERE proposed<>excluded.proposed",
          params![job.rig,title.0,job.naming["title"].as_str(),job.naming["epoch"].as_i64()])?>0;
    }
    let outcome = if changed {
        "applied"
    } else if messages.is_empty() {
        "unchanged"
    } else {
        "no_change"
    };
    tx.execute(
        "INSERT INTO book_log(rig,outcome,metrics,changes) VALUES(?,?,?,?)",
        params![
            job.rig,
            outcome,
            metrics.to_string(),
            serde_json::to_string(&changes)?
        ],
    )?;
    tx.commit()?;
    Ok(changed)
}

fn step(store: &CoreStore, db: &mut Connection) -> Result<bool> {
    let Some(job) = next(db)? else {
        return Ok(false);
    };
    let start = Instant::now();
    let mut metrics = json!({"generation":job.generation,"window":job.window,"trigger":if job.compact {"compaction"}else{"timer"},"compacted":null,"stage":"history"});
    let review = audit::review(&job, &mut metrics);
    metrics["ms"] = json!(start.elapsed().as_millis() as u64);
    let result = review.and_then(|(messages, reply)| {
        metrics["stage"] = json!("commit");
        finish(db, &job, &messages, &reply, &metrics)
    });
    match result {
        Ok(true) => {
            store.publish(crate::versions::sequence(db)?, None);
            store.see.changed();
        }
        Ok(false) => (),
        Err(_) => {
            let tx = db.transaction()?;
            tx.execute(
                "UPDATE bookkeeping SET due=unixepoch()+300 WHERE rig=?",
                [&job.rig],
            )?;
            tx.execute(
                "INSERT INTO book_log(rig,outcome,metrics) VALUES(?,'failed',?)",
                params![job.rig, metrics.to_string()],
            )?;
            tx.commit()?;
        }
    }
    Ok(true)
}

pub(super) fn run(store: Arc<CoreStore>) {
    loop {
        let result = store.writer().and_then(|mut pages| {
            while step(&store, &mut pages.0)? {}
            Ok(())
        });
        if let Err(e) = result {
            eprintln!("Bookkeeper storage failed: {e}");
        }
        std::thread::park_timeout(Duration::from_secs(10));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn story_catch_up_and_incremental_anchors() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = Pages::open(&dir.path().join("pages.sqlite"))?.0;
        db.execute_batch("INSERT INTO conversations(rig,provider,session,cwd,account,root) VALUES('a','codex','one','d','a','a');
            INSERT INTO bookkeeping(rig,due,compact,cursor) VALUES('a',1,0,'turn/request');
            INSERT INTO book_log(rig,outcome,metrics,changes) VALUES('a','no_change','{}','[]');")?;
        let messages = [
            Message {
                turn: "turn".into(),
                id: "request".into(),
                at: 1700000000123,
                text: "Save the board".into(),
                user: true,
            },
            Message {
                turn: "turn".into(),
                id: "answer".into(),
                at: 1700000000456,
                text: "Saved".into(),
                user: false,
            },
        ];
        let job = next(&db)?.unwrap();
        assert_eq!(job.story_start(&messages), 0);
        let first = json!({"first":0,"title":"Board storage","body":"Asked to save the board."});
        let reply = json!({"changes":[],"stories":[first,first]});
        assert!(finish(&mut db, &job, &messages[..1], &reply, &json!({}))?);
        assert_eq!(
            stories(&db, "a")?,
            [json!({"turn":"turn","item":"request","at":1700000000123u64,
            "title":"Board storage","body":"Asked to save the board."})]
        );

        schedule(&db, "a", 1, true, None)?;
        let job = next(&db)?.unwrap();
        assert_eq!(job.story_start(&messages), 1);
        let reply = json!({"changes":[],"stories":[first,
            {"first":1,"title":"Bad","body":"multi\nline"},
            {"first":2,"title":"Missing","body":"Out of bounds"},
            {"first":1,"title":"Forged","body":"Wrong reference","item":"other"},
            {"first":1,"title":"Board saved","body":"Saved the current board."}]});
        assert!(finish(&mut db, &job, &messages, &reply, &json!({}))?);
        let saved = stories(&db, "a")?;
        assert_eq!(saved.len(), 2);
        assert_eq!(
            saved[1],
            json!({"turn":"turn","item":"answer","at":1700000000456u64,
            "title":"Board saved","body":"Saved the current board."})
        );
        assert!(finish(&mut db, &job, &messages, &reply, &json!({})).is_err());
        assert_eq!(stories(&db, "a")?, saved);
        db.execute("UPDATE conversations SET session='two' WHERE rig='a'", [])?;
        assert!(stories(&db, "a")?.is_empty());
        Ok(())
    }

    #[test]
    fn cadence_and_atomic_visits() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut db = Pages::open(&dir.path().join("pages.sqlite"))?.0;
        db.execute_batch("INSERT INTO pages(id,token,position) VALUES(125,'a',1),(126,'b',2);
            INSERT INTO conversations(rig,provider,session,cwd,account,root) VALUES('a','codex','one','d','a','a');
            INSERT INTO links(rig,node) VALUES('a',125);
            INSERT INTO publication VALUES(126,1,'a',NULL);")?;
        let deadline = |db: &Connection| {
            db.query_one("SELECT due FROM bookkeeping", [], |r| {
                r.get::<_, Option<u64>>(0)
            })
        };
        schedule(&db, "a", 100, false, Some(100000))?;
        schedule(&db, "a", 350, false, None)?;
        assert_eq!(deadline(&db)?, Some(400));
        schedule(&db, "a", 380, true, None)?;
        assert_eq!(deadline(&db)?, Some(380));
        let job = next(&db)?.unwrap();
        let msg = [Message {
            turn: "turn".into(),
            id: "msg".into(),
            text: "aside".into(),
            user: false,
            at: 10,
        }];
        let reply = json!({"conversationTitle":"Review support","changes":[{"node":126,"title":"Switch accounts","action":"visit","first":0,"last":0,"reason":"Deferred"}]});
        let mut invalid = reply.clone();
        invalid["changes"]
            .as_array_mut()
            .unwrap()
            .push(json!({"node":125,"action":"close","first":0,"last":5,"reason":"Missing"}));
        assert!(finish(&mut db, &job, &msg, &invalid, &Value::Null).is_err());
        assert_eq!(work::stretches(&db, "a")?.len(), 1);
        assert_eq!(next(&db)?.unwrap().cursor, None);
        schedule(&db, "a", 381, false, None)?;
        assert!(finish(&mut db, &job, &msg, &reply, &Value::Null)?);
        assert!(deadline(&db)?.is_some());
        assert_eq!(titles::proposals(&db)?["126"], json!(["Switch accounts"]));
        assert_eq!(
            db.query_one(
                "SELECT proposed FROM chat_proposal WHERE rig='a'",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "Review support"
        );
        assert!(finish(&mut db, &job, &msg, &reply, &Value::Null).is_err());
        assert_eq!(work::stretches(&db, "a")?.len(), 2);
        schedule(&db, "a", 410, true, None)?;
        let job = next(&db)?.unwrap();
        assert_eq!(job.cursor.as_deref(), Some("turn/msg"));
        assert!(!job.catch_up);
        let close =
            json!({"changes":[{"node":125,"action":"close","first":0,"last":0,"reason":"Moved"}]});
        db.execute("UPDATE links SET source='manual' WHERE node=125", [])?;
        assert!(finish(&mut db, &job, &msg, &close, &Value::Null).is_err());
        let job = next(&db)?.unwrap();
        assert!(finish(&mut db, &job, &msg, &close, &Value::Null).is_err());
        assert_eq!(nodes(&db, "a")?, [125]);
        Ok(())
    }
}
