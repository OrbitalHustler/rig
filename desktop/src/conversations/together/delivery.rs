//! The timer and provider observations compete for one durable notice.
//! A claim lives in Act's transaction. Only an actual read retires it.
use super::*;
use crate::conversations::codex::act::notice;
use rig_rules::Turn;
use std::sync::{Arc, atomic::Ordering};

#[derive(PartialEq)]
pub(crate) struct Wake {
    pub turn: Option<String>,
    pub request: Option<String>,
}

// A wait is consumed on entry. Remember which immutable results actually
// went into this turn, independently of later changes to the team.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
pub(crate) struct News {
    stops: Vec<u64>,
    reason: Option<String>,
    paused: bool,
}

#[derive(Serialize, ts_rs::TS)]
pub(crate) struct Report {
    id: String,
    sender: String,
    why: String,
    text: Option<String>,
}

#[derive(Serialize, ts_rs::TS)]
pub(crate) struct Cards {
    messages: Vec<mail::Message>,
    reports: Vec<Report>,
    reason: Option<String>,
    paused: bool,
}

pub(crate) fn cards(
    db: &Connection,
    client: &str,
    wake: bool,
    news: Option<&News>,
) -> Result<Option<Cards>> {
    let messages = mail::claimed(db, client)?;
    if !wake && messages.len() < 2 {
        return Ok(None);
    }
    let mut reports = Vec::new();
    if let Some(news) = news {
        let mut q = db.prepare_cached("SELECT subject,reason,words FROM team_stop WHERE id=?")?;
        for id in &news.stops {
            reports.push(q.query_one([id], |row| {
                Ok(Report {
                    id: id.to_string(),
                    sender: row.get::<_, Id>(0)?.to_string(),
                    why: row.get(1)?,
                    text: row.get(2)?,
                })
            })?);
        }
    }
    Ok(Some(Cards {
        messages,
        reports,
        reason: news.and_then(|n| n.reason.clone()),
        paused: news.is_some_and(|n| n.paused),
    }))
}

pub(crate) struct Batch {
    pub news: Option<News>,
    pub text: String,
    pub from_user: bool,
    messages: Vec<String>,
}

// Same transaction as the Act claim. Later arrivals cannot be marked read
// by a receipt for this batch.
pub(crate) fn freeze(tx: &Transaction<'_>, rig: &str, request: Option<&str>) -> Result<Batch> {
    let caller = number(tx, rig)?;
    let wait = if let Some(request) = request {
        let notice = wait_results(tx, caller, now())?.context("No wake ready")?;
        tx.execute(
            "UPDATE team_wait SET notice=? WHERE request=?",
            params![serde_json::to_string(&notice)?, request],
        )?;
        Some(notice)
    } else {
        None
    };
    let mut mail = mail::unread(tx, caller, true)?;
    // The first assignment is a turn of its own, even if more arrived during launch.
    if mail
        .first()
        .is_some_and(|m| m.request_id == rig && m.sender.is_none())
    {
        let first = mail.remove(0);
        return Ok(Batch {
            news: None,
            text: first.text,
            from_user: true,
            messages: vec![first.request_id],
        });
    }
    let notice = if paused(tx)? {
        None
    } else {
        reports(tx, caller, wait, true)?
    };
    ensure!(notice.is_some() || !mail.is_empty(), "No wake ready");
    compose(tx, caller, mail, notice, request)
}

pub(crate) fn promote(tx: &Transaction<'_>, rig: &str, id: &str, text: &str) -> Result<Batch> {
    let caller = number(tx, rig)?;
    let message = mail::waiting(tx, caller, id, text)?;
    compose(tx, caller, vec![message], None, None)
}

fn compose(
    tx: &Transaction<'_>,
    caller: Id,
    mail: Vec<mail::Message>,
    notice: Option<Notice>,
    request: Option<&str>,
) -> Result<Batch> {
    let mut batch = Batch {
        news: None,
        text: String::new(),
        from_user: notice.is_none() && mail.iter().all(|m| m.sender.is_none()),
        messages: mail.iter().map(|m| m.request_id.clone()).collect(),
    };
    if batch.from_user && mail.len() == 1 {
        batch.text = mail.into_iter().next().unwrap().text;
        return Ok(batch);
    }
    let mut lines = Vec::new();
    let mut name = tx.prepare_cached(
        "SELECT coalesce(name,CASE provider WHEN 'claude' THEN 'Claude #' ELSE 'Codex #' END||number) FROM conversations LEFT JOIN conversation_names USING(rig) WHERE number=?",
    )?;
    for m in &mail {
        let from = match &m.sender {
            None => "Mathieu".to_owned(),
            Some(id) if id == "terminal" => "Terminal".to_owned(),
            Some(id) => format!(
                "rig:conversation/{id} · {}",
                name.query_one([id], |r| r.get::<_, String>(0))?
            ),
        };
        let why = m
            .why
            .as_ref()
            .map(|s| format!(" · {s}"))
            .unwrap_or_default();
        lines.push(format!("From {from} · {}{why}\n{}", m.at, m.text));
    }
    if notice.is_some() {
        lines.push(request.map_or_else(
            || "Rig · Team report".to_owned(),
            |id| format!("Rig wake · {id}"),
        ));
    }
    let notice = notice.unwrap_or_default();
    if let Some(reason) = &notice.reason {
        lines.push(reason.clone());
    }
    let paused = !batch.from_user && goals::paused_goal(tx, caller)?.is_some();
    if paused {
        lines.push("Your goal is still paused.".into());
    }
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
    if !batch.from_user {
        batch.news = Some(News {
            stops: notice.results.iter().map(|r| r.id).collect(),
            reason: notice.reason,
            paused,
        });
        let count = mail.len() + notice.results.len();
        let path = crate::conversations::command::rig()?;
        let rig = shlex::try_quote(path.to_str().context("Invalid Rig path")?)?;
        lines.push(format!(
            "Rig · {count} {}. Use {rig} whoami in the original folder even if earlier instructions name an older release. Use {rig} conversation read NUMBER for details. {IMPORT_HINT}", if count == 1 { "item" } else { "items" }
        ));
    }
    batch.text = lines.join("\n");
    Ok(batch)
}

