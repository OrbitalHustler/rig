//! The timer and provider observations compete for one durable notice.
//! A claim lives in Act's transaction. Only an actual read retires it.
use super::*;
use crate::conversations::codex::act::notice;
use rig_rules::Turn;
use std::sync::{Arc, atomic::Ordering};

pub(crate) struct Wake {
    pub turn: String,
    pub request: String,
}

// Same transaction as the Act claim. Later arrivals cannot be marked read
// by a receipt for this batch.
pub(crate) fn freeze(tx: &Transaction<'_>, request: &str) -> Result<String> {
    let caller = tx.query_one(
        "SELECT caller FROM team_wait WHERE request=?",
        [request],
        |r| r.get(0),
    )?;
    let notice = ready(tx, caller, now())?.context("No wake ready")?;
    let mut lines = vec![format!("Rig wake · {request}")];
    if let Some(reason) = &notice.reason {
        lines.push(reason.clone());
    }
    if goals::paused_goal(tx, caller)?.is_some() {
        lines.push("Your goal is still paused.".into());
    }
    let mut name = tx.prepare_cached(
        "SELECT name FROM conversations LEFT JOIN conversation_names USING(rig) WHERE number=?",
    )?;
    for result in &notice.results {
        let label: Option<String> = name.query_one([result.subject], |r| r.get(0))?;
        let words = result.words.as_deref().unwrap_or("(no closing words)");
        lines.push(format!(
            "rig:conversation/{} · {} · {} · turn {}\n{}",
            result.subject,
            label.as_deref().unwrap_or("Codex"),
            result.reason,
            result.turn,
            words
        ));
    }
    lines.push(format!(
        "Continue your work. Use rig conversation read NUMBER for details. {IMPORT_HINT}"
    ));
    tx.execute(
        "UPDATE team_wait SET notice=? WHERE caller=?",
        params![serde_json::to_string(&notice)?, caller],
    )?;
    Ok(lines.join("\n"))
}

pub(crate) fn paused(db: &Connection) -> Result<bool> {
    Ok(db.query_one("SELECT paused FROM team_control", [], |r| r.get(0))?)
}

pub(crate) fn eligible(db: &Connection, live: &Live, rig: &str, request: &str) -> Result<bool> {
    if live.watch(rig) != Watch::Current || paused(db)? {
        return Ok(false);
    }
    // A worker's stop is already durable. Only the recipient must still
    // be available and in the declaring turn at the instant of the claim.
    let Some(turn) = db
        .query_row(
            "SELECT q.turn FROM team_wait w JOIN team_request q ON w.request=q.id
         JOIN conversations a ON a.number=w.caller
         WHERE a.rig=? AND w.request=? AND w.notice IS NOT NULL AND w.client IS NULL
         AND NOT w.withdrawn AND q.answer IS NOT NULL",
            [rig, request],
            |r| r.get::<_, String>(0),
        )
        .optional()?
    else {
        return Ok(false);
    };
    let (_, rows) = subject(db, number(db, rig)?)?;
    Ok(
        matches!(rows.latest().turn,Some(Turn{id,phase:Phase::Completed(_)}) if id.to_string()==turn),
    )
}

pub(crate) fn claimed(tx: &Transaction<'_>, request: &str, client: &str) -> Result<()> {
    let taken = tx.execute(
        "UPDATE team_wait SET client=? WHERE request=? AND client IS NULL AND notice IS NOT NULL AND NOT withdrawn",
        [client, request],
    )?;
    ensure!(taken == 1, "Wake already taken");
    Ok(())
}

