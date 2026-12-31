use crate::conversations::{codex::act, see::See};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

pub(crate) fn events(
    db: &mut Connection,
    see: &See,
    node: i64,
    after: i64,
    append: Option<Value>,
) -> Result<Value> {
    if let Some(mut event) = append {
        let words = event
            .as_object_mut()
            .context("Missing event")?
            .remove("prompt");
        ensure!(event["kind"] != "ask" || words.is_some(), "Missing message");
        let encoded = event.to_string();
        ensure!(encoded.len() <= 256 * 1024, "Document event too large");
        let commit = |tx: &Connection| -> Result<()> {
            ensure!(crate::pages::visible(tx, node)?, "Node unavailable");
            let latest: i64 = tx.query_row(
                "SELECT coalesce(max(position),0) FROM document_events WHERE node=?",
                [node],
                |r| r.get(0),
            )?;
            ensure!(latest == after, "Document changed. Refresh before editing.");
            tx.execute(
                "INSERT INTO document_events VALUES(?,?,CAST(unixepoch('subsec')*1000 AS INTEGER),?)",
                params![node, latest+1, encoded],
            )?;
            Ok(())
        };
        if let Some(prompt) = words {
            ensure!(event["kind"] == "ask", "Invalid message");
            let rig = event["rig"].as_str().context("Missing Main")?;
            let client = event["id"].as_str().context("Missing request")?;
            let text = prompt.as_str().context("Missing text")?;
            see.deciding(|live| {
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let main = tx
                    .prepare(
                        "SELECT 1 FROM main_chat m JOIN conversations c USING(rig)
                     WHERE m.node=? AND m.rig=? AND c.session IS NOT NULL",
                    )?
                    .exists(params![node, rig])?;
                ensure!(main, "Start Main before sending");
                commit(&tx)?;
                act::queue_document(&tx, live, rig, client, text)?;
                tx.commit()?;
                live.revoke(rig);
                Ok(())
            })?;
            see.changed();
        } else {
            let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            commit(&tx)?;
            tx.commit()?;
        }
    }
    read(db, node, after)
}
fn read(db: &Connection, node: i64, after: i64) -> Result<Value> {
    ensure!(crate::pages::visible(db, node)?, "Node unavailable");
    let mut query=db.prepare("SELECT recorded,event FROM document_events WHERE node=? AND position>? ORDER BY position LIMIT 64")?;
    let mut rows = query.query(params![node, after])?;
    let mut result = Vec::new();
    let mut size = 0;
    while let Some(row) = rows.next()? {
        let text: String = row.get(1)?;
        size += text.len();
        result
            .push(json!({"seq":after+result.len() as i64+1,"at":row.get::<_,i64>(0)?,"event":serde_json::from_str::<Value>(&text)?}));
        if size > 512 * 1024 {
            break;
        }
    }
    Ok(json!(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn living_upgrade_and_ordered_history() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        crate::versions::through(&db, 25)?;
        db.execute("INSERT INTO pages(token) VALUES('initial')", [])?;
        crate::versions::startup(&mut db)?;
        assert_eq!(read(&db, 1, 0)?, json!([]));
        assert!(read(&db, 2, 0).is_err());
        let see = See::default();
        let event =
            json!({"kind":"edit","thread":"","patch":{"section":0,"title":"Scope","body":"Test"}});
        let saved = events(&mut db, &see, 1, 0, Some(event.clone()))?;
        assert_eq!(saved[0]["seq"], 1);
        assert!(events(&mut db, &see, 1, 0, Some(event)).is_err());
        assert!(
            events(
                &mut db,
                &see,
                1,
                1,
                Some(json!({"kind":"ask","rig":"missing","prompt":"hello"}))
            )
            .is_err()
        );
        assert_eq!(read(&db, 1, 1)?, json!([]));
        Ok(())
    }
}
