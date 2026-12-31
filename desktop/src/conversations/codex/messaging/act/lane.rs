//! Serialize one conversation's provider work. The watch lock is only taken
//! around SQLite decisions. See and other conversations keep running during I/O.
use super::adapter::Session;
use super::*;
use crate::conversations::{
    CoreStore, IMPORTED,
    codex::home,
    see::record::{Record, SOURCE},
    working_directory,
};
use rig_rules::{Need, Phase};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub(crate) struct Lanes(Mutex<HashMap<String, Arc<Lane>>>);
#[derive(Default)]
pub(crate) struct Lane {
    pub provider: Mutex<()>,
    pub(crate) stream: Mutex<Option<(String, u64)>>,
    pub watching_tools: std::sync::atomic::AtomicBool,
    pub wake_pending: std::sync::atomic::AtomicBool,
    pub(super) failed_check: Mutex<Option<(String, i64, std::time::Instant)>>,
    pub(super) stopping: Mutex<Option<View>>,
}
impl Lanes {
    pub(crate) fn get(&self, rig: &str) -> Arc<Lane> {
        self.0
            .lock()
            .unwrap()
            .entry(rig.into())
            .or_default()
            .clone()
    }
}

pub(super) struct Observed {
    pub started: Option<u64>,
    pub current: Current,
    pub need: Option<Need>,
}