pub(crate) fn entered(tx: &Transaction<'_>, client: &str) -> Result<()> {
    if let Some((caller, words)) = tx
        .query_row(
            "SELECT caller,notice FROM team_wait WHERE client=? AND NOT withdrawn",
            [client],
            |r| Ok((r.get::<_, Id>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?
    {
        consume(tx, caller, &serde_json::from_str(&words)?)?;
    }
    Ok(())
}

pub(crate) fn settle(tx: &Transaction<'_>, caller: Id, rows: &Rows) -> Result<bool> {
    let pending: Option<String> = tx
        .query_row(
            "SELECT q.turn FROM team_wait w JOIN team_request q ON w.request=q.id
             WHERE w.caller=? AND w.client IS NULL AND NOT w.withdrawn",
            [caller],
            |r| r.get(0),
        )
        .optional()?;
    let Some(turn) = pending else {
        return Ok(false);
    };
    if matches!(rows.latest().turn,Some(Turn{id,phase:Phase::Running(_)|Phase::Completed(_)}) if id.to_string()==turn)
    {
        return Ok(false);
    }
    withdraw(tx, caller)?;
    Ok(true)
}

// Cancel an obsolete send without losing the news. The next explicit read
// or wait consumes this frozen notice, even if the pilot changed turns.
fn withdraw(tx: &Transaction<'_>, caller: Id) -> Result<()> {
    if let Some(notice) = ready(tx, caller, now())? {
        tx.execute(
            "UPDATE team_wait SET notice=?,withdrawn=1 WHERE caller=?",
            params![serde_json::to_string(&notice)?, caller],
        )?;
    } else {
        tx.execute("DELETE FROM team_wait WHERE caller=?", [caller])?;
    }
    Ok(())
}

pub(crate) fn removed(tx: &Transaction<'_>, client: &str) -> Result<()> {
    if let Some(caller) = tx
        .query_row(
            "SELECT caller FROM team_wait WHERE client=?",
            [client],
            |r| r.get(0),
        )
        .optional()?
    {
        withdraw(tx, caller)?;
    }
    Ok(())
}

// The listener owns this clock even if the desktop has never opened.
// Save a specific timed result before deciding that nobody can progress.
pub(super) fn clocks(tx: &Transaction<'_>, live: &Live, at: Time) -> Result<Option<Time>> {
    let mut next: Option<Time> = tx.query_one(
        "SELECT min(deadline) FROM team_wait WHERE notice IS NULL",
        [],
        |r| r.get(0),
    )?;
    let mut targets = tx.prepare_cached("SELECT DISTINCT subject FROM team_target JOIN team_wait USING(caller) WHERE notice IS NULL")?;
    for target in targets.query_map([], |r| r.get(0))? {
        let id = target?;
        let (rig, rows) = subject(tx, id)?;
        if live.watch(&rig) != Watch::Current || live.permit.contains_key(&rig) {
            continue;
        }
        if let Some(when) = rows.next_change(at) {
            next = Some(next.map_or(when, |t| t.min(when)));
        }
        if matches!(rows.latest().goal,Some(g) if matches!(g.status,rig_rules::Goal::Active | rig_rules::Goal::Paused))
        {
            remember(tx, id, &rows, at)?;
        }
    }
    Ok(next)
}

fn check_exits(db: &Connection, live: &Live, at: Time) -> Result<()> {
    let mut wait = db
        .prepare_cached("SELECT caller FROM team_wait WHERE notice IS NULL AND deadline IS NULL")?;
    let callers = wait
        .query_map([], |r| r.get::<_, Id>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for id in callers {
        let mut edges = db.prepare_cached("SELECT subject FROM team_target WHERE caller=?")?;
        let mut targets = edges.query([id])?;
        let mut open = false;
        while let Some(row) = targets.next()? {
            let n = row.get(0)?;
            let (rig, rows) = subject(db, n)?;
            if live.watch(&rig) != Watch::Current
                || live.permit.contains_key(&rig)
                || rows.held()
                || matches!(rows.view(at).state, State::Working(_) | State::NeedsYou(_))
                || sleeping(db, n, &rows)?
            {
                open = true;
                break;
            }
        }
        if !open {
            db.execute(
                "UPDATE team_wait SET notice=json_object('reason', ?), ready=?
                 WHERE caller=? AND notice IS NULL",
                params![
                    "No worker can make further progress. Check the results.",
                    at,
                    id
                ],
            )?;
        }
    }
    Ok(())
}

// Called on a change, first connection or the next due clock. The listener
// never waits for provider I/O. Work is rechecked after taking the lane.
pub(crate) fn due(store: &Arc<CoreStore>, db: &mut Connection, at: Time) -> Result<Option<Time>> {
    let mut next: Option<Time> = None;
    let work = store.see.observing(|live| -> Result<Vec<_>> {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE team_wait SET notice=json_object('reason','Deadline'), ready=?1
            WHERE notice IS NULL AND deadline<=?1",
            [at],
        )?;
        next = clocks(&tx, live, at)?;
        check_exits(&tx, live, at)?;
        let mut work = Vec::new();
        if !paused(&tx)? {
            let mut q = tx.prepare_cached(
                "SELECT c.rig,w.request FROM team_wait w JOIN conversations c ON c.number=w.caller
                   WHERE w.notice IS NOT NULL AND w.client IS NULL AND NOT w.withdrawn",
            )?;
            for row in q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? {
                let (rig, request) = row?;
                if eligible(&tx, live, &rig, &request)? {
                    work.push(rig);
                }
            }
            for rig in live.permit.keys() {
                if goals::proof(&tx, live, rig)?.is_some() {
                    work.push(rig.clone());
                }
            }
        }
        tx.commit()?;
        if changed > 0 {
            store.see.changed();
        }
        Ok(work)
    })?;
    if !work.is_empty() {
        // Unclaimed work can survive a failed preflight without a change of
        // provider status. Check again at the listener's usual repair cadence.
        let repair = at + codex::listener::REPAIR.as_secs();
        next = Some(next.map_or(repair, |t| t.min(repair)));
    }
    for rig in work {
        let lane = store.see.lanes.get(&rig);
        if lane.wake_pending.swap(true, Ordering::Relaxed) {
            continue;
        }
        let s = store.clone();
        let queued = lane.clone();
        std::thread::Builder::new()
            .name("wake".into())
            .spawn(move || {
                let _permit = queued.provider.lock().unwrap();
                // At most one waiter behind this operation. Everything that
                // signalled before taking the lock is covered by this read.
                queued.wake_pending.store(false, Ordering::Relaxed);
                if let Err(e) = run(&s, &rig) {
                    eprintln!("Wake pending: {e}");
                }
            })
            .inspect_err(|_| lane.wake_pending.store(false, Ordering::Relaxed))?;
    }
    Ok(next)
}

fn run(store: &CoreStore, rig: &str) -> Result<()> {
    let db = &mut store.writer()?.0;
    if paused(db)? {
        return Ok(());
    }
    if let Some(proof) = store.see.observing(|live| goals::proof(db, live, rig))? {
        return notice::lift(store, db, rig, proof);
    }
    let pending = db
        .query_row(
            "SELECT w.request,q.turn FROM team_wait w JOIN team_request q ON w.request=q.id
         JOIN conversations c ON c.number=w.caller
         WHERE c.rig=? AND w.client IS NULL AND w.notice IS NOT NULL AND NOT w.withdrawn",
            [rig],
            |r| {
                Ok(Wake {
                    request: r.get(0)?,
                    turn: r.get(1)?,
                })
            },
        )
        .optional()?;
    let Some(wake) = pending else { return Ok(()) };
    if store
        .see
        .observing(|live| eligible(db, live, rig, &wake.request))?
    {
        notice::send(store, db, rig, wake)?;
    }
    Ok(())
}
