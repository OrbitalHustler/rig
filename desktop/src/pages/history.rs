use super::*;
use crate::conversations::cli::Bound;

#[derive(Serialize, Deserialize, Default)]
pub struct Publication {
    pub agent: Option<(String, Bound, Option<String>)>,
    pub reason: Option<String>,
    #[serde(default)]
    pub request: Option<String>,
}

impl Publication {
    pub fn validate(&self) -> Result<()> {
        if let Some(reason) = &self.reason {
            ensure!(
                !reason.trim().is_empty() && !reason.contains(['\r', '\n', '\u{2028}', '\u{2029}']),
                "Expected one nonblank line for --reason"
            );
        }
        ensure!(
            self.agent.is_none() || self.reason.is_some(),
            "Agent changes require --reason"
        );
        Ok(())
    }
}

pub(super) struct Credit<'a> {
    pub author: &'static str,
    pub rig: Option<&'a str>,
    turn: Option<&'a str>,
    pub operation: &'static str,
    pub reason: &'a str,
    pub source: Option<i64>,
}

impl<'a> Credit<'a> {
    pub fn new(
        db: &Connection,
        publish: Option<&'a Publication>,
        operation: &'static str,
        reason: &'static str,
    ) -> Result<Self> {
        let mut credit = Self {
            author: "You",
            rig: None,
            turn: None,
            operation,
            reason,
            source: None,
        };
        if let Some(p) = publish {
            credit.reason = p.reason.as_deref().unwrap_or(operation);
            credit.author = "Terminal";
            if let Some((rig, bound, turn)) = &p.agent {
                ensure!(
                    crate::conversations::cli::saved_bound(db, rig)? == *bound,
                    "Conversation changed"
                );
                credit.author = "Agent";
                credit.rig = Some(rig);
                credit.turn = turn.as_deref();
            }
        }
        Ok(credit)
    }

    pub fn record(&self, db: &Connection, id: i64) -> Result<()> {
        if let Some(rig) = self.rig {
            db.execute("INSERT INTO publication(page,revision,rig,turn) SELECT id,revision,?,? FROM pages WHERE id=?",params![rig,self.turn,id])?;
        }
        Ok(())
    }
}

fn metadata(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "id": r.get::<_, i64>(0)?,
        "revision": r.get::<_, i64>(1)?,
        "author": r.get::<_, String>(2)?,
        "rig": r.get::<_, Option<String>>(3)?,
        "time": r.get::<_, Option<i64>>(4)?,
        "operation": r.get::<_, String>(5)?,
        "reason": r.get::<_, String>(6)?,
        "source": r.get::<_, Option<i64>>(7)?,
    }))
}

pub(super) fn list(db: &Connection, id: i64, before: Option<i64>) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT h.page,h.revision,coalesce(nullif(n.name,''),CASE c.provider WHEN 'claude' THEN 'Claude #' ELSE 'Codex #' END||c.number,h.author),
        h.author_rig,h.edited,h.operation,h.reason,h.source_revision FROM page_history h
        LEFT JOIN conversations c ON c.rig=h.author_rig LEFT JOIN conversation_names n ON n.rig=c.rig
        WHERE h.page=?1 AND h.revision<?2 ORDER BY h.revision DESC LIMIT 51",
    )?;
    let mut entries = stmt
        .query_map(params![id, before.unwrap_or(i64::MAX)], metadata)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let more = entries.len() > 50;
    entries.truncate(50);
    let mut list = json!({"entries":entries,"more":more});
    if before.is_none() {
        let notes = crate::conversations::work::notes(db, id)?;
        if !notes.is_empty() {
            list["notes"] = json!(notes);
        }
    }
    Ok(list)
}

pub(super) fn version(db: &Connection, id: i64, revision: i64) -> Result<Page> {
    db.query_row(
        "SELECT h.page,h.title,h.body,p.parent_id,h.revision
         FROM page_history h JOIN pages p ON h.page=p.id
         WHERE h.page=? AND h.revision=?",
        [id, revision],
        page,
    )
    .optional()?
    .context("Page version unavailable")
}

