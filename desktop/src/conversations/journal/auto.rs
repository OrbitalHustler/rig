use super::{load, positions, thread};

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

struct Setting {
    binding: String,
    version: String,
    enabled: bool,
    attempt: Option<String>,
}

impl Setting {
    fn load(db: &Connection, rig: &str) -> Result<Self> {
        let native = thread(db, rig)?;
        if let Some(setting) = db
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
        let link = load(db, rig)?;
        let identity = serde_json::to_vec(&(rig, link.profile, native, link.cwd, link.imported))?;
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
    Ok(positions(db, rig)?.0)
}

pub(crate) fn handle(db: &mut Connection, request: Request) -> Result<Value> {
    use Request::*;
    let read = matches!(request, Status { .. });
    let tx = db.transaction_with_behavior(if read {
        TransactionBehavior::Deferred
    } else {
        TransactionBehavior::Immediate
    })?;
    let value = match request {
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
                current.version == version && manual && current.attempt.is_none(),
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
    ensure!(
        tx.execute(
            "UPDATE journal_auto SET attempt=NULL WHERE rig=? AND attempt=?",
            [rig, attempt]
        )? == 1,
        "Wrong journal attempt"
    );
    Ok(())
}
