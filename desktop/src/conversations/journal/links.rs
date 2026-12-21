use super::{has_table, thread};
use crate::pages::visible;
use anyhow::{Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Change {
    rig: String,
    to: i64,
    page: i64,
    linked: bool,
}

pub(crate) fn set(
    db: &mut Connection,
    Change {
        rig,
        to,
        page,
        linked,
    }: Change,
) -> Result<Value> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let bound = thread(&tx, &rig)?;
    ensure!(visible(&tx, page)?, "Missing page");
    tx.query_one(
        "SELECT 1 FROM journal WHERE rig=? AND stop=? AND thread=? AND body IS NOT NULL",
        params![rig, to, bound],
        |_| Ok(()),
    )?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS journal_pages (
        page INTEGER NOT NULL REFERENCES pages(id),
        rig TEXT NOT NULL,
        stop INTEGER NOT NULL,
        PRIMARY KEY(page,rig,stop),
        FOREIGN KEY(rig,stop) REFERENCES journal(rig,stop)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS journal_destinations ON journal_pages(rig,stop);",
    )?;
    tx.execute(
        if linked {
            "INSERT INTO journal_pages(page,rig,stop) VALUES(?,?,?) ON CONFLICT DO NOTHING"
        } else {
            "DELETE FROM journal_pages WHERE page=? AND rig=? AND stop=?"
        },
        params![page, rig, to],
    )?;
    tx.commit()?;
    Ok(json!(true))
}

pub(crate) fn list(db: &mut Connection, page: i64) -> Result<Value> {
    let tx = db.transaction()?;
    let mut incoming = Vec::new();
    let mut outgoing = Vec::new();
    if has_table(&tx, "journal_pages")? {
        let mut query = tx.prepare(
            "SELECT j.*,l.page AS target,c.page AS source
             FROM journal_pages l JOIN journal j USING(rig,stop)
             JOIN conversations c ON c.rig=j.rig AND c.session=j.thread AND c.provider='codex'
             JOIN pages src ON src.id=c.page AND src.deleted IS NULL
             JOIN pages dst ON dst.id=l.page AND dst.deleted IS NULL
             WHERE (l.page=?1 OR l.rig IN (SELECT rig FROM conversations WHERE page=?1)) AND j.body IS NOT NULL
             ORDER BY j.timestamp_ms DESC,j.stop DESC,l.rig,l.page")?;
        let mut rows = query.query([page])?;
        while let Some(row) = rows.next()? {
            let rig = row.get::<_, String>("rig")?;
            let target = row.get::<_, i64>("target")?;
            let source = row.get::<_, i64>("source")?;
            if target == page {
                incoming.push(json!({"rig":rig,"source":source,"entry":super::entry(row)?}));
            }
            if source == page {
                outgoing.push(json!({"rig":rig,"page":target,"to":row.get::<_,i64>("stop")?}));
            }
        }
    }
    Ok(json!({"incoming":incoming,"outgoing":outgoing}))
}
