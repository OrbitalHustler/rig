//! Working on a node is independent of mentioning it or reporting to a pilot.
use super::*;
use rusqlite::TransactionBehavior::Immediate;

#[derive(Serialize, Deserialize)]
pub struct Change {
    pub(crate) rig: String,
    node: i64,
    previous: Option<i64>,
    open: bool,
}

pub(crate) fn change(
    db: &mut Connection,
    change: &Change,
    watch: rig_rules::Watch,
) -> Result<Value> {
    let Change {
        ref rig,
        node,
        previous,
        open,
    } = *change;
    let current = watch == rig_rules::Watch::Current;
    let tx = db.transaction_with_behavior(Immediate)?;
    ensure!(visible(&tx, node)?, "Node unavailable");
    tx.query_one(
        "SELECT 1 FROM conversations WHERE rig=? AND session IS NOT NULL",
        [&rig],
        |_| Ok(()),
    )?;
    // A click on a previous visit must not close a later return.
    let latest = tx
        .query_row(
            "SELECT id,ended IS NULL FROM links WHERE rig=? AND node=? ORDER BY id DESC LIMIT 1",
            params![rig, node],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, bool>(1)?)),
        )
        .optional()?;
    if latest.map(|v| v.0) != previous || latest.is_some_and(|v| v.1) == open {
        return Ok(json!(false));
    }
    if open {
        let turn: Option<String> = tx.query_one(
            "SELECT (SELECT turn FROM see WHERE rig=? AND ?)",
            params![rig, current],
            |r| r.get(0),
        )?;
        start(&tx, rig, node, turn.as_deref())?;
    } else {
        tx.execute(
            "UPDATE links SET source='manual',reason=NULL,ended=CAST(unixepoch('subsec')*1000 AS INTEGER),
            last_turn=(SELECT turn FROM see WHERE rig=links.rig AND ?) WHERE id=?",
            params![current, previous],
        )?;
    }
    tx.commit()?;
    Ok(json!(true))
}

pub(crate) fn start(db: &Connection, rig: &str, node: i64, turn: Option<&str>) -> Result<()> {
    db.execute(
        "INSERT INTO links(rig,node,initial,first_turn,source)
         VALUES(?,?,0,?,'manual') ON CONFLICT DO NOTHING",
        params![rig, node, turn],
    )?;
    Ok(())
}

pub(super) fn stretches(db: &Connection, rig: &str) -> rusqlite::Result<Vec<Value>> {
    db.prepare_cached(
        "SELECT id,node,opened,first_turn,ended,last_turn,first_item,last_item,reason,
          (SELECT line FROM node_status WHERE node=links.node AND rig=links.rig)
          FROM links WHERE rig=? ORDER BY id DESC",
    )?
    .query_map([rig], |r| {
        let mut visit = json!({
            "id":r.get::<_,i64>(0)?, "node":r.get::<_,i64>(1)?,
            "opened":r.get::<_,Option<i64>>(2)?, "first":r.get::<_,Option<String>>(3)?,
            "ended":r.get::<_,Option<i64>>(4)?, "last":r.get::<_,Option<String>>(5)?,
        });
        for (offset, key) in ["firstItem", "lastItem", "reason", "status"]
            .iter()
            .enumerate()
        {
            if let Some(value) = r.get_ref(6 + offset)?.as_str_or_null()? {
                visit[*key] = json!(value);
            }
        }
        Ok(visit)
    })?
    .collect()
}

