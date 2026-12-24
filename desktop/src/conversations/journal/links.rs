use super::thread;
use crate::pages::visible;
use anyhow::{Result, ensure};
use rusqlite::{Connection, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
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

pub(crate) fn list(
    db: &mut Connection,
    page: Option<i64>,
    selected: Option<String>,
) -> Result<Value> {
    let tx = db.transaction()?;
    let mut incoming = Vec::new();
    let mut outgoing = Vec::new();
    {
        let mut query = tx.prepare(&format!(
            "SELECT j.*,l.page AS target
             FROM journal_pages l JOIN journal j USING(rig,stop)
             JOIN {} c ON c.rig=j.rig AND c.session=j.thread AND c.provider='codex'
             JOIN pages dst ON dst.id=l.page AND dst.deleted IS NULL
             WHERE (l.page=?1 OR l.rig=?2) AND j.body IS NOT NULL
             ORDER BY j.timestamp_ms DESC,j.stop DESC,l.rig,l.page",
            super::super::AVAILABLE
        ))?;
        let mut rows = query.query(params![page, selected])?;
        while let Some(row) = rows.next()? {
            let rig = row.get::<_, String>("rig")?;
            let target = row.get::<_, i64>("target")?;
            if Some(target) == page {
                incoming.push(json!({"rig":rig,"entry":super::entry(row)?}));
            }
            if selected.as_ref() == Some(&rig) {
                outgoing.push(json!({"rig":rig,"page":target,"to":row.get::<_,i64>("stop")?}));
            }
        }
    }
    Ok(json!({"incoming":incoming,"outgoing":outgoing}))
}
