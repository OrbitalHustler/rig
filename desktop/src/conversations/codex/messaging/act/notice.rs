//! Timer and report wakes require idle. Follow-ups use the current turn or
//! the observed interruption. Both claim their exact inputs before dispatch.
use super::*;
use crate::conversations::{
    CoreStore,
    codex::turn_millis,
    together::{delivery, goals},
};
use adapter::Session;

fn goal(s: &mut Session) -> Result<Value> {
    s.call("thread/goal/get", json!({}))?
        .get("goal")
        .cloned()
        .context("Missing goal")
}

fn set(s: &mut Session, status: &str) -> Result<Value> {
    let mut reply = s.call(
        "thread/goal/set",
        json!({"origin":"automatic","status":status}),
    )?;
    ensure!(reply["goal"]["status"] == status, "Goal change unconfirmed");
    Ok(reply["goal"].take())
}

/// No native turn ID is inherited by tools. Check Codex's v7 start in
/// milliseconds since startedAt alone cannot distinguish back-to-back turns.
pub(crate) struct Actor {
    pub turn: TurnId,
    session: Session,
    goal: Value,
}
impl Actor {
    pub fn open(db: &Connection, rig: &str, created: u64, wait: bool) -> Result<Self> {
        let mut session = lane::session(&lane::binding(db, rig)?)?;
        ensure!(
            session.metadata()?["status"]["type"] == "active",
            "Expected an active Codex thread"
        );
        let goal = if wait {
            goal(&mut session)?
        } else {
            Value::Null
        };
        // Thread activity can belong to a successor. Read the actual turn last.
        let (turn, running) = session.latest(false)?;
        let turn = TurnId::parse_str(&turn.context("Missing current turn")?)?;
        ensure!(
            running && created > turn_millis(turn),
            "Request predates this turn or the caller is no longer running"
        );
        Ok(Self {
            turn,
            session,
            goal,
        })
    }

    pub fn active(&self) -> bool {
        self.goal["status"] == "active"
    }

    pub fn pause(mut self, db: &Connection, caller: u64) -> Result<Value> {
        ensure!(
            self.session.latest(false)? == (Some(self.turn.to_string()), true),
            "Turn changed"
        );
        ensure!(
            goal(&mut self.session)? == self.goal && self.active(),
            "Goal changed"
        );
        ensure!(
            goals::pending(db, caller)? && !delivery::paused(db)?,
            "Pause withdrawn"
        );
        set(&mut self.session, "paused")
    }
}

// An explicit click goes through the same lane. Codex has no
// conditional setter, so re-read the exact goal immediately before use.
pub(super) fn continue_goal(
    db: &Connection,
    rig: &str,
    current: &Current,
    shown: &str,
) -> Result<bool> {
    let stored: Option<String> = db
        .query_row(
            "SELECT p.goal FROM team_pause p JOIN conversations c ON c.number=p.caller
         WHERE c.rig=? AND p.goal IS NOT NULL",
            [rig],
            |row| row.get(0),
        )
        .optional()?;
    ensure!(
        stored.as_deref() == Some(shown),
        "The paused goal has changed."
    );
    let mut s = lane::session(&current.binding)?;
    ensure!(
        s.latest(false)?.0 == current.view.turn
            && goal(&mut s)? == serde_json::from_str::<Value>(shown)?,
        "The conversation or goal changed. Check it in Codex."
    );
    Ok(s.call(
        "thread/goal/set",
        json!({"origin":"user","status":"active"}),
    )
    .is_ok_and(|v| v["goal"]["status"] == "active"))
}

pub(crate) fn lift(
    store: &CoreStore,
    db: &mut Connection,
    rig: &str,
    proof: goals::Proof,
) -> Result<()> {
    let mut s = lane::session(&lane::binding(db, rig)?)?;
    let last = s.latest(true)?;
    let same = last.0.as_ref() == Some(&proof.turn) && goal(&mut s)? == proof.goal;
    // Give up ownership before crossing the socket. No replay on an
    // unconfirmed reply, even across a crash.
    let allowed = store
        .see
        .deciding(|live| goals::take(db, live, rig, &proof, same))?;
    if allowed && set(&mut s, "active").is_err() {
        store.see.deciding(|live| Ok(live.revoke(rig)))?;
        goals::explain(db, rig, "Goal restart unconfirmed. Check Codex.")?;
        // A rejected setter emits no goal event to reveal Continue goal.
        store.see.changed();
    }
    Ok(())
}

