//! Core owns the registry and desired changes. The desktop owns data and
//! selection pins, and acknowledges a change only after it has settled them.
mod bundle;
mod cli;
#[cfg(test)]
mod tests;

pub use cli::{USAGE, app_cli};

use crate::{
    pages,
    transport::{Refusal, StoragePeer},
};
use anyhow::{Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum AppOperation {
    List,
    Install(bundle::Bundle),
    Approve {
        app: String,
        version: String,
    },
    Request(Change),
    Status {
        request_id: String,
    },
    Finish {
        request_id: String,
        error: Option<String>,
    },
}

#[derive(Deserialize, Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Attach,
    Detach,
    Switch,
    Default,
}

#[derive(Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Opening {
    App,
    Notes,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    request_id: String,
    kind: Kind,
    node: i64,
    revision: i64,
    app: Option<String>,
    version: Option<String>,
    default: Option<Opening>,
}

impl AppOperation {
    pub(super) fn allowed(&self, role: StoragePeer) -> bool {
        match self {
            Self::List | Self::Request(_) => matches!(role, StoragePeer::Window | StoragePeer::Cli),
            Self::Install(_) | Self::Status { .. } => role == StoragePeer::Cli,
            Self::Approve { .. } | Self::Finish { .. } => role == StoragePeer::Window,
        }
    }

    pub(super) fn execute(self, db: &mut Connection) -> Result<Value> {
        let behavior = match self {
            Self::List | Self::Status { .. } => TransactionBehavior::Deferred,
            Self::Install(bundle) => return bundle.install(db),
            _ => TransactionBehavior::Immediate,
        };
        let tx = db.transaction_with_behavior(behavior)?;
        let value = match self {
            Self::List => catalog(&tx)?,
            Self::Status { request_id } => status(&tx, &request_id)?,
            Self::Approve { app, version } => {
                let changed = tx.execute(
                    "UPDATE app_releases SET approved=1 WHERE id=? AND version=? AND approved=0",
                    params![app, version],
                )?;
                if changed == 0 {
                    release_format(&tx, &app, &version)?;
                }
                json!(true)
            }
            Self::Request(change) => change.enqueue(&tx)?,
            Self::Finish { request_id, error } => finish(&tx, &request_id, error)?,
            Self::Install(_) => unreachable!(),
        };
        tx.commit()?;
        Ok(value)
    }
}

fn generation(db: &Connection) -> Result<String> {
    Ok(db.query_one("SELECT generation FROM app_catalog", [], |r| r.get(0))?)
}

pub(super) fn catalog(db: &Connection) -> Result<Value> {
    let mut releases = Vec::new();
    let mut query = db.prepare(
        "SELECT id,version,name,format,command,approved FROM app_releases ORDER BY id,version",
    )?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let command: Option<String> = r.get(4)?;
        releases.push(json!({
            "id":r.get::<_,String>(0)?, "version":r.get::<_,String>(1)?,
            "name":r.get::<_,String>(2)?, "format":r.get::<_,i64>(3)?,
            "command":command.map(|s| serde_json::from_str::<Vec<String>>(&s)).transpose()?,
            "approved":r.get::<_,bool>(5)?,
        }));
    }
    let mut instances = Vec::new();
    let mut revisions = std::collections::BTreeMap::<i64, i64>::new();
    let mut query = db.prepare(
        "SELECT id,node,app,version,opening,revision,attached FROM app_instances ORDER BY node,revision"
    )?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        revisions.insert(r.get(1)?, r.get(5)?);
        let mut item = target(r)?;
        item["attached"] = json!(r.get::<_, bool>(6)?);
        instances.push(item);
    }
    let mut pending = Vec::new();
    let mut query = db.prepare(
        "SELECT id,node,app,version,opening,revision,kind,request_id FROM app_requests
         WHERE status='pending' ORDER BY rowid",
    )?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let mut item = target(r)?;
        item["kind"] = json!(r.get::<_, String>(6)?);
        item["requestId"] = json!(r.get::<_, String>(7)?);
        pending.push(item);
    }
    Ok(json!({"generation":generation(db)?, "releases":releases,
              "instances":instances, "revisions":revisions, "pending":pending}))
}

fn target(row: &rusqlite::Row<'_>) -> Result<Value> {
    Ok(json!({
        "id":row.get::<_,String>(0)?, "node":row.get::<_,i64>(1)?,
        "app":row.get::<_,String>(2)?, "version":row.get::<_,String>(3)?,
        "default":row.get::<_,String>(4)?, "revision":row.get::<_,i64>(5)?,
    }))
}

fn release_format(db: &Connection, app: &str, version: &str) -> Result<i64> {
    Ok(db
        .query_row(
            "SELECT format FROM app_releases WHERE id=? AND version=?",
            [app, version],
            |r| r.get(0),
        )
        .optional()?
        .ok_or_else(|| Refusal("App release is not installed".into()))?)
}

fn status(db: &Connection, key: &str) -> Result<Value> {
    Ok(db
        .query_row(
            "SELECT status,error,id,node FROM app_requests WHERE request_id=?",
            [key],
            |r| {
                Ok(json!({"requestId":key, "status":r.get::<_,String>(0)?,
            "error":r.get::<_,Option<String>>(1)?, "id":r.get::<_,String>(2)?,
            "node":r.get::<_,i64>(3)?}))
            },
        )
        .optional()?
        .ok_or_else(|| Refusal("App request not found".into()))?)
}