pub(super) fn binding(db: &Connection, rig: &str) -> Result<Binding> {
    let (root, cwd, thread, imported): (String, String, String, bool) = db.query_one(
        &format!(
            "SELECT root,cwd,session,{IMPORTED} FROM conversations
        WHERE rig=? AND session IS NOT NULL"
        ),
        [rig],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    Ok(Binding {
        root,
        cwd: working_directory(db, &cwd, imported)?,
        thread,
        imported,
    })
}

fn read_record(db: &Connection, rig: &str) -> Result<Record> {
    let mut stmt = db.prepare_cached(&format!("{SOURCE} AND c.rig=?"))?;
    let mut rows = stmt.query([rig])?;
    Record::read(rows.next()?.context("Unknown conversation")?)
}
pub(super) fn running(db: &Connection, rig: &str) -> Result<bool> {
    Ok(matches!(
        read_record(db, rig)?.rows.latest().turn.map(|t| t.phase),
        Some(Phase::Running(_))
    ))
}
pub(super) fn observed(db: &Connection, rig: &str) -> Result<Observed> {
    let record = read_record(db, rig)?;
    let turn = record.rows.latest().turn;
    let phase = turn.map(|t| t.phase);
    let resume = record.rows.held().then_some(match phase {
        Some(Phase::Abandoned) => {
            "You were cut off. Check what is already there before repeating anything."
        }
        _ => "Continue.",
    });
    Ok(Observed {
        started: record.started,
        need: match phase {
            Some(Phase::Running(n)) => n,
            _ => None,
        },
        current: Current {
            binding: binding(db, rig)?,
            view: View {
                turn: turn.map(|t| t.id.to_string()),
                change: record.history.try_into()?,
            },
            running: matches!(phase, Some(Phase::Running(_))),
            held: resume.is_some(),
            resume,
        },
    })
}

pub(super) fn session(b: &Binding) -> Result<Session> {
    ensure!(home()? == b.root, "Codex home changed");
    Session::open(b.clone())
}

pub(super) fn submit(
    see: &See,
    mut state: Current,
    db: &mut Connection,
    request: Send,
) -> Result<()> {
    let rig = request.rig.clone();
    if let Some(a) = lookup(db, &request.client)? {
        ensure!(a.request == request, "Conflicting submission");
        return Ok(());
    }
    request.validate()?;
    if let Source::Resume { view } = &request.source {
        ensure!(
            state.view == *view && state.resume == Some(request.text.as_str()),
            "Conversation changed"
        );
    }
    if let Source::Again { view, .. } = &request.source {
        ensure!(view == &state.view, "Conversation changed");
    }
    // Resume, explicit retries and a new message after Stop must bypass the
    // paused mailbox. Only the in-memory permit can dispatch this exact claim.
    if crate::conversations::bridge::is_claude(db, &rig)? {
        return see.deciding(|live| {
            let bridge = live.claude.get(&rig).context("Claude disconnected")?;
            ensure!(
                bridge.connected() && bridge.direct.is_none() && (!state.running || bridge.can_steer),
                "Wait for Claude to be idle"
            );
            let permit = claim(
                live,
                db,
                request,
                now_ms()?,
                |_, _, _| Ok(()),
                |tx| Ok(observed(tx, &rig)?.current),
            )?
            .context("Claim reused")?;
            let r = permit.request;
            live.claude.get_mut(&rig).unwrap().direct = Some(json!({
                "client":r.client,"text":r.text,"personal":matches!(r.source, Source::Window | Source::Resume { .. } | Source::Again { .. })
            }));
            Ok(())
        });
    }
    let mut s = session(&state.binding)?;
    s.workspace(db, &rig)?;
    if let Source::Again { parent, .. } = &request.source {
        let original = by_id(db, &rig, *parent)?;
        s.observe(see, db, &[&original.request.client])?;
        ensure!(by_id(db, &rig, *parent)?.retryable(), "Delivery changed");
        if let Some(node) = crate::conversations::beginning::retry(db, &rig, *parent)? {
            s.resume_for_delivery(db, &rig, Some(node))?;
        }
    }
    s.prepare(&request, &mut state)?;
    let claim = see.deciding(|live| {
        claim(
            live,
            db,
            request,
            now_ms()?,
            |_, _, _| Ok(()),
            |tx| {
                ensure!(binding(tx, &rig)? == s.binding, "Binding changed");
                Ok(state)
            },
        )
    })?;
    submit_claim(see, db, &mut s, claim)
}

pub(super) fn submit_claim(
    see: &See,
    db: &mut Connection,
    s: &mut Session,
    permit: Option<Permit>,
) -> Result<()> {
    let Some(permit) = permit else { return Ok(()) };
    let client = permit.request.client.clone();
    // The committed claim is visible even while the provider is slow.
    see.changed();
    let proof = s.submit(permit);
    // A committed claim remains applied even when recording its receipt
    // fails. The passive sweep will look for evidence, never resubmit.
    let unsaved = if proof == Proof::Refused {
        "Reply refused. Rig couldn't save the refusal."
    } else {
        "Delivery uncertain. Rig couldn't save the receipt."
    };
    see.deciding(|live| {
        if let Err(e) = record(db, &client, &s.binding, proof) {
            eprintln!("Act receipt not saved: {e}");
            live.submissions.insert(client, Some(unsaved));
        } else {
            live.submissions.remove(&client);
        }
        Ok(())
    })?;
    Ok(())
}

pub(super) fn by_id(db: &Connection, rig: &str, id: i64) -> Result<Saved> {
    let client: String = db.query_one(
        "SELECT client FROM attempt WHERE rig=? AND id=?",
        params![rig, id],
        |r| r.get(0),
    )?;
    lookup(db, &client)?.context("Missing attempt")
}

impl CoreStore {
    // Called after a See read, including the first read after a restart.
    // Empty chats cost one indexed lookup. Busy lanes get the next repair.
    pub(crate) fn reconcile(self: &Arc<Self>, db: &Connection, rig: &str) -> Result<()> {
        let ids = db.prepare_cached(
            "SELECT client FROM attempt WHERE rig=? AND evidence IN ('pending','unknown','queued')
             AND removal IS NOT 'deleted'"
        )?.query_map([rig], |r| r.get::<_,String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        if ids.is_empty() {
            return Ok(());
        }
        let store = self.clone();
        let rig = rig.to_owned();
        let lane = self.see.lanes.get(&rig);
        std::thread::Builder::new()
            .name("delivery".into())
            .spawn(move || {
                let Ok(_guard) = lane.provider.try_lock() else {
                    return;
                };
                if let Err(e) = store.scan(&rig, &ids) {
                    eprintln!("Cannot reconcile delivery: {e}")
                }
            })?;
        Ok(())
    }

    fn scan(&self, rig: &str, ids: &[String]) -> Result<()> {
        let db = &mut self.writer()?.0;
        let b = binding(db, rig)?;
        let result = match session(&b) {
            Ok(mut s) => s.observe(
                &self.see,
                db,
                &ids.iter().map(String::as_str).collect::<Vec<_>>(),
            ),
            Err(e) => {
                for id in ids {
                    record(db, id, &b, Proof::Checking(e.to_string()))?;
                }
                Err(e)
            }
        };
        if let Ok(sequence) = crate::versions::sequence(db) {
            self.publish(sequence, None);
        }
        self.see.changed();
        result
    }
}
