pub(crate) mod auto;
pub(crate) mod links;
use super::{Profile, has_table, load};
use anyhow::{Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Commit {
    rig: String,
    attempt: String,
    expected: i64,
    from: i64,
    to: i64,
    first_turn_id: String,
    last_turn_id: String,
    fingerprint: String,
    // Only explicit null means quiet.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    body: Option<String>,
}

fn thread(db: &Connection, rig: &str) -> Result<String> {
    let link = load(db, None, rig)?;
    let (Profile::Codex { .. }, Some(id)) = (link.profile, link.session) else {
        bail!("Expected a bound Codex conversation");
    };
    Ok(id)
}

// Every range starts at the previous publication, including consecutive quiet runs.
fn positions(db: &Connection, rig: &str) -> Result<(i64, i64)> {
    Ok(db
        .query_row(
            "SELECT stop, CASE WHEN body IS NULL THEN start ELSE stop END
         FROM journal WHERE rig=? ORDER BY stop DESC LIMIT 1",
            [rig],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .unwrap_or_default())
}

fn entry(row: &rusqlite::Row) -> Result<Value> {
    Ok(json!({
        "from":row.get::<_,i64>("start")?, "to":row.get::<_,i64>("stop")?,
        "fingerprint":row.get::<_,String>("fingerprint")?, "timestampMs":row.get::<_,i64>("timestamp_ms")?,
        "body":row.get::<_,Option<String>>("body")?,
        "firstTurnId":row.get::<_,String>("first_turn_id")?, "lastTurnId":row.get::<_,String>("last_turn_id")?
    }))
}

pub(crate) fn list(db: &mut Connection, rig: &str) -> Result<Value> {
    let tx = db.transaction()?;
    let id = thread(&tx, rig)?;
    let mut entries = Vec::new();
    let (observed, published) = if has_table(&tx, "journal")? {
        let mut statement = tx.prepare(
            "SELECT start,stop,fingerprint,timestamp_ms,body,first_turn_id,last_turn_id
             FROM journal WHERE rig=? ORDER BY stop",
        )?;
        let mut rows = statement.query([rig])?;
        while let Some(row) = rows.next()? {
            entries.push(entry(row)?);
        }
        positions(&tx, rig)?
    } else {
        (0, 0)
    };
    Ok(json!({"rig":rig,"threadId":id,"observed":observed,"published":published,"entries":entries}))
}

pub(crate) fn append(db: &mut Connection, commit: Commit) -> Result<Value> {
    let Commit {
        rig,
        attempt,
        expected,
        from,
        to,
        first_turn_id,
        last_turn_id,
        fingerprint,
        body,
    } = commit;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let thread_id = thread(&tx, &rig)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS journal (
            rig TEXT NOT NULL REFERENCES conversations(rig),
            thread TEXT NOT NULL,
            start INTEGER NOT NULL,
            stop INTEGER NOT NULL,
            first_turn_id TEXT NOT NULL,
            last_turn_id TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            timestamp_ms INTEGER NOT NULL,
            body TEXT,
            PRIMARY KEY(rig,stop)
        ) STRICT;",
    )?;
    let (observed, published) = positions(&tx, &rig)?;
    ensure!(
        expected == observed && from == published && to > observed,
        "Stale or invalid journal range"
    );
    ensure!(
        tx.execute(
            "INSERT INTO journal(rig,thread,start,stop,first_turn_id,last_turn_id,fingerprint,timestamp_ms,body)
             VALUES(?,?,?,?,?,?,?,CAST(unixepoch('subsec')*1000 AS INTEGER),?)",
            params![rig, thread_id, from, to, first_turn_id, last_turn_id, fingerprint, body],
        )? == 1,
        "Journal append failed"
    );
    auto::finish(&tx, &rig, &attempt)?;
    tx.commit()?;
    Ok(json!({"observed":to,"published":if body.is_some() {to} else {published}}))
}