impl Change {
    fn enqueue(self, db: &Connection) -> Result<Value> {
        let input = serde_json::to_string(&self)?;
        let key = &self.request_id;
        let node = self.node;
        if let Some(saved) = db
            .query_row(
                "SELECT input FROM app_requests WHERE request_id=?",
                [key],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            ensure!(
                saved == input,
                Refusal("Request ID already used for a different change".into())
            );
            return status(db, key);
        }
        ensure!(
            pages::visible(db, node)?,
            Refusal("Node is unavailable".into())
        );
        let revision: i64 = db.query_one(
            "SELECT COALESCE(MAX(revision),0) FROM app_instances WHERE node=?",
            [node],
            |r| r.get(0),
        )?;
        ensure!(
            self.revision == revision,
            Refusal("Stale app revision. Refresh the catalog.".into())
        );
        let pending: bool = db.query_one(
            "SELECT EXISTS(SELECT 1 FROM app_requests WHERE node=? AND status='pending')",
            [node],
            |r| r.get(0),
        )?;
        ensure!(
            !pending,
            Refusal("An app change is already pending for this node".into())
        );

        let target = self.resolve(db)?;
        let kind = match self.kind {
            Kind::Attach => "attach",
            Kind::Switch => "switch",
            Kind::Default => "default",
            Kind::Detach => "detach",
        };
        db.execute(
            "INSERT INTO app_requests(request_id,kind,id,node,app,version,opening,revision,input)
             VALUES(?,?,?,?,?,?,?,?,?)",
            params![
                key,
                kind,
                target.id,
                node,
                target.app,
                target.version,
                target.opening,
                revision,
                input
            ],
        )?;
        status(db, key)
    }

    // Resolve optional CLI arguments against the same snapshot that admitted
    // the revision. Switching preserves the opening preference and vice versa.
    fn resolve(&self, db: &Connection) -> Result<Target> {
        let current = db
            .query_row(
                "SELECT id,app,version,opening FROM app_instances WHERE node=? AND attached=1",
                [self.node],
                |r| {
                    Ok(Target {
                        id: r.get(0)?,
                        app: r.get(1)?,
                        version: r.get(2)?,
                        opening: r.get(3)?,
                    })
                },
            )
            .optional()?;
        let version = || {
            self.version
                .clone()
                .ok_or_else(|| Refusal("Choose a release".into()))
        };
        let opening = |value| match value {
            Opening::App => "app".to_owned(),
            Opening::Notes => "notes".to_owned(),
        };

        if self.kind == Kind::Attach {
            ensure!(
                current.is_none(),
                Refusal("Detach the existing app first".into())
            );
            let app = self
                .app
                .clone()
                .ok_or_else(|| Refusal("Choose an app".into()))?;
            let version = version()?;
            let format = release_format(db, &app, &version)?;
            let prior = db
                .query_row(
                    "SELECT i.id,r.format FROM app_instances i JOIN app_releases r
                 ON r.id=i.app AND r.version=i.version WHERE i.node=? AND i.app=?",
                    params![self.node, app],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)),
                )
                .optional()?;
            let id = match prior {
                Some((id, previous)) => {
                    ensure!(
                        previous == format,
                        Refusal("Incompatible data format".into())
                    );
                    id
                }
                None => crate::uuid()?,
            };
            return Ok(Target {
                id,
                app,
                version,
                opening: opening(self.default.unwrap_or(Opening::App)),
            });
        }

        let mut target = current.ok_or_else(|| Refusal("No attached app".into()))?;
        ensure!(
            self.app.as_ref().is_none_or(|a| a == &target.app),
            Refusal("App changed".into())
        );
        if self.kind == Kind::Switch {
            let next = version()?;
            ensure!(
                next != target.version,
                Refusal("Release is already selected".into())
            );
            ensure!(
                release_format(db, &target.app, &target.version)?
                    == release_format(db, &target.app, &next)?,
                Refusal("Incompatible data format".into())
            );
            target.version = next;
        }
        if self.kind == Kind::Default {
            target.opening = opening(
                self.default
                    .ok_or_else(|| Refusal("Choose a default".into()))?,
            );
        }
        Ok(target)
    }
}

struct Target {
    id: String,
    app: String,
    version: String,
    opening: String,
}

fn finish(db: &Connection, key: &str, error: Option<String>) -> Result<Value> {
    let receipt = status(db, key)?;
    let outcome = if error.is_some() {
        "rejected"
    } else {
        "applied"
    };
    if receipt["status"] != "pending" {
        ensure!(
            receipt["status"] == outcome && receipt["error"] == json!(error),
            Refusal("App request already settled differently".into())
        );
        return Ok(receipt);
    }
    if error.is_none() {
        let changed = db.execute(
            "INSERT INTO app_instances(id,node,app,version,attached,opening,revision)
             SELECT q.id,q.node,q.app,q.version,q.kind!='detach',q.opening,q.revision+1
             FROM app_requests q JOIN app_releases r ON r.id=q.app AND r.version=q.version
             WHERE q.request_id=? AND r.approved=1
             ON CONFLICT(id) DO UPDATE SET version=excluded.version, attached=excluded.attached,
                opening=excluded.opening, revision=excluded.revision",
            [key],
        )?;
        ensure!(
            changed == 1,
            Refusal("Approve the exact app release first".into())
        );
    }
    db.execute(
        "UPDATE app_requests SET status=?,error=? WHERE request_id=?",
        params![outcome, error, key],
    )?;
    status(db, key)
}