// Never infer work from a mention. Journal ranges carry the same ordered
// Codex turn IDs as See. Only include a whole range inside one known stretch.
pub(crate) fn notes(db: &Connection, node: i64) -> Result<Vec<Value>> {
    let mut stmt = db.prepare(
        "SELECT j.*, c.number, n.name
        FROM journal j JOIN conversations c ON c.rig=j.rig AND c.session=j.thread
        LEFT JOIN conversation_names n ON n.rig=c.rig
        WHERE j.body IS NOT NULL AND (EXISTS(
            SELECT 1 FROM journal_pages p WHERE p.page=?1 AND p.rig=j.rig AND p.stop=j.stop)
        OR EXISTS(
            SELECT 1 FROM links l WHERE l.rig=j.rig AND l.node=?1 AND j.first_turn_id>=l.first_turn
               AND (l.ended IS NULL OR j.last_turn_id<=l.last_turn)))
        ORDER BY j.timestamp_ms DESC, j.stop DESC, j.rig",
    )?;
    Ok(stmt
        .query_map([node], |r| {
            Ok(json!({
                "rig": r.get::<_,String>("rig")?, "number":r.get::<_,i64>("number")?,
                "name":r.get::<_,Option<String>>("name")?, "entry": journal::entry(r)?
            }))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

// The reservation and the message are already receipts. A pending launch
// or an unresolved dispatch must never appear as a successful action.
pub(super) fn actions(db: &Connection, rig: &str) -> Result<Vec<Value>> {
    let mut stmt=db.prepare(
        "SELECT q.id,q.created,q.turn,w.rig,w.number,coalesce(n.name,json_extract(q.command,'$.New.name')),
           json_extract(q.command,'$.New.why'),NULL,'Started'
         FROM team_request q JOIN conversations c ON c.number=q.caller
         JOIN conversations w ON w.rig=q.id LEFT JOIN conversation_names n ON n.rig=w.rig
         WHERE c.rig=?1 AND q.turn IS NOT NULL AND json_type(q.command,'$.New') IS NOT NULL
           AND w.session IS NOT NULL
         UNION ALL
         SELECT q.id,a.at,q.turn,w.rig,w.number,n.name,json_extract(q.command,'$.Add.why'),NULL,'Added'
         FROM adoption a JOIN team_request q ON q.id=a.request JOIN conversations c ON c.number=q.caller
         JOIN conversations w ON w.number=json_extract(q.answer,'$.number')
         LEFT JOIN conversation_names n ON n.rig=w.rig
         WHERE c.rig=?1
         UNION ALL
         SELECT q.id,q.created,q.turn,w.rig,w.number,n.name,m.why,m.words,'Told'
         FROM team_request q JOIN conversations c ON c.number=q.caller
         JOIN mail_status m ON m.request=q.id AND m.sender=q.caller
         LEFT JOIN conversations w ON w.number=m.recipient LEFT JOIN conversation_names n ON n.rig=w.rig
         WHERE c.rig=?1 AND q.turn IS NOT NULL AND (m.recipient IS NULL OR m.delivery='read')
         ORDER BY 2 DESC")?;
    Ok(stmt.query_map([rig], |r| Ok(json!({
        "id":r.get::<_,String>(0)?, "at":r.get::<_,i64>(1)?, "turn":r.get::<_,String>(2)?,
        "rig":r.get::<_,Option<String>>(3)?, "number":r.get::<_,Option<i64>>(4)?,
        "name":r.get::<_,Option<String>>(5)?, "why": r.get::<_,String>(6)?, "words":r.get::<_,Option<String>>(7)?, "kind":r.get::<_,String>(8)?
    })))?.collect::<rusqlite::Result<_>>()?)
}
// Resolve both ends from durable receipts. A synchronous CLI read has a
// caller turn but no provider message. Never match by words or current pilot.
pub(crate) fn transfers(db: &Connection, rig: &str) -> Result<Value> {
    let mut query = db.prepare("WITH RECURSIVE me AS (SELECT number FROM conversations WHERE rig=?1),
reports(stop,attempt) AS (
    SELECT s.id,a.id FROM team_stop s JOIN attempt a ON a.client=s.client
    WHERE s.subject IN me OR s.pilot IN me
    UNION ALL
    SELECT r.stop,a.id FROM reports r JOIN attempt a ON a.retry_of=r.attempt
),
direct AS (
    SELECT q.caller,q.turn,'mail:'||json_extract(j.value,'$.requestId') AS ref
    FROM team_request q,json_each(q.answer,'$.notice.messages') j
    WHERE q.turn IS NOT NULL
    UNION ALL
    SELECT q.caller,q.turn,'stop:'||json_extract(j.value,'$.id')
    FROM team_request q,json_each(q.answer,'$.notice.results') j
    WHERE q.turn IS NOT NULL
    UNION ALL
    SELECT caller,turn,'stop:'||json_extract(answer,'$.result.id')
    FROM team_request WHERE turn IS NOT NULL AND json_extract(answer,'$.result.id') IS NOT NULL
),
edges(ref,sender,recipient,origin,at,body,kind,client) AS (
    SELECT 'mail:'||m.request,m.sender,m.recipient,q.turn,m.created,m.words,'Sent to',m.submission
    FROM mail_status m JOIN team_request q ON q.id=m.request AND q.caller=m.sender
    WHERE m.delivery='read' AND q.turn IS NOT NULL AND (m.sender IN me OR m.recipient IN me)
    UNION ALL
    SELECT 'stop:'||s.id,s.subject,s.pilot,s.turn,s.at*1000,s.words,s.reason,
        (SELECT a.client FROM reports t JOIN attempt a ON a.id=t.attempt
         WHERE t.stop=s.id AND a.evidence='read' AND a.conflict IS NULL ORDER BY a.id LIMIT 1)
    FROM team_stop s WHERE s.pilot IS NOT NULL AND (s.subject IN me OR s.pilot IN me)
    UNION ALL
    SELECT 'add:'||q.id,q.caller,w.number,q.turn,a.at,json_extract(q.command,'$.Add.why'),'Added',NULL
    FROM adoption a JOIN team_request q ON q.id=a.request JOIN conversations w ON w.number=json_extract(q.answer,'$.number')
    WHERE q.caller IN me AND q.turn IS NOT NULL
    UNION ALL
    SELECT 'start:'||q.id,q.caller,w.number,q.turn,q.created,json_extract(q.command,'$.New.why'),'Started',NULL
    FROM team_request q JOIN conversations w ON w.rig=q.id
    WHERE q.caller IN me AND q.turn IS NOT NULL AND json_type(q.command,'$.New') IS NOT NULL AND w.session IS NOT NULL
)
SELECT e.ref,s.rig,r.rig,e.origin,e.at,e.body,e.kind,coalesce(a.read_turn,min(d.turn)),a.item
FROM edges e JOIN conversations s ON s.number=e.sender JOIN conversations r ON r.number=e.recipient
LEFT JOIN attempt a ON a.client=e.client AND a.rig=r.rig AND a.evidence='read' AND a.conflict IS NULL
LEFT JOIN direct d ON d.caller=e.recipient AND d.ref=e.ref AND a.item IS NULL
GROUP BY e.ref
ORDER BY e.at,e.ref
")?;
    let rows = query.query_map([rig], |row| {
        let text = |i: usize| row.get::<_, Option<String>>(i);
        Ok(json!({
            "id":text(0)?, "from":text(1)?, "to":text(2)?, "origin":text(3)?,
            "at":row.get::<_,i64>(4)?, "body":text(5)?, "kind":text(6)?,
            "received":text(7)?, "item":text(8)?
        }))
    })?;
    Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_return_never_rewrites_the_launch_or_accepts_an_old_click() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        crate::versions::through(&db, 15)?;
        db.execute_batch("INSERT INTO pages(id,token,position) VALUES(1,'a',0),(2,'b',1);
        INSERT INTO conversations(rig,provider,session,cwd,account,root) VALUES('a','codex','one','a','a','a');
        INSERT INTO links(rig,node) VALUES('a',1);")?;
        crate::versions::startup(&mut db)?;
        let first = stretches(&db, "a")?;
        assert!(first[0]["opened"].is_null());
        assert!(first[0]["first"].is_null());
        db.execute_batch("INSERT INTO see(rig,turn) VALUES('a','t1')")?;
        let end = || Change {
            rig: "a".into(),
            node: 1,
            previous: first[0]["id"].as_i64(),
            open: false,
        };
        assert_eq!(change(&mut db, &end(), rig_rules::Watch::Current)?, true);
        assert!(nodes(&db, "a")?.is_empty());
        assert!(inspect(&db, Some("a"), &[1])?);
        db.execute_batch("UPDATE see SET turn='t2'")?;
        start(&db, "a", 1, Some("t2"))?;
        start(&db, "a", 1, Some("t2"))?;
        start(&db, "a", 2, Some("t2"))?;
        assert_eq!(change(&mut db, &end(), rig_rules::Watch::Current)?, false);
        assert_eq!(nodes(&db, "a")?, [1, 2]);
        let all = stretches(&db, "a")?;
        assert_eq!(all.len(), 3);
        assert_eq!(all[2]["last"], "t1");
        assert_eq!(all[1]["first"], "t2");
        assert!(inspect(&db, Some("a"), &[1])?);
        assert!(inspect(&db, Some("a"), &[1, 2]).is_err());
        Ok(())
    }
}