pub(crate) fn waiting_turn(db: &Connection, rig: &str) -> Result<Option<String>> {
    let who = number(db, rig)?;
    if let Some(Turn {
        id,
        phase: Phase::Running(_),
    }) = subject(db, who)?.1.latest().turn
        && last_waiting(db, who)?.is_some()
    {
        return Ok(Some(id.to_string()));
    }
    Ok(None)
}

pub(crate) fn last_waiting(db: &Connection, caller: Id) -> Result<Option<i64>> {
    last_through(db, caller, i64::MAX)
}

pub(crate) fn last_through(db: &Connection, caller: Id, through: i64) -> Result<Option<i64>> {
    Ok(db.query_one(
        "SELECT max(id) FROM mail_waiting WHERE recipient=? AND id<=? AND (personal OR NOT ?)",
        params![caller, through, paused(db)?],
        |row| row.get(0),
    )?)
}

pub(crate) fn follow_up(tx: &Transaction<'_>, rig: &str, last: i64) -> Result<Batch> {
    let caller = number(tx, rig)?;
    let messages = mail::through(tx, caller, true, last)?;
    ensure!(!messages.is_empty(), "Queue changed");
    compose(tx, caller, messages, None, None)
}

// Complete the displayed wait through normal notice delivery. A concurrent
// result, replacement, or deadline always keeps its original reason.
pub(crate) fn wake_now(db: &mut Connection, rig: &str, request: &str) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let caller = number(&tx, rig)?;
    let (_, rows) = subject(&tx, caller)?;
    ensure!(!paused(&tx)?, "Automatic wakes are paused.");
    ensure!(
        sleeping(&tx, caller, &rows)?,
        "This conversation is no longer waiting."
    );
    let at = now();
    tx.execute(
        "UPDATE team_wait SET notice=json_object('reason',CASE WHEN deadline<=?1 THEN 'Deadline' ELSE 'Manual wake' END),ready=?1
         WHERE caller=?2 AND request=?3 AND notice IS NULL AND client IS NULL AND NOT withdrawn",
        params![at,caller,request],
    )?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn paused(db: &Connection) -> Result<bool> {
    Ok(db.query_one("SELECT paused FROM team_control", [], |r| r.get(0))?)
}

pub(crate) fn eligible(db: &Connection, live: &Live, rig: &str) -> Result<Option<Wake>> {
    if live.watch(rig) != Watch::Current {
        return Ok(None);
    }
    ready(db, rig)
}

// Once joined, the provider has just confirmed the turn, idle status and
// goal. Our own resume can trigger a new See check. Recheck saved work only.
pub(crate) fn ready(db: &Connection, rig: &str) -> Result<Option<Wake>> {
    let caller = number(db, rig)?;
    let (_, mut rows) = subject(db, caller)?;
    rows.watch = Watch::Current;
    let paused = paused(db)?;
    let personal = paused && mail::human_waiting(db, caller)?;
    if rows.delivery_block(paused && !personal).is_some() {
        return Ok(None);
    }
    let turn = rows.latest().turn.map(|t| t.id.to_string());
    if personal {
        return Ok(Some(Wake {
            turn,
            request: None,
        }));
    }
    let request = db
        .query_row(
            "SELECT w.request FROM team_wait w JOIN team_request q ON w.request=q.id
        WHERE w.caller=? AND q.turn=? AND w.notice IS NOT NULL AND w.client IS NULL
          AND NOT w.withdrawn AND q.answer IS NOT NULL",
            params![caller, turn],
            |r| r.get::<_, String>(0),
        )
        .optional()?;
    if request.is_none()
        && !db
            .prepare_cached(
                "SELECT 1 FROM team_stop WHERE pilot=?1 AND NOT seen AND client IS NULL
                 UNION ALL SELECT 1 FROM mail_waiting WHERE recipient=?1",
            )?
            .exists([caller])?
    {
        return Ok(None);
    }
    Ok(Some(Wake { turn, request }))
}

