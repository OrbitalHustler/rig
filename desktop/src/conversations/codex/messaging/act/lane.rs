//! Serialize one conversation's provider work. The watch lock is only taken
//! around SQLite decisions. See and other conversations keep running during I/O.
use super::adapter::Session;
use super::*;
use crate::conversations::{
    CoreStore, IMPORTED,
    codex::home,
    see::{
        See,
        record::{Record, SOURCE},
    },
    working_directory,
};
use rig_rules::{Need, Phase, Watch};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[derive(Default)]
pub(crate) struct Lanes(Mutex<HashMap<String, Arc<Mutex<Lane>>>>);
#[derive(Default)]
pub(super) struct Lane {
    pub stopping: Option<View>,
}
impl Lanes {
    pub(super) fn get(&self, rig: &str) -> Arc<Mutex<Lane>> {
        self.0
            .lock()
            .unwrap()
            .entry(rig.into())
            .or_default()
            .clone()
    }
}

pub(super) struct Observed {
    pub current: Current,
    pub need: Option<Need>,
}

pub(super) fn binding(db: &Connection, rig: &str) -> Result<Binding> {
    let (root, cwd, thread, imported): (String, String, String, bool) = db.query_one(
        &format!(
            "SELECT root,cwd,session,{IMPORTED} FROM conversations
        WHERE rig=? AND provider='codex' AND session IS NOT NULL"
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

pub(super) fn observed(db: &Connection, rig: &str) -> Result<Observed> {
    let mut stmt = db.prepare_cached(&format!("{SOURCE} AND c.rig=?"))?;
    let mut rows = stmt.query([rig])?;
    let record = Record::read(rows.next()?.context("Unknown conversation")?)?;
    let turn = record.rows.latest().turn;
    let phase = turn.map(|t| t.phase);
    let resume = match phase {
        Some(Phase::Interrupted(_)) => Some("Continue."),
        Some(Phase::Abandoned) => {
            Some("You were cut off. Check what is already there before repeating anything.")
        }
        _ => None,
    };
    Ok(Observed {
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

pub(super) fn checked(see: &See, db: &Connection, rig: &str) -> Result<Observed> {
    see.watched(rig, |watch| {
        ensure!(watch == Watch::Current, "Conversation unavailable");
        observed(db, rig)
    })
}

pub(super) fn session(b: &Binding) -> Result<Session> {
    ensure!(home()? == b.root, "Codex home changed");
    Session::open(b.clone())
}

pub(super) fn submit(see: &See, db: &mut Connection, request: Send) -> Result<()> {
    deliver(see, db, request, |_| Ok(()), || Ok(())).map(drop)
}
pub(super) fn deliver(
    see: &See,
    db: &mut Connection,
    request: Send,
    authority: impl Fn(&Connection) -> Result<()>,
    before: impl FnOnce() -> Result<()>,
) -> Result<Option<String>> {
    authority(db)?;
    let rig = request.rig.clone();
    if let Some(a) = lookup(db, &request.client)? {
        ensure!(a.request == request, "Conflicting submission");
        return Ok(a.receipt());
    }
    request.validate()?;
    let fresh = matches!(
        request.source,
        Source::Window | Source::Agent { .. } | Source::Wake { .. }
    );
    let mut state = if fresh {
        observed(db, &rig)?
    } else {
        checked(see, db, &rig)?
    }
    .current;
    if let Source::Resume { view } = &request.source {
        ensure!(
            state.view == *view && state.resume == Some(request.text.as_str()),
            "Conversation changed"
        );
    }
    let mut s = session(&state.binding)?;
    if let Source::Again { parent, view } = &request.source {
        ensure!(view == &state.view, "Conversation changed");
        let original = by_id(db, &rig, *parent)?;
        s.observe(db, &[&original.request.client])?;
        ensure!(by_id(db, &rig, *parent)?.retryable(), "Delivery changed");
    }
    s.prepare(&request, &mut state)?;
    before()?;
    let client = request.client.clone();
    // Joining can invalidate the passive read. The joined socket has just
    // checked the binding and latest turn. Only targeted actions also need
    // the exact persisted See revision that was shown before joining.
    let claim = claim(
        db,
        request,
        command::now_ms()?,
        |tx, _| authority(tx),
        |tx| {
            let current = observed(tx, &rig)?.current;
            ensure!(current.binding == s.binding, "Binding changed");
            Ok(if fresh { state } else { current })
        },
    )?;
    match claim {
        Claim::Replay(a) => Ok(a.receipt()),
        Claim::New(permit) => {
            see.changed();
            let proof = s.submit(permit);
            let receipt = match &proof {
                Proof::Receipt(q) => Some(q.clone()),
                _ => None,
            };
            // A committed claim remains applied even when recording its receipt
            // fails. The passive sweep will look for evidence, never resubmit.
            if let Err(e) = record(db, &client, &s.binding, proof) {
                eprintln!("Act receipt not saved: {e}");
            }
            Ok(receipt)
        }
    }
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
                let Ok(_guard) = lane.try_lock() else { return };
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
            Ok(mut s) => s.observe(db, &ids.iter().map(String::as_str).collect::<Vec<_>>()),
            Err(e) => {
                for id in ids {
                    record(db, id, &b, Proof::Checking(e.to_string()))?;
                }
                Err(e)
            }
        };
        self.see.changed();
        result
    }
}
