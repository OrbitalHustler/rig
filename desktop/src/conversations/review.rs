//! A node pass consumes a bounded batch of saved facts, never a native thread.
//! Only Core can advance coverage, in the transaction saving the summary.
use super::*;

pub(crate) fn saved(db: &Connection) -> Result<Value> {
    let mut result = json!({});
    let mut q=db.prepare("SELECT node,summary,at,EXISTS(SELECT 1 FROM node_input i WHERE i.node=r.node AND i.id>r.through)
        FROM node_review r JOIN pages p ON p.id=r.node WHERE p.deleted IS NULL")?;
    let mut rows = q.query([])?;
    while let Some(r) = rows.next()? {
        result[r.get::<_, i64>(0)?.to_string()] = json!({"text":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?,"more":r.get::<_,bool>(3)?});
    }
    Ok(result)
}

pub(crate) fn read(db: &Connection, node: i64) -> Result<Value> {
    input(&*db.unchecked_transaction()?, node, true)
}
pub(super) fn input(db: &Connection, node: i64, refresh: bool) -> Result<Value> {
    let mut info=db.query_one("SELECT substr(p.title,1,1024),substr(p.body,1,4000),p.revision,
        EXISTS(SELECT 1 FROM node_title_lock WHERE node=?1),coalesce(e.epoch,0),
        r.summary,coalesce(r.generation,0),coalesce(r.through,0),coalesce((SELECT max(id) FROM node_input WHERE node=?1),0)
        FROM pages p LEFT JOIN node_review r ON r.node=p.id LEFT JOIN node_epoch e ON e.node=p.id
        WHERE p.id=?1 AND p.deleted IS NULL",[node],|r|Ok(json!({
        "node":node,"title":r.get::<_,String>(0)?,"text":r.get::<_,String>(1)?,"revision":r.get::<_,i64>(2)?,
        "locked":r.get::<_,bool>(3)?,"epoch":r.get::<_,i64>(4)?,"summary":r.get::<_,Option<String>>(5)?,
        "generation":r.get::<_,i64>(6)?,"through":r.get::<_,i64>(7)?,"latest":r.get::<_,i64>(8)?
    })))?;
    ensure!(refresh || info["locked"] == false, "Title locked");
    let cursor = if refresh {
        info["through"].as_i64().unwrap()
    } else {
        0
    };
    // New contributions only. Even a visitor's request is scoped to its
    // original launch node. Journal excerpts require an explicit link.
    let mut q=db.prepare("SELECT i.id,c.number,i.kind,CASE i.kind
        WHEN 'observation' THEN (SELECT substr(fact,1,512) FROM node_observation WHERE node=?1 AND rig=i.rig)
        WHEN 'publication' THEN (SELECT substr(reason,1,300) FROM page_history WHERE page=?1 AND author_rig=i.rig ORDER BY revision DESC LIMIT 1)
        WHEN 'journal' THEN (SELECT substr(j.body,1,700) FROM journal_pages jp JOIN journal j USING(rig,stop) WHERE jp.page=?1 AND jp.rig=i.rig ORDER BY j.stop DESC LIMIT 1)
        WHEN 'request' THEN (SELECT substr(coalesce(original,words),1,600) FROM team_mail WHERE request=i.rig AND personal)
        END FROM node_input i JOIN conversations c USING(rig)
        WHERE i.node=?1 AND i.id>?2 ORDER BY CASE WHEN ?3 THEN i.id ELSE -i.id END LIMIT 32")?;
    let mut rows = q.query(params![node, cursor, refresh])?;
    let mut facts = Vec::new();
    let mut budget = 48000usize;
    while let Some(r) = rows.next()? {
        let mut fact = json!({"conversation":r.get::<_,i64>(1)?});
        fact[r.get::<_, String>(2)?] = json!(r.get::<_, Option<String>>(3)?);
        let Some(left) = budget.checked_sub(fact.to_string().len()) else {
            break;
        };
        budget = left;
        facts.push(fact);
        if refresh {
            info["through"] = json!(r.get::<_, i64>(0)?);
        }
    }
    info["contributors"] = json!(facts);
    Ok(info)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    node: i64,
    evidence: Value,
    summary: String,
    title: Option<String>,
}