pub(crate) fn claimed(
    batch: &Batch,
    tx: &Transaction<'_>,
    rig: &str,
    request: Option<&str>,
    client: &str,
) -> Result<()> {
    if let Some(request) = request {
        let taken = tx.execute(
            "UPDATE team_wait SET client=? WHERE request=? AND client IS NULL AND notice IS NOT NULL AND NOT withdrawn",
            [client, request],
        )?;
        ensure!(taken == 1, "Wake already taken");
    }
    let mut mark = tx.prepare_cached("UPDATE team_mail SET client=? WHERE request=?")?;
    for id in &batch.messages {
        mark.execute([client, id])?;
    }
    // A manual send can select one message without taking any team reports.
    if let Some(news) = &batch.news {
        let pilot = number(tx, rig)?;
        let mut mark = tx.prepare_cached(
            "UPDATE team_stop SET client=? WHERE pilot=? AND id=? AND NOT seen AND client IS NULL",
        )?;
        for id in &news.stops {
            mark.execute(params![client, pilot, id])?;
        }
    }
    Ok(())
}

pub(crate) fn entered(tx: &Transaction<'_>, client: &str) -> Result<()> {
    tx.execute(
        "UPDATE team_mail SET seen=1 WHERE client=? AND NOT seen",
        [client],
    )?;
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
    let mut q = tx.prepare_cached(
        "UPDATE team_stop SET seen=1 WHERE client=? AND NOT seen RETURNING pilot,subject,id",
    )?;
    let mut reports = q.query([client])?;
    while let Some(r) = reports.next()? {
        advance(tx, r.get(0)?, r.get(1)?, r.get(2)?)?;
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
    if let Some(notice) = wait_results(tx, caller, now())?
        && (notice.reason.is_some() || !notice.results.is_empty())
    {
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
    let mut targets = tx.prepare_cached(
        "SELECT subject FROM team_target JOIN team_wait USING(caller) WHERE notice IS NULL
       UNION SELECT number FROM conversations WHERE pilot IS NOT NULL AND session IS NOT NULL",
    )?;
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
                || rows.held()
                || can_progress(db, live, at, n, &rig, &rows)?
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
    let (work, watches) = store.see.observing(|live| -> Result<_> {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE team_wait SET notice=json_object('reason','Deadline'), ready=?1
            WHERE notice IS NULL AND deadline<=?1",
            [at],
        )?;
        next = clocks(&tx, live, at)?;
        check_exits(&tx, live, at)?;
        let mut work = Vec::new();
        let mut watches = Vec::new();
        {
            let mut q = tx.prepare_cached(
                "SELECT rig FROM conversations WHERE provider='codex' AND session IS NOT NULL AND number IN (
                   SELECT caller FROM team_wait WHERE notice IS NOT NULL AND client IS NULL AND NOT withdrawn
                   UNION SELECT pilot FROM team_stop WHERE pilot IS NOT NULL AND NOT seen AND client IS NULL
                   UNION SELECT recipient FROM mail_waiting)",
            )?;
            for row in q.query_map([], |r| r.get::<_, String>(0))? {
                let rig=row?;
                if live.watch(&rig) != Watch::Current { continue; }
                if live.follow_up.contains_key(&rig) || eligible(&tx,live,&rig)?.is_some() {
                    work.push(rig);
                } else if let Some(turn) = waiting_turn(&tx,&rig)? {
                    watches.push((rig,turn));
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
        Ok((work, watches))
    })?;
    if !work.is_empty() || !watches.is_empty() {
        // Unclaimed work can survive a failed preflight without a change of
        // provider status. Check again at the listener's usual repair cadence.
        let repair = at + codex::listener::REPAIR.as_secs();
        next = Some(next.map_or(repair, |t| t.min(repair)));
    }
    for (rig, turn) in watches {
        let lane = store.see.lanes.get(&rig);
        if lane.watching_tools.swap(true, Ordering::Relaxed) {
            continue;
        }
        let s = store.clone();
        let watching = lane.clone();
        std::thread::Builder::new()
            .name("queued-mail".into())
            .spawn(move || {
                if let Err(e) = notice::watch_tools(&s, &rig, &turn) {
                    eprintln!("Cannot watch queued mail: {e}");
                }
                watching.watching_tools.store(false, Ordering::Relaxed);
            })
            .inspect_err(|_| lane.watching_tools.store(false, Ordering::Relaxed))?;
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
    if store
        .see
        .observing(|live| Ok(live.follow_up.contains_key(rig)))?
    {
        notice::follow_up(store, db, rig)?;
    }
    if let Some(proof) = store.see.observing(|live| goals::proof(db, live, rig))? {
        return notice::lift(store, db, rig, proof);
    }
    if let Some(wake) = store.see.observing(|live| eligible(db, live, rig))?
        && let Err(error) = notice::send(store, db, rig, wake)
    {
        if crate::conversations::beginning::waiting(db, rig)?.is_some()
            && store
                .see
                .deciding(|live| Ok(live.start_failures.insert(rig.to_owned())))?
        {
            store.see.changed();
        }
        return Err(error);
    }
    Ok(())
}
