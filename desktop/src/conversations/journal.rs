pub(crate) mod auto;
pub(crate) mod links;
use super::{Profile, load};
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
    let link = load(db, rig)?;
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

pub(super) fn entry(row: &rusqlite::Row) -> rusqlite::Result<Value> {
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
    let (observed, published) = {
        let mut statement = tx.prepare(
            "SELECT start,stop,fingerprint,timestamp_ms,body,first_turn_id,last_turn_id
             FROM journal WHERE rig=? ORDER BY stop",
        )?;
        let mut rows = statement.query([rig])?;
        while let Some(row) = rows.next()? {
            entries.push(entry(row)?);
        }
        positions(&tx, rig)?
    };
    let stretches = super::work::stretches(&tx, rig)?;
    let actions = super::work::actions(&tx, rig)?;
    let edits = crate::pages::history::journal(&tx, rig)?;
    let stories = super::bookkeeper::stories(&tx, rig)?;
    Ok(
        json!({"rig":rig,"threadId":id,"observed":observed,"published":published,"entries":entries,"edits":edits,"stories":stories,"actions":actions,"stretches":stretches}),
    )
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