pub(crate) fn commit(db: &mut Connection, result: Commit) -> Result<Value> {
    let Commit {
        node,
        evidence,
        summary,
        title,
    } = result;
    let summary = summary.trim();
    ensure!(
        !summary.is_empty()
            && summary.chars().count() <= 480
            && !summary.chars().any(char::is_control),
        "Invalid summary"
    );
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if !visible(&tx, node)? || input(&tx, node, true)? != evidence {
        return Ok(json!(false));
    }
    let proposal = title
        .as_deref()
        .and_then(|s| SavedName::cli(s).ok())
        .filter(|t| evidence["locked"] == false && evidence["title"] != t.0)
        .map(|t| t.0);
    tx.execute("INSERT INTO node_review(node,generation,through,at,summary,proposed)
        VALUES(?,1,?,unixepoch(),?,?) ON CONFLICT(node) DO UPDATE SET generation=generation+1,
        through=excluded.through,at=excluded.at,summary=excluded.summary,proposed=excluded.proposed",
        params![node,evidence["through"].as_i64(),summary,proposal])?;
    tx.commit()?;
    Ok(json!(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn answer(evidence: Value) -> Commit {
        Commit {
            node: 1,
            evidence,
            summary: "The patch is ready for review.".into(),
            title: Some("Ferry times".into()),
        }
    }
    #[test]
    fn a_later_batch_stays_available_after_commit() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        crate::versions::startup(&mut db)?;
        db.execute("INSERT INTO pages(token) VALUES('node')", [])?;
        for n in 1..=33 {
            db.execute(
                "INSERT INTO conversations(rig,cwd,account,root,provider)
                VALUES(?1,?1,'','','codex')",
                [n.to_string()],
            )?;
            db.execute(
                "INSERT INTO node_observation VALUES(1,?1,1,?1,NULL)",
                [n.to_string()],
            )?;
        }
        let first = read(&db, 1)?;
        assert_eq!(first["contributors"].as_array().unwrap().len(), 32);
        assert_eq!(commit(&mut db, answer(first))?, true);
        assert_eq!(saved(&db)?["1"]["more"], true);
        let second = read(&db, 1)?;
        assert_eq!(
            second["contributors"],
            json!([{"conversation":33,"observation":"33"}])
        );
        assert_eq!(commit(&mut db, answer(second))?, true);
        assert_eq!(saved(&db)?["1"]["more"], false);
        Ok(())
    }

    #[test]
    fn independent_coverage_and_late_results() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        crate::versions::startup(&mut db)?;
        db.execute_batch("INSERT INTO pages(token,title) VALUES('a','Routes'),('b','Other');
            INSERT INTO conversations(rig,cwd,account,root,session,provider)
              VALUES('a','one','x','r','1','codex'),('b','two','x','r','2','claude');
            INSERT INTO conversation_home(rig,node) VALUES('a',1),('b',2);
            INSERT INTO links(rig,node,initial) VALUES('b',1,0);
            INSERT INTO node_observation VALUES(1,'a',4,'initial patch',NULL),(1,'b',6,'reviewed',NULL),(2,'b',7,'unrelated',NULL);")?;
        let first = read(&db, 1)?;
        assert_eq!(first["contributors"].as_array().unwrap().len(), 2);
        assert!(!first.to_string().contains("unrelated"));
        assert_eq!(commit(&mut db, answer(first.clone()))?, true);
        assert_eq!(commit(&mut db, answer(first))?, false);
        let second = read(&db, 1)?;
        assert_eq!(second["contributors"], json!([]));
        assert_eq!(second["summary"], "The patch is ready for review.");
        assert_eq!(titles::proposals(&db)?["1"], json!(["Ferry times"]));
        db.execute(
            "INSERT INTO node_observation VALUES(1,'b',6,'corrected',NULL)
             ON CONFLICT(node,rig) DO UPDATE SET at=excluded.at, fact=excluded.fact",
            [],
        )?;
        assert_eq!(commit(&mut db, answer(second))?, false);
        let third = read(&db, 1)?;
        assert_eq!(
            third["contributors"],
            json!([{"conversation":2,"observation":"corrected"}])
        );
        let _ = input(&db, 1, false)?;
        assert_eq!(third, read(&db, 1)?);
        db.execute_batch("INSERT INTO node_title_lock VALUES(1); DELETE FROM node_title_lock")?;
        assert_eq!(commit(&mut db, answer(third))?, false);
        db.execute("INSERT INTO node_title_lock VALUES(1)", [])?;
        let locked = read(&db, 1)?;
        assert_eq!(commit(&mut db, answer(locked))?, true);
        assert_eq!(titles::proposals(&db)?, json!({}));
        let stale = read(&db, 1)?;
        db.execute("UPDATE pages SET body='change' WHERE id=1", [])?;
        assert_eq!(commit(&mut db, answer(stale))?, false);
        assert_eq!(saved(&db)?["1"]["more"], false);
        Ok(())
    }
}