// Item notifications can be scoped to joined clients. Keep listening for
// queued mail even after the last window closes, without holding the lane.
pub(crate) fn watch_tools(store: &CoreStore, rig: &str, turn: &str) -> Result<()> {
    use crate::conversations::codex::listener;
    let lane = store.see.lanes.get(rig);
    let db = store.writer()?;
    let mut s = {
        let _guard = lane.provider.lock().unwrap();
        let current = lane::observed(&db.0, rig)?.current;
        if current.view.turn.as_deref() != Some(turn)
            || !current.running
            || lane.stopping.lock().unwrap().as_ref() == Some(&current.view)
            || delivery::waiting_turn(&db.0, rig)?.as_deref() != Some(turn)
        {
            return Ok(());
        }
        let mut session = lane::session(&current.binding)?;
        session.join_active(false, |msg| {
            if listener::finished_tool(&msg) == Some(turn)
                && msg["params"]["threadId"] == current.binding.thread
            {
                store.see.tool_finished(&db.0, rig, turn)?;
            }
            Ok(())
        })?;
        session
    };
    s.budget.runtime.block_on(async {
        let mut check = tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            tokio::select! {
                _ = check.tick() => {
                    if delivery::waiting_turn(&db.0, rig)?.as_deref() != Some(turn) {
                        return Ok(());
                    }
                }
                msg = listener::receive(&mut s.client) => {
                    let msg = msg?;
                    if msg["params"]["threadId"] != s.binding.thread {
                        continue;
                    }
                    if msg["method"] == "turn/completed" {
                        return Ok(());
                    }
                    if listener::finished_tool(&msg) == Some(turn) {
                        store.see.tool_finished(&db.0, rig, turn)?;
                    }
                }
            }
        }
    })
}

pub(crate) fn follow_up(store: &CoreStore, db: &mut Connection, rig: &str) -> Result<()> {
    let current = lane::observed(db, rig)?.current;
    let Some((turn, last)) = store.see.deciding(|live| {
        let Some((turn, last)) = live.follow_up.get(rig) else {
            return Ok(None);
        };
        if current.view.turn.as_ref() != Some(turn)
            || !(current.running || current.held)
            || delivery::last_through(db, together::number(db, rig)?, *last)?.is_none()
        {
            live.follow_up.remove(rig);
            return Ok(None);
        }
        Ok(Some((turn.clone(), *last)))
    })?
    else {
        return Ok(());
    };
    let lane = store.see.lanes.get(rig);
    if lane.stopping.lock().unwrap().as_ref() == Some(&current.view) {
        return Ok(());
    }
    // A resume can itself trigger dashboard changes. Retry failed checks
    // on the repair interval, without delaying interrupts or newer mail.
    let running = current.running;
    if running
        && lane
            .failed_check
            .lock()
            .unwrap()
            .as_ref()
            .is_some_and(|(id, through, at)| {
                id == &turn
                    && *through == last
                    && at.elapsed() < crate::conversations::codex::listener::REPAIR
            })
    {
        return Ok(());
    }
    let result = deliver_follow_up(store, db, rig, current, &turn, last);
    *lane.failed_check.lock().unwrap() =
        (running && result.is_err()).then(|| (turn, last, std::time::Instant::now()));
    result
}

