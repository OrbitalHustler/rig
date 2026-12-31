//! Window and inbox share one lane and claim per delivery.
use super::super::valid_uuid;
use super::{Budget, Client, Purpose, ThreadKind, receipt};
use crate::conversations::{
    see::{Live, See},
    together::{self, delivery, mail},
};
use anyhow::{Context, Result, bail, ensure};
use rig_rules::{TurnId, team::Evidence};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior::Immediate, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn now_ms() -> Result<i64> {
    use std::time::{SystemTime, UNIX_EPOCH};
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

mod adapter;
mod approval;
mod lane;
pub(crate) mod legacy;
pub(crate) mod screenshots;
pub mod talk;
#[cfg(test)]
pub(crate) mod tests;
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
    Promote {
        request: String,
    },
    Again {
        view: View,
        parent: i64,
    },
    Resume {
        view: View,
    },
    // Existing provider queue entries keep their attribution.
    Agent {},
    // Receipts from the previous delivery system still label the Chat history.
    Wake {
        #[serde(default)]
        request: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        news: Option<delivery::News>,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    reply_to: Option<String>,
}

impl Send {
    fn validate(&self) -> Result<()> {
        ensure!(
            // Again copies the exact stored batch, including headers added
            // after intake. claim checks its parent, text and mode together.
            valid_uuid(&self.client)
                && !self.text.trim().is_empty()
                && (matches!(self.source, Source::Again { .. })
                    || self.text.len() <= crate::conversations::cli::MAX_INPUT),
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
        "INSERT OR REPLACE INTO draft(rig,text) VALUES (?,?)",
        params![rig, text],
    )?;
    Ok(())
}

// Commit the selected question, words and claim together. Later receives
// its provider client only when the conversation can accept the batch.
fn accept_words(db: &Connection, live: &Live, request: &Send, now: i64) -> Result<()> {
    let who = together::number(db, &request.rig)?;
    if let Some(question) = &request.reply_to {
        mail::answering(db, live, who, question)?;
    }
    db.execute(
        "INSERT INTO team_mail(request,recipient,created,words,reply_to,client)
         VALUES(?1,?2,?3,?4,?5,CASE WHEN ?6 THEN ?1 END)",
        params![
            request.client,
            who,
            now,
            request.text,
            request.reply_to,
            request.mode == Mode::Now
        ],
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
    created: u64,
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
            diagnostic,confirmed,conflict,created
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
        created: r.get(11)?,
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
    fn cards(&self, db: &Connection) -> Result<Option<delivery::Cards>> {
        match &self.request.source {
            Source::Wake { news, .. } => {
                delivery::cards(db, &self.request.client, true, news.as_ref())
            }
            Source::Window => delivery::cards(db, &self.request.client, false, None),
            Source::Again { parent, .. } => lane::by_id(db, &self.request.rig, *parent)?.cards(db),
            _ => Ok(None),
        }
    }
    fn retryable(&self) -> bool {
        self.removal.is_none()
            && self.diagnostic.is_none()
            && self.conflict.is_none()
            && matches!(self.request.source, Source::Window | Source::Again { .. })
            && matches!(self.evidence, Evidence::Unknown | Evidence::Refused)
    }
}

// Deliberately not Clone, persisted or reconstructed by recovery.
struct Permit {
    expected: Vec<Value>,
    input: Vec<Value>,
    request: Send,
    current: Current,
}

// The trusted caller verifies authority (including the pair) before lookup.
// Only new requests need a binding and a freshly checked, current See view.
fn claim(
    live: &mut Live,
    db: &mut Connection,
    mut request: Send,
    now: i64,
    authority: impl FnOnce(&Connection, &Send, &Live) -> Result<()>,
    current: impl FnOnce(&Connection) -> Result<Current>,
) -> Result<Option<Permit>> {
    let tx = db.transaction_with_behavior(Immediate)?;
    authority(&tx, &request, live)?;
    if let Some(saved) = lookup(&tx, &request.client)? {
        ensure!(saved.request == request, "Conflicting submission");
        return Ok(None);
    }
    let batch_delivery = matches!(request.source, Source::Wake { .. });
    let mut batch = None;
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
            retry = Some(*parent);
        }
        Source::Resume { view } => ensure!(
            view == &state.view
                && !state.running
                && request.mode == Mode::Now
                && state.resume == Some(request.text.as_str()),
            "Cannot resume"
        ),
        Source::Promote { request: id } => {
            ensure!(
                request.mode == Mode::Now && request.reply_to.is_none(),
                "Invalid promotion"
            );
            batch = Some((
                None,
                delivery::promote(&tx, &request.rig, id, &request.text)?,
            ));
        }
        Source::Wake { request: None, .. } if request.mode == Mode::Now => {
            let (turn, last) = live
                .follow_up
                .get(&request.rig)
                .context("No follow-up due")?;
            ensure!(
                state.view.turn.as_ref() == Some(turn) && (state.running || state.held),
                "Turn changed"
            );
            batch = Some((None, delivery::follow_up(&tx, &request.rig, *last)?));
        }
        Source::Wake { request: wait, .. } => {
            ensure!(
                request.mode == Mode::Later && !state.running && !state.held,
                "Cannot wake this conversation"
            );
            batch = Some((
                wait.clone(),
                delivery::freeze(&tx, &request.rig, wait.as_deref())?,
            ));
        }
        Source::Agent { .. } => bail!("Existing command deliveries cannot be submitted again"),
    }
    if let Some((id, selected)) = &mut batch {
        request.text = std::mem::take(&mut selected.text);
        // Deferred input retains its attribution. Only intake clears the draft.
        request.source = if selected.from_user {
            Source::Window
        } else {
            Source::Wake {
                request: id.clone(),
                news: selected.news.clone(),
            }
        };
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
    if request.reply_to.is_some() {
        accept_words(&tx, live, &request, now)?;
    }
    if let Some((wait, selected)) = batch {
        delivery::claimed(
            &selected,
            &tx,
            &request.rig,
            wait.as_deref(),
            &request.client,
        )?;
    }
    let expected = screenshots::input(&tx, &request)?;
    let input = screenshots::inline(&expected)?;
    tx.commit()?;
    if request.mode == Mode::Now && batch_delivery {
        live.follow_up.remove(&request.rig);
    }
    live.submissions.insert(request.client.clone(), None);
    Ok(Some(Permit {
        expected,
        input,
        request,
        current: state,
    }))
}

#[derive(Debug, PartialEq)]
enum Proof {
    Accepted,
    Receipt(String),
    Conflict,
    Queue(String),
    Read(TurnId, String),
    Miss,
    Refused,
    Checking(String),
}

// A matching item may be the first news of a new turn. Its receipt
// persists, while the reason to refresh lasts only until the next reading.
fn record(
    db: &mut Connection,
    client: &str,
    binding: &Binding,
    proof: Proof,
) -> Result<Option<String>> {
    let tx = db.transaction_with_behavior(Immediate)?;
    let mut a = lookup(&tx, client)?.context("Unknown attempt")?;
    ensure!(&a.binding == binding, "Binding changed");
    let mut diagnostic = None;
    let confirmed = matches!(proof, Proof::Receipt(_));
    let observed = match proof {
        Proof::Accepted => {
            a.confirmed = true;
            None
        }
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
        // A steer can be acknowledged before its user item is published.
        // A fresh scan after the running turn ends can still establish loss.
        Proof::Miss
            if a.confirmed
                && a.evidence == Evidence::Pending
                && lane::running(&tx, &a.request.rig)? =>
        {
            None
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
    let mut refresh = None;
    if observed.is_some_and(|next| a.evidence.record(next)) {
        let (state, turn) = match a.evidence {
            Evidence::Read(id) => {
                let turn = id.to_string();
                if tx
                    .prepare_cached("SELECT 1 FROM see WHERE rig=? AND turn IS NOT ?")?
                    .exists(params![a.request.rig, turn])?
                {
                    refresh = Some(a.request.rig);
                }
                ("read", Some(turn))
            }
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
    if matches!(a.evidence, Evidence::Read(_)) && a.conflict.is_none() {
        delivery::entered(&tx, client)?;
    }
    tx.commit()?;
    Ok(refresh)
}

pub(crate) fn claim_claude(
    db: &mut Connection,
    live: &mut Live,
    rig: &str,
) -> Result<Option<Value>> {
    // An idle mod with no outstanding submission has already sent its receipt.
    // A lost HTTP response is ambiguous. Never replay the claim automatically.
    let mut stale = db.prepare_cached(
        "UPDATE attempt SET evidence='unknown' WHERE rig=? AND evidence='pending' RETURNING client",
    )?;
    for client in stale.query_map([rig], |r| r.get::<_, String>(0))? {
        live.submissions.remove(&client?);
    }
    drop(stale);
    let wake = if live.follow_up.contains_key(rig) {
        None
    } else if let Some(wake) = delivery::ready(db, rig)? {
        Some(wake)
    } else {
        return Ok(None);
    };
    let send = Send {
        rig: rig.to_owned(),
        client: crate::uuid()?,
        reply_to: None,
        source: Source::Wake {
            request: wake.as_ref().and_then(|w| w.request.clone()),
            news: None,
        },
        mode: if wake.is_some() {
            Mode::Later
        } else {
            Mode::Now
        },
        text: String::new(),
    };
    let permit = claim(
        live,
        db,
        send,
        now_ms()?,
        |tx, _, _| {
            ensure!(
                wake.is_none() || delivery::ready(tx, rig)? == wake,
                "Wait changed"
            );
            Ok(())
        },
        |tx| Ok(lane::observed(tx, rig)?.current),
    )?
    .context("Claim reused")?;
    let r = permit.request;
    Ok(Some(
        json!({"client":r.client,"text":r.text,"personal":matches!(r.source,Source::Window)}),
    ))
}

pub(crate) fn acknowledge_claude(
    db: &mut Connection,
    live: &mut Live,
    rig: &str,
    receipt: &Value,
) -> Result<()> {
    let client = receipt["client"].as_str().context("Missing client")?;
    let tx = db.transaction_with_behavior(Immediate)?;
    let turn = receipt["turn"].as_str().filter(|s| valid_uuid(s));
    if receipt["ok"] == true && turn.is_some() {
        if tx.execute(
            "UPDATE attempt SET evidence='read',read_turn=?,item=client
             WHERE rig=? AND client=? AND evidence IN ('pending','unknown')",
            params![turn, rig, client],
        )? == 1
        {
            delivery::entered(&tx, client)?;
        }
    } else {
        tx.execute(
            "UPDATE attempt SET evidence='unknown' WHERE rig=? AND client=? AND evidence='pending'",
            params![rig, client],
        )?;
    }
    tx.commit()?;
    live.submissions.remove(client);
    Ok(())
}

// Same Later intake as the regular composer, in the document transaction.
// This composer does not own the ordinary chat draft.
pub(crate) fn queue_document(
    db: &Connection,
    live: &Live,
    rig: &str,
    client: &str,
    text: &str,
) -> Result<()> {
    let send = Send {
        rig: rig.into(),
        client: client.into(),
        text: text.into(),
        source: Source::Window,
        mode: Mode::Later,
        reply_to: None,
    };
    send.validate()?;
    accept_words(db, live, &send, now_ms()?)
}
