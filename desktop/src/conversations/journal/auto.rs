use super::{has_table, load, positions, thread};
use crate::conversations::{check_schema, checked_reader, database_file};
use crate::{uuid, valid_uuid};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::ErrorKind,
    os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixListener},
    },
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub(crate) enum Request {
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

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    Enable,
    Pause,
    Resolve,
}

fn binding(db: &Connection, rig: &str) -> Result<String> {
    let link = load(db, None, rig)?;
    let native = thread(db, rig)?;
    let identity = serde_json::to_vec(&(
        rig,
        link.profile,
        native,
        link.page,
        link.cwd,
        link.imported,
    ))?;
    Ok(URL_SAFE_NO_PAD.encode(Sha256::digest(identity)))
}

// The reviewer owns this Linux abstract address from before admission through
// commit. Core can die first. Only a successful bind proves the owner is gone.
fn running(attempt: &str) -> Result<bool> {
    ensure!(valid_uuid(attempt), "Invalid attempt");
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
    // Older consent covered only an open desktop. Require a fresh opt-in.
    Ok(db
        .query_row(
            "SELECT a.rig,version FROM journal_auto a
        JOIN conversations c ON c.rig=a.rig JOIN pages p ON p.id=c.page
        WHERE p.deleted IS NULL AND enabled=1 AND attempt IS NULL
        AND binding GLOB 'core:*' AND a.rig>? ORDER BY a.rig LIMIT 1",
            [after],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

// Closing a raw descriptor releases process-wide SQLite record locks.
// Core holds this probe across all concurrent wait and discovery transactions.
pub struct JournalReader {
    path: PathBuf,
    file: File,
}

impl JournalReader {
    pub fn open(profile: &Path) -> Result<Self> {
        let path = profile.join("pages.sqlite");
        let file = database_file(&path)?;
        Ok(Self { path, file })
    }

    pub fn next(&self, after: &str) -> Result<Option<(String, String)>> {
        let mut db = checked_reader(&self.path, &self.file)?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        next(&tx, after)
    }
}

struct Setting {
    binding: String,
    version: String,
    enabled: bool,
    attempt: Option<String>,
}

impl Setting {
    fn load(db: &Connection, rig: &str) -> Result<Self> {
        let key = binding(db, rig)?;
        if has_table(db, "journal_auto")?
            && let Some((saved, version, enabled, attempt)) = db
                .query_row(
                    "SELECT binding,version,enabled,attempt FROM journal_auto WHERE rig=?",
                    [rig],
                    |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get(1)?,
                            r.get::<_, bool>(2)?,
                            r.get(3)?,
                        ))
                    },
                )
                .optional()?
        {
            let scoped = saved.strip_prefix("core:");
            ensure!(scoped.unwrap_or(&saved) == key, "Journal binding changed");
            return Ok(Self {
                binding: key,
                version,
                enabled: enabled && scoped.is_some(),
                attempt,
            });
        }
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
            params![
                rig,
                format!("core:{}", self.binding),
                self.version,
                self.enabled,
                self.attempt
            ],
        )?;
        Ok(())
    }

    fn status(&self, db: &Connection, rig: &str) -> Result<Value> {
        let active = self
            .attempt
            .as_deref()
            .map(running)
            .transpose()?
            .unwrap_or(false);
        Ok(json!({
            "version":self.version,"enabled":self.enabled, "off":self.version == self.binding,
            "held":self.attempt.is_some(), "attempt":self.attempt, "running":active,
            "observed":observed(db,rig)?
        }))
    }
}

fn observed(db: &Connection, rig: &str) -> Result<i64> {
    Ok(if has_table(db, "journal")? {
        positions(db, rig, &thread(db, rig)?)?.0
    } else {
        0
    })
}

pub(crate) fn handle(db: &mut Connection, request: Request) -> Result<Value> {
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
        Status { rig } => Setting::load(&tx, &rig)?.status(&tx, &rig)?,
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
            current.status(&tx, &rig)?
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

pub(super) fn finish(db: &Connection, rig: &str, attempt: Option<String>) -> Result<()> {
    if let Some(id) = attempt {
        ensure!(
            db.execute(
                "UPDATE journal_auto SET attempt=NULL WHERE rig=? AND binding=? AND attempt=?",
                params![rig, format!("core:{}", binding(db, rig)?), id]
            )? == 1,
            "Wrong journal attempt"
        );
    } else if has_table(db, "journal_auto")? {
        ensure!(
            !db.query_row(
                "SELECT EXISTS(SELECT 1 FROM journal_auto WHERE rig=? AND attempt IS NOT NULL)",
                [rig],
                |r| r.get::<_, bool>(0)
            )?,
            "Review already claimed"
        );
    }
    Ok(())
}
