use super::{has_table, load, positions, thread};
use crate::conversations::RollbackReader;
use crate::uuid;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    io::ErrorKind,
    os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixListener},
    },
};

#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Request {
    Next {
        after: String,
    },
    Status {
        rig: String,
    },
    Set {
        rig: String,
        version: String,
        mode: Mode,
        attempt: Option<String>,
    },
    Claim {
        rig: String,
        version: String,
        expected: i64,
        attempt: String,
        manual: bool,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Enable,
    Pause,
    Resolve,
}

// The reviewer owns this Linux abstract address from before admission through
// commit. Core can die first. Only a successful bind proves the owner is gone.
fn running(attempt: &str) -> Result<bool> {
    let address = SocketAddr::from_abstract_name(format!("rig-review-{attempt}"))?;
    match UnixListener::bind_addr(&address) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == ErrorKind::AddrInUse => Ok(true),
        Err(e) => Err(e.into()),
    }
}

fn next(db: &Connection, after: &str) -> Result<Option<(String, String)>> {
    if !has_table(db, "journal_auto")? {
        return Ok(None);
    }
    Ok(db
        .query_row(
            "SELECT a.rig,version FROM journal_auto a
        JOIN conversations c ON c.rig=a.rig JOIN pages p ON p.id=c.page
        WHERE p.deleted IS NULL AND enabled=1 AND attempt IS NULL
        AND a.rig>? ORDER BY a.rig LIMIT 1",
            [after],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

impl RollbackReader {
    pub fn next(&self, after: &str) -> Result<Option<(String, String)>> {
        let mut db = self.connection()?;
        let tx = db.transaction()?;
        crate::conversations::check_schema(&tx)?;
        next(&tx, after)
    }
}

pub(crate) type FailureCheck<'a> = Option<&'a dyn Fn(&str, &str) -> bool>;

struct Setting {
    binding: String,
    version: String,
    enabled: bool,
    attempt: Option<String>,
}

impl Setting {
    fn load(db: &Connection, rig: &str) -> Result<Self> {
        let native = thread(db, rig)?;
        if has_table(db, "journal_auto")?
            && let Some(setting) = db
                .query_row(
                    "SELECT binding,version,enabled,attempt FROM journal_auto WHERE rig=?",
                    [rig],
                    |r| {
                        Ok(Self {
                            binding: r.get(0)?,
                            version: r.get(1)?,
                            enabled: r.get(2)?,
                            attempt: r.get(3)?,
                        })
                    },
                )
                .optional()?
        {
            return Ok(setting);
        }
        let link = load(db, None, rig)?;
        let identity = serde_json::to_vec(&(
            rig,
            link.profile,
            native,
            link.page,
            link.cwd,
            link.imported,
        ))?;
        let key = URL_SAFE_NO_PAD.encode(Sha256::digest(identity));
        Ok(Self {
            binding: key.clone(),
            version: key,
            enabled: false,
            attempt: None,
        })
    }

    fn save(&self, db: &Connection, rig: &str) -> Result<()> {
        db.execute(
            "INSERT INTO journal_auto(rig,binding,version,enabled,attempt) VALUES(?,?,?,?,?)
             ON CONFLICT(rig) DO UPDATE SET binding=excluded.binding, version=excluded.version,
             enabled=excluded.enabled, attempt=excluded.attempt",
            params![rig, self.binding, self.version, self.enabled, self.attempt],
        )?;
        Ok(())
    }

    fn status(&self, db: &Connection, rig: &str, failed: FailureCheck) -> Result<Value> {
        let active = self
            .attempt
            .as_deref()
            .map(running)
            .transpose()?
            .unwrap_or(false);
        Ok(json!({
            "version":self.version,"enabled":self.enabled, "off":self.version == self.binding,
            "held":self.attempt.is_some(), "attempt":self.attempt, "running":active,
            "online":failed.is_some(), "failed":failed.is_some_and(|check| check(rig,&self.version)),
            "observed":observed(db,rig)?
        }))
    }
}

fn observed(db: &Connection, rig: &str) -> Result<i64> {
    Ok(if has_table(db, "journal")? {
        positions(db, rig)?.0
    } else {
        0
    })
}

pub(crate) fn handle(db: &mut Connection, request: Request, failed: FailureCheck) -> Result<Value> {
    use Request::*;
    let read = matches!(request, Next { .. } | Status { .. });
    let tx = db.transaction_with_behavior(if read {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    })?;
    if !read {
        tx.execute_batch(
            "CREATE TABLE IF NOT EXISTS journal_auto(
                rig TEXT PRIMARY KEY REFERENCES conversations(rig),
                binding TEXT NOT NULL,version TEXT NOT NULL,enabled INTEGER NOT NULL,
                attempt TEXT
            ) STRICT;",
        )?;
    }
    let value = match request {
        Next { after } => match next(&tx, &after)? {
            Some((rig, version)) => json!({"rig":rig,"version":version}),
            None => json!({}),
        },
        Status { rig } => Setting::load(&tx, &rig)?.status(&tx, &rig, failed)?,
        Set {
            rig,
            version,
            mode,
            attempt,
        } => {
            let mut current = Setting::load(&tx, &rig)?;
            ensure!(current.version == version, "Stale journal setting");
            current.enabled = match mode {
                Mode::Enable => {
                    ensure!(current.attempt.is_none(), "Resolve previous attempt");
                    true
                }
                Mode::Pause => false,
                Mode::Resolve => {
                    let id = attempt.as_deref().context("Missing attempt")?;
                    ensure!(
                        current.attempt.as_deref() == Some(id) && !running(id)?,
                        "Cannot clear review"
                    );
                    current.attempt = None;
                    false
                }
            };
            current.version = uuid()?;
            current.save(&tx, &rig)?;
            current.status(&tx, &rig, failed)?
        }
        Claim {
            rig,
            version,
            expected,
            attempt,
            manual,
        } => {
            let mut current = Setting::load(&tx, &rig)?;
            ensure!(
                current.version == version
                    && (manual || current.enabled)
                    && current.attempt.is_none(),
                "Not authorized"
            );
            ensure!(observed(&tx, &rig)? == expected, "Journal advanced");
            ensure!(running(&attempt)?, "Missing review owner");
            current.attempt = Some(attempt.clone());
            current.save(&tx, &rig)?;
            json!({"attempt":attempt})
        }
    };
    tx.commit()?;
    Ok(value)
}

pub(super) fn finish(tx: &rusqlite::Transaction<'_>, rig: &str, attempt: &str) -> Result<()> {
    // Pause changes the setting version but leaves the admitted attempt intact.
    ensure!(
        tx.execute(
            "UPDATE journal_auto SET attempt=NULL WHERE rig=? AND attempt=?",
            [rig, attempt]
        )? == 1,
        "Wrong journal attempt"
    );
    Ok(())
}