fn deliver_follow_up(
    store: &CoreStore,
    db: &mut Connection,
    rig: &str,
    current: Current,
    turn: &str,
    last: i64,
) -> Result<()> {
    let mut s = lane::session(&current.binding)?;
    s.workspace(db, rig)?;
    let send = Send {
        rig: rig.to_owned(),
        client: crate::uuid()?,
        reply_to: None,
        source: Source::Wake {
            request: None,
            news: None,
        },
        mode: Mode::Now,
        text: String::new(),
    };
    let mut checked = current;
    if checked.running {
        // Parallel calls form a single step. Wait for the final result.
        let mut busy = false;
        s.client.pages(
            &s.budget, "thread/items/list",
            json!({"threadId":s.binding.thread,"turnId":turn,"sortDirection":"desc","deferOutput":crate::conversations::codex::deferred_output(),"deferImages":true}),
            |page| {
                for entry in page["data"].as_array().context("Missing items")? {
                    let item = &entry["item"];
                    if item["type"] == "userMessage" { return Ok(false); }
                    if item["status"] == "inProgress" && item["type"] != "agentMessage" {
                        busy = true;
                        return Ok(false);
                    }
                }
                Ok(true)
            },
        )?;
        if busy {
            return Ok(());
        }
    }
    s.prepare(&send, &mut checked)?;
    let permit = store.see.deciding(|live| {
        ensure!(
            live.watch(rig) == rig_rules::Watch::Current
                && live.follow_up.get(rig) == Some(&(turn.to_owned(), last)),
            "Follow-up changed"
        );
        claim(
            live,
            db,
            send,
            now_ms()?,
            |_, _, _| Ok(()),
            |tx| {
                let fresh = lane::observed(tx, rig)?.current;
                ensure!(
                    fresh.binding == checked.binding && fresh.view == checked.view,
                    "Turn changed"
                );
                Ok(fresh)
            },
        )
    })?;
    lane::submit_claim(&store.see, db, &mut s, permit)?;
    store.see.changed();
    Ok(())
}

pub(crate) fn send(
    store: &CoreStore,
    db: &mut Connection,
    rig: &str,
    wake: delivery::Wake,
) -> Result<()> {
    let current = lane::observed(db, rig)?.current;
    ensure!(
        !current.running && !current.held && current.view.turn == wake.turn,
        "Turn changed"
    );
    let mut s = lane::session(&current.binding)?;
    s.workspace(db, rig)?;
    let check = |s: &mut Session| -> Result<Value> {
        ensure!(
            s.latest(true)? == (wake.turn.clone(), false),
            "Turn changed"
        );
        ensure!(goal(s)?["status"] != "active", "Active goal");
        let meta = s.metadata()?;
        ensure!(
            meta["canAcceptDirectInput"].is_null() || meta["canAcceptDirectInput"] == true,
            "Input unavailable"
        );
        Ok(meta["status"]["type"].clone())
    };
    let mut status = check(&mut s)?;
    let beginning = crate::conversations::beginning::waiting(db, rig)?;
    if status == "notLoaded" || beginning.is_some() {
        s.resume_for_delivery(db, rig, beginning)?;
        status = check(&mut s)?;
    }
    ensure!(status == "idle", "Pilot is busy");
    let send = Send {
        rig: rig.to_owned(),
        client: crate::uuid()?,
        reply_to: None,
        source: Source::Wake {
            request: wake.request.clone(),
            news: None,
        },
        mode: Mode::Later,
        text: String::new(), // Gather all results in the Act transaction.
    };
    let claim = store.see.deciding(|live| {
        let client = send.client.clone();
        let claimed = claim(
            live,
            db,
            send,
            now_ms()?,
            |tx, _, _| {
                ensure!(
                    delivery::ready(tx, rig)?.as_ref() == Some(&wake)
                        && crate::conversations::beginning::waiting(tx, rig)? == beginning,
                    "Wait changed"
                );
                Ok(())
            },
            |tx| {
                let observed = lane::observed(tx, rig)?.current;
                ensure!(
                    observed.binding == s.binding && observed.view == current.view,
                    "Turn changed"
                );
                Ok(observed)
            },
        )?;
        if wake.request.is_some()
            && let Some(permission) = live.permit.get_mut(rig)
        {
            permission.claimed(client);
        }
        Ok(claimed)
    })?;
    lane::submit_claim(&store.see, db, &mut s, claim)?;
    // The receipt may precede or follow either observation.
    store.see.changed();
    Ok(())
}
