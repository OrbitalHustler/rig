//! Window, command and wake share one lane and claim per delivery.
use super::super::valid_uuid;
use super::{Budget, Client, Purpose, ThreadKind, receipt};
use anyhow::{Context, Result, bail, ensure};
use rig_rules::{TurnId, team::Evidence};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior::Immediate, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

mod adapter;
mod approval;
pub(crate) mod command;
mod lane;
pub(crate) mod legacy;
pub mod talk;
#[cfg(test)]
mod tests;
pub(crate) mod window;
pub(crate) use lane::Lanes;
pub(crate) mod notice;

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Binding {
    root: String,
    cwd: String,
    thread: String,
    imported: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct View {
    turn: Option<String>,
    change: i64,
}

#[derive(Serialize, Deserialize)]
struct Remove {
    client: String,
    queue: String,
}

// A stop targets the exact displayed turn and change in this conversation.
#[derive(Serialize, Deserialize)]
struct Stop {
    view: View,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
enum Source {
    Window,
    Again {
        view: View,
        parent: i64,
    },
    Resume {
        view: View,
    },
    Agent {},
    // Receipts from the previous delivery system still label the Chat history.
    Wake {
        #[serde(default)]
        request: Option<String>,
    },
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
enum Mode {
    Now,
    Later,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
struct Send {
    rig: String,
    client: String,
    source: Source,
    mode: Mode,
    text: String,
}

impl Send {
    fn validate(&self) -> Result<()> {
        ensure!(
            valid_uuid(&self.client) && !self.text.trim().is_empty() && self.text.len() <= 65536,
            "Invalid submission"
        );
        Ok(())
    }
}

fn draft(db: &Connection, rig: &str) -> Result<String> {
    Ok(db
        .query_row("SELECT text FROM draft WHERE rig=?", [rig], |r| r.get(0))
        .optional()?
        .unwrap_or_default())
}

fn save(db: &Connection, rig: &str, text: &str) -> Result<()> {
    db.execute(
        "INSERT INTO draft VALUES (?,?) ON CONFLICT(rig) DO UPDATE SET text=excluded.text",
        params![rig, text],
    )?;
    Ok(())
}

struct Current {
    binding: Binding,
    view: View,
    held: bool,
    running: bool,
    resume: Option<&'static str>,
}

#[derive(Debug)]
struct Saved {
    id: i64,
    binding: Binding,
    request: Send,
    evidence: Evidence,
    queue: Option<String>,
    confirmed: bool,
    conflict: Option<String>,
    item: Option<String>,
    removal: Option<String>,
    diagnostic: Option<String>,
}

fn lookup(db: &Connection, client: &str) -> Result<Option<Saved>> {
    let mut stmt = db.prepare(
        "SELECT id,binding,request,evidence,queue,read_turn,item,removal,
            diagnostic,confirmed,conflict
        FROM attempt WHERE client=?",
    )?;
    let mut rows = stmt.query([client])?;
    let Some(r) = rows.next()? else {
        return Ok(None);
    };
    let evidence = match r.get::<_, String>(3)?.as_str() {
        "pending" => Evidence::Pending,
        "unknown" => Evidence::Unknown,
        "queued" => Evidence::Queued,
        "refused" => Evidence::Refused,
        "read" => Evidence::Read(r.get::<_, String>(5)?.parse()?),
        _ => bail!("Bad evidence"),
    };
    Ok(Some(Saved {
        id: r.get(0)?,
        binding: serde_json::from_str(&r.get::<_, String>(1)?)?,
        request: serde_json::from_str(&r.get::<_, String>(2)?)?,
        evidence,
        queue: r.get(4)?,
        item: r.get(6)?,
        removal: r.get(7)?,
        diagnostic: r.get(8)?,
        confirmed: r.get(9)?,
        conflict: r.get(10)?,
    }))
}

impl Saved {
    fn receipt(self) -> Option<String> {
        self.queue.filter(|_| self.confirmed)
    }
    fn retryable(&self) -> bool {
        self.removal.is_none()
            && self.diagnostic.is_none()
            && self.conflict.is_none()
            && matches!(self.request.source, Source::Window | Source::Again { .. })
            && matches!(self.evidence, Evidence::Unknown | Evidence::Refused)
    }
}

enum Claim {
    Replay(Saved),
    New(Permit),
}
// Deliberately not Clone, persisted or reconstructed by recovery.
struct Permit {
    request: Send,
    current: Current,
}

// The trusted caller verifies authority (including the pair) before lookup.
// Only new requests need a binding and a freshly checked, current See view.
fn claim(
    db: &mut Connection,
    mut request: Send,
    now: i64,
    authority: impl FnOnce(&Connection, &Send) -> Result<()>,
    current: impl FnOnce(&Connection) -> Result<Current>,
) -> Result<Claim> {
    let tx = db.transaction_with_behavior(Immediate)?;
    authority(&tx, &request)?;
    if let Some(saved) = lookup(&tx, &request.client)? {
        ensure!(saved.request == request, "Conflicting submission");
        return Ok(Claim::Replay(saved));
    }
    if let Source::Wake { request: wait } = &request.source {
        request.text =
            crate::conversations::together::delivery::freeze(&tx, &request.rig, wait.as_deref())?;
    }
    // The lane validates user input before connecting. A wake is generated
    // here and can contain several conversations' worth of replies.
    let state = current(&tx)?;
    let mut retry = None;
    match &request.source {
        Source::Window => {
            save(&tx, &request.rig, "")?;
        }
        Source::Again { view, parent } => {
            ensure!(view == &state.view, "Conversation changed");
            let previous = lane::by_id(&tx, &request.rig, *parent)?;
            ensure!(
                previous.binding == state.binding
                    && previous.retryable()
                    && previous.request.text == request.text
                    && previous.request.mode == request.mode,
                "Retry changed"
            );
            retry = Some(parent);
        }
        Source::Resume { view } => ensure!(
            view == &state.view
                && !state.running
                && request.mode == Mode::Now
                && state.resume == Some(request.text.as_str()),
            "Cannot resume"
        ),
        Source::Wake { .. } => {
            ensure!(
                request.mode == Mode::Later && !state.running && !state.held,
                "Cannot wake this conversation"
            );
        }
        Source::Agent { .. } => {
            ensure!(
                request.mode == Mode::Later && !state.held,
                "Held conversation"
            );
        }
    }
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,retry_of,evidence)
         VALUES(?,?,?,?,?,?,?,'pending')",
        params![
            request.client,
            request.rig,
            serde_json::to_string(&state.binding)?,
            serde_json::to_string(&request)?,
            serde_json::to_string(&state.view)?,
            now / 1000,
            retry
        ],
    )?;
    if let Source::Wake { request: wait } = &request.source {
        crate::conversations::together::delivery::claimed(
            &tx,
            &request.rig,
            wait.as_deref(),
            &request.client,
        )?;
    }
    tx.commit()?;
    Ok(Claim::New(Permit {
        request,
        current: state,
    }))
}

#[derive(Debug, PartialEq)]
enum Proof {
    Receipt(String),
    Conflict,
    Queue(String),
    Read(TurnId, String),
    Miss,
    Refused,
    Checking(String),
}

fn record(db: &mut Connection, client: &str, binding: &Binding, proof: Proof) -> Result<()> {
    let tx = db.transaction_with_behavior(Immediate)?;
    let mut a = lookup(&tx, client)?.context("Unknown attempt")?;
    ensure!(&a.binding == binding, "Binding changed");
    let mut diagnostic = None;
    let confirmed = matches!(proof, Proof::Receipt(_));
    let observed = match proof {
        Proof::Receipt(q) | Proof::Queue(q) if a.queue.as_ref().is_none_or(|old| old == &q) => {
            a.queue = Some(q);
            a.confirmed |= confirmed;
            Some(Evidence::Queued)
        }
        Proof::Read(turn, item)
            if a.item
                .as_ref()
                .is_none_or(|old| old == &item && a.evidence == Evidence::Read(turn)) =>
        {
            a.item = Some(item);
            Some(Evidence::Read(turn))
        }
        Proof::Miss => Some(Evidence::Unknown),
        Proof::Refused => Some(Evidence::Refused),
        Proof::Checking(error) => {
            diagnostic = Some(error);
            None
        }
        _ => {
            a.conflict = Some("Duplicate or conflicting client ID".into());
            None
        }
    };
    if observed.is_some_and(|next| a.evidence.record(next)) {
        let (state, turn) = match a.evidence {
            Evidence::Read(id) => ("read", Some(id.to_string())),
            Evidence::Queued => ("queued", None),
            Evidence::Unknown => ("unknown", None),
            Evidence::Refused => ("refused", None),
            _ => unreachable!(),
        };
        tx.execute(
            "UPDATE attempt SET evidence=?,read_turn=?,item=?,
             removal=CASE WHEN ? IN ('read','queued') THEN NULL ELSE removal END WHERE id=?",
            params![state, turn, a.item, state, a.id],
        )?;
    }
    tx.execute(
        "UPDATE attempt SET queue=?,confirmed=?,diagnostic=?,conflict=? WHERE id=?",
        params![a.queue, a.confirmed, diagnostic, a.conflict, a.id],
    )?;
    if let Source::Wake { .. } = &a.request.source
        && matches!(a.evidence, Evidence::Read(_))
        && a.conflict.is_none()
    {
        crate::conversations::together::delivery::entered(&tx, client)?;
    }
    tx.commit()?;
    Ok(())
}