pub(crate) fn journal(db: &Connection, rig: &str) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT page,revision,author,author_rig,edited,operation,reason,source_revision,
        (SELECT max(v.revision) FROM page_versions v WHERE v.page=h.page AND v.revision<h.revision),h.title
        FROM page_history h WHERE author_rig=? ORDER BY edited DESC,page,revision DESC",
    )?;
    Ok(stmt
        .query_map([rig], |r| {
            let mut entry = metadata(r)?;
            entry["title"] = json!(r.get::<_, String>(9)?);
            entry["prior"] = json!(r.get::<_, Option<i64>>(8)?);
            Ok(entry)
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agent_credits_the_post_restore_id_and_replay_keeps_the_original() -> Result<()> {
        let pages = Pages::initialize(Connection::open_in_memory()?)?;
        let db = &pages.0;
        db.execute_batch("INSERT INTO conversations(rig,cwd,account,root) VALUES('a','d','n','r');
        CREATE TRIGGER skip_restored_ids AFTER INSERT ON pages WHEN new.id<=4 BEGIN UPDATE pages SET id=5 WHERE id=new.id;END;")?;
        let agent = Credit {
            author: "Agent",
            rig: Some("a"),
            turn: Some("turn"),
            operation: "create",
            reason: "Published",
            source: None,
        };
        let saved = create(db, "agent", None, None, agent)?;
        assert_eq!(saved.id, 5);
        assert_eq!(saved, pages.create("agent", None)?);
        assert_eq!(
            db.query_one(
                "SELECT page FROM publication WHERE rig='a' AND turn='turn'",
                [],
                |row| row.get::<_, i64>(0)
            )?,
            saved.id
        );
        assert_eq!(
            db.query_one("SELECT count(*) FROM links", [], |r| r.get::<_, i64>(0))?,
            0
        );
        assert_eq!(journal(db, "a")?[0]["reason"], "Published");
        Ok(())
    }

    #[test]
    fn sitting_boundaries_and_rollback() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let file = tmp.path().join("pages.sqlite");
        let mut pages = Pages::open(&file)?;
        let mut live = pages.create("token", None)?;
        live.body = "First".into();
        pages.edit(Edit::Save(live.clone()))?;
        assert_eq!(pages.edit(Edit::Save(live))?["adopted"], true);
        drop(pages);
        let mut pages = Pages::open(&file)?;
        // Exercise exact boundaries without a wall clock dependency.
        for (body, time) in [
            ("second", 1000000),
            ("third", 1899999),
            ("fourth", 2799999),
            ("fifth", 1),
        ] {
            pages.0.execute(
                "UPDATE pages SET body=?,edited=? WHERE id=1",
                params![body, time],
            )?;
        }
        let revisions = || -> Result<Vec<i64>> {
            Ok(list(&pages.0, 1, None)?["entries"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["revision"].as_i64().unwrap())
                .collect())
        };
        assert_eq!(revisions()?, [6, 5, 4, 2, 1]);
        assert!(version(&pages.0, 1, 3).is_err());
        assert_eq!(version(&pages.0, 1, 4)?.body, "third");
        let mut current = pages.create("token", None)?;
        assert_eq!(current.revision, 6);
        let seq = versions::sequence(&pages.0)?;
        pages.0.execute_batch("CREATE TRIGGER full BEFORE INSERT ON page_versions BEGIN SELECT RAISE(ABORT,'full');END;")?;
        current.body = "unsaved".into();
        assert!(
            pages
                .commit(Edit::Save(current), &|_, _| panic!(
                    "uncommitted notification"
                ))
                .is_err()
        );
        assert_eq!(versions::sequence(&pages.0)?, seq);
        assert_eq!(version(&pages.0, 1, 6)?.body, "fifth");
        Ok(())
    }
}
