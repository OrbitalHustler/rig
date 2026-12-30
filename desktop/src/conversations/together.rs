//! The first event wins in the transaction that observes it. Act owns proof
//! of delivery. Merely scheduling a wake never advances a watcher's look.
use super::{
    CoreStore, Refusal,
    codex::{self, listener::now},
    see::{
        Live,
        record::{Record, SOURCE},
    },
};
use anyhow::{Context, Result, ensure};
use rig_rules::{Phase, Watch, team::wait_cycle};
use serde_json::Value;
use std::collections::BTreeMap;
pub(crate) mod delivery;
pub(crate) mod door;
pub(crate) mod folder;
pub(super) mod goals;
pub(crate) mod mail;
pub(crate) mod team;
#[cfg(test)]
mod tests;
use rig_rules::{Rows, Stop, Time, TurnId, team::Id};
use rusqlite::{Connection, OptionalExtension, Transaction, params};
use serde::{Deserialize, Serialize};
use serde_json::json;

// Only admission may yield this. No command has committed or sent anything.
#[derive(Debug)]
struct Checking(Id);

impl std::fmt::Display for Checking {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            f,
            "Still checking #{}. Try again once Rig can see it.",
            self.0
        )
    }
}

pub(crate) const IMPORT_HINT: &str = "Imported pilots must add --profile DIR.";

#[derive(Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ResultAt {
    id: u64,
    subject: Id,
    turn: String,
    reason: String,
    at: Time,
    #[serde(skip_serializing_if = "Option::is_none")]
    words: Option<String>,
}

impl ResultAt {
    fn read(r: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: r.get(0)?,
            subject: r.get(1)?,
            turn: r.get(2)?,
            reason: r.get(3)?,
            at: r.get(4)?,
            words: r.get(5)?,
        })
    }

    fn latest(db: &Connection, subject: Id) -> Result<Option<Self>> {
        Ok(db
            .query_row(
                "SELECT id,subject,turn,reason,at,words FROM team_stop
            WHERE subject=? ORDER BY id DESC LIMIT 1",
                [subject],
                Self::read,
            )
            .optional()?)
    }
}

pub(super) fn remember(tx: &Transaction<'_>, subject: Id, rows: &Rows, at: Time) -> Result<bool> {
    let Some(result) = rows.result(at) else {
        return Ok(false);
    };
    let reason = match result.reason {
        Stop::Finished => "Finished",
        Stop::Failed => "Failed",
        Stop::GoalStalled => "Goal stalled",
        _ => return Ok(false),
    };
    record(tx, subject, result.turn_id, reason, at)
}

pub(super) fn record(
    tx: &Transaction<'_>,
    subject: Id,
    turn: TurnId,
    reason: &str,
    at: Time,
) -> Result<bool> {
    if reason == "Finished"
        && (pending_turn(tx, subject, turn)? || ended_asleep(tx, subject, turn)?)
    {
        return Ok(false);
    }
    let turn = turn.to_string();
    let inserted = tx.execute(
        "INSERT INTO team_stop(subject,turn,reason,at,words,pilot)
         SELECT c.number,?2,?3,?4,
            CASE WHEN s.turn=?2 AND json_extract(s.line,'$.kind')='reply' THEN json_extract(s.line,'$.text') END,
            CASE WHEN ?5 AND s.baseline IS NOT ?2 THEN c.pilot END
         FROM conversations c LEFT JOIN see s USING(rig) WHERE c.number=?1
         ON CONFLICT(subject,turn) DO NOTHING",
        params![subject, turn, reason, at, matches!(reason,"Finished"|"Failed"|"Goal stalled"|"Done")],
    )?;
    if inserted == 0 {
        return Ok(false);
    }
    if matches!(reason, "Finished" | "Failed" | "Goal stalled") {
        tx.execute(
            "UPDATE summary SET due=? WHERE claimed IS NULL AND turn=? AND rig IN
            (SELECT c.rig FROM team_stop t JOIN conversations c ON c.number=t.subject
             WHERE t.subject=? AND t.turn=? AND t.pilot IS NULL)",
            params![at, turn, subject, turn],
        )?;
    }
    let result = ResultAt::latest(tx, subject)?.unwrap();
    tx.execute(
        "UPDATE team_wait SET notice=CASE WHEN deadline<=?1 THEN json_object('reason','Deadline')
                                          ELSE ?2 END, ready=?1
         WHERE notice IS NULL AND (caller IN (SELECT caller FROM team_target WHERE subject=?3)
              OR caller=(SELECT pilot FROM team_stop WHERE id=?4))",
        params![
            at,
            json!({"results":[result]}).to_string(),
            subject,
            result.id
        ],
    )?;
    Ok(true)
}

// NULL means an actual first look. A zero cursor records a look at an empty
// history and can therefore pick up a result even after the next turn starts.
fn look(db: &Connection, caller: Id, subject: Id) -> Result<Option<u64>> {
    Ok(db
        .query_row(
            "SELECT through FROM team_look WHERE caller=? AND subject=?",
            [caller, subject],
            |r| r.get(0),
        )
        .optional()?)
}

fn advance(tx: &Transaction<'_>, caller: Id, subject: Id, through: u64) -> Result<()> {
    tx.execute(
        "INSERT INTO team_look VALUES(?,?,?)
        ON CONFLICT(caller,subject) DO UPDATE SET through=max(through,excluded.through)",
        [caller, subject, through],
    )?;
    Ok(())
}

fn news(db: &Connection, caller: Id, subject: Id, rows: &Rows) -> Result<Option<ResultAt>> {
    if let Some(through) = look(db, caller, subject)? {
        return Ok(db
            .query_row(
                "SELECT id,subject,turn,reason,at,words FROM team_stop
            WHERE subject=? AND id>? ORDER BY id DESC LIMIT 1",
                [subject, through],
                ResultAt::read,
            )
            .optional()?);
    }
    let Some(turn) = rows.latest().turn else {
        return Ok(None);
    };
    Ok(db
        .query_row(
            "SELECT id,subject,turn,reason,at,words FROM team_stop WHERE subject=? AND turn=?",
            params![subject, turn.id.to_string()],
            ResultAt::read,
        )
        .optional()?)
}

// Only Core supplies the Rig ID. The timestamp is not part of replay intent.
struct Request {
    id: String,
    rig: String,
    created: u64,
    command: Command,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
enum Command {
    New {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        node: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        choice: Option<super::bridge::Choice>,
        name: String,
        why: String,
    },
    Add {
        target: String,
        why: String,
    },
    Send {
        target: String,
        why: String,
        text: String,
    },
    Wait {
        targets: Vec<String>,
        after: Option<Time>,
    },
    Read {
        target: Option<String>,
    },
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Notice {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    messages: Vec<mail::Message>,
    #[serde(default)]
    results: Vec<ResultAt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

pub(crate) fn number(db: &Connection, who: &str) -> Result<Id> {
    let short = who.strip_prefix("rig:conversation/").unwrap_or(who);
    let binding: Option<(Id, String, bool)> = db.query_row(
        "SELECT number,provider,session IS NOT NULL FROM conversations WHERE rig=?1 OR number=?2",
        params![who,short.parse::<i64>().ok()],
        |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)),
    ).optional()?;
    let (id, provider, bound) =
        binding.context(Refusal("That conversation isn’t in this profile.".into()))?;
    ensure!(
        provider == "codex"
            || (provider == "claude"
                && db
                    .prepare_cached(
                        "SELECT 1 FROM see JOIN conversations USING(rig) WHERE number=?"
                    )?
                    .exists([id])?),
        Refusal("Reconnect this Claude conversation with Rig before sending.".into())
    );
    ensure!(bound, Refusal("Conversation has not started yet".into()));
    Ok(id)
}

fn subject(db: &Connection, id: Id) -> Result<(String, Rows)> {
    let mut stmt = db.prepare_cached(&format!("{SOURCE} AND c.number=?"))?;
    let mut rows = stmt.query([id])?;
    let row = rows.next()?.context("Missing binding")?;
    Ok((row.get("rig")?, Record::read(row)?.rows))
}

fn ready(tx: &Transaction<'_>, caller: Id, now: Time) -> Result<Option<Notice>> {
    let wait = wait_results(tx, caller, now)?;
    let mut notice = reports(tx, caller, wait, false)?;
    let messages = mail::unread(tx, caller, false)?;
    if !messages.is_empty() {
        notice.get_or_insert_default().messages = messages;
    }
    Ok(notice)
}

// Waiting follows the latest result of each target. Reporting preserves
// every stop, even two from the same worker or an earlier unconfirmed one.
fn reports(
    tx: &Transaction<'_>,
    caller: Id,
    wait: Option<Notice>,
    automatic: bool,
) -> Result<Option<Notice>> {
    let mut q = tx.prepare_cached(
        "SELECT id,subject,turn,reason,at,words FROM team_stop
         WHERE pilot=?1 AND NOT seen AND (NOT ?2 OR client IS NULL) ORDER BY id",
    )?;
    let mut notice = wait;
    for item in q.query_map(params![caller, automatic], ResultAt::read)? {
        notice.get_or_insert_default().results.push(item?);
    }
    if let Some(n) = &mut notice {
        n.results.sort_unstable_by_key(|r| r.id);
    }
    Ok(notice)
}

fn wait_results(tx: &Transaction<'_>, caller: Id, now: Time) -> Result<Option<Notice>> {
    let waiting = tx
        .query_row(
            "SELECT notice, deadline, client IS NOT NULL OR withdrawn FROM team_wait WHERE caller=?",
            [caller],
            |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<Time>>(1)?,
                    r.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?;
    let mut notice: Notice = match waiting {
        // A claim freezes the batch. It can still be read directly if the
        // provider never confirmed delivery. That is not a provider receipt.
        Some((Some(s), _, true)) => return Ok(Some(serde_json::from_str(&s)?)),
        Some((Some(s), _, false)) => serde_json::from_str(&s)?,
        Some((_, Some(at), _)) if at <= now => Notice {
            reason: Some("Deadline".into()),
            ..Notice::default()
        },
        _ => return Ok(None),
    };
    // The first event wins the race. Collect every observed ending at the
    // instant of the claim (or the synchronous reply). A pilot's own reports
    // stay in team_stop so a withdrawn wait cannot replay a delivered report.
    let mut stops = tx.prepare_cached(
        "SELECT s.id,s.subject,s.turn,s.reason,s.at,s.words FROM team_target t
           JOIN team_look l USING(caller,subject)
           JOIN team_stop s ON s.subject=t.subject AND s.id>l.through
           WHERE t.caller=? AND s.pilot IS NOT t.caller
             AND s.id=(SELECT max(id) FROM team_stop WHERE subject=t.subject)
           ORDER BY s.id",
    )?;
    notice.results = stops
        .query_map([caller], ResultAt::read)?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Some(notice))
}

fn consume(tx: &Transaction<'_>, caller: Id, notice: &Notice) -> Result<()> {
    mail::mark_read(tx, &notice.messages)?;
    for r in &notice.results {
        advance(tx, caller, r.subject, r.id)?;
        tx.execute(
            "UPDATE team_stop SET seen=1 WHERE id=? AND pilot=?",
            [r.id, caller],
        )?;
    }
    tx.execute("DELETE FROM team_wait WHERE caller=?", [caller])?;
    Ok(())
}

fn cycle(db: &Connection, caller: Id, targets: &[Id]) -> Result<bool> {
    let mut edges = BTreeMap::<Id, Vec<Id>>::new();
    let mut stmt = db.prepare_cached(
        "SELECT caller,subject FROM team_target JOIN team_wait USING(caller)
        WHERE caller!=? AND notice IS NULL",
    )?;
    let mut rows = stmt.query([caller])?;
    while let Some(row) = rows.next()? {
        edges.entry(row.get(0)?).or_default().push(row.get(1)?);
    }
    edges.insert(caller, targets.to_vec());
    Ok(wait_cycle(caller, |id| {
        edges.get(&id).into_iter().flatten().copied()
    }))
}

fn can_progress(
    db: &Connection,
    live: &Live,
    at: Time,
    id: Id,
    rig: &str,
    rows: &Rows,
) -> Result<bool> {
    Ok(rows.view(at).state.can_progress(
        live.permit.contains_key(rig),
        sleeping(db, id, rows)?,
        mail::in_flight(db, id)?,
    ))
}

pub(super) fn sleeping(db: &Connection, number: Id, rows: &Rows) -> Result<bool> {
    match rows.latest().turn {
        Some(turn) if matches!(turn.phase, Phase::Completed(_)) => {
            pending_turn(db, number, turn.id)
        }
        _ => Ok(false),
    }
}

// Once a wake enters there is no pending row. The last accepted answer
// still says whether that turn ended asleep. Refusals have no turn.
pub(super) fn ended_asleep(db: &Connection, caller: Id, turn: TurnId) -> Result<bool> {
    Ok(db.query_one(
        "SELECT coalesce((SELECT json_extract(answer,'$.waiting') FROM team_request
         WHERE caller=? AND turn=? AND json_type(answer,'$.waiting') IS NOT NULL ORDER BY rowid DESC LIMIT 1),0)",
        params![caller, turn.to_string()],
        |r| r.get(0),
    )?)
}

fn pending_turn(db: &Connection, caller: Id, turn: TurnId) -> Result<bool> {
    Ok(db.query_one(
        "SELECT EXISTS(SELECT 1 FROM team_wait w JOIN team_request r ON w.request=r.id
       WHERE w.caller=? AND r.turn=? AND NOT w.withdrawn)",
        params![caller, turn.to_string()],
        |r| r.get(0),
    )?)
}

impl Request {
    fn replay(&self, db: &Connection, caller: Id) -> Result<Option<Value>> {
        let saved: Option<(Id, String, Option<String>)> = db
            .query_row(
                "SELECT caller,command,answer FROM team_request WHERE id=?",
                [&self.id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((who, command, answer)) = saved else {
            return Ok(None);
        };
        ensure!(
            who == caller && command == serde_json::to_string(&self.command)?,
            Refusal("That request ID has already been used for another command".into())
        );
        Ok(Some(match answer {
            Some(s) => serde_json::from_str(&s)?,
            None => json!({"requestId":self.id,"pending":true}),
        }))
    }

    // The unsuccessful command has rolled back. Record the refusal before
    // replying so a replay never re-evaluates it against different work.
    fn refused(&self, db: &mut Connection, caller: Id, mut message: String) -> Result<Value> {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if let Some(saved) = self.replay(&tx, caller)? {
            return Ok(saved);
        }
        if matches!(self.command, Command::Wait { .. })
            && let Some((targets, timer)) = tx
                .query_row(
                    "SELECT group_concat('#'||subject,' or '),deadline IS NOT NULL
                 FROM team_wait w LEFT JOIN team_target USING(caller)
                 WHERE caller=? AND NOT withdrawn GROUP BY caller",
                    [caller],
                    |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, bool>(1)?)),
                )
                .optional()?
        {
            let target = match targets {
                None => "the timer".into(),
                Some(ids) if timer => format!("{ids} or the timer"),
                Some(ids) => ids,
            };
            if !message.ends_with(['.', '!', '?']) {
                message.push('.');
            }
            message.push_str(&format!(" Your earlier wait for {target} still stands."));
        }
        let answer = json!({"error":message});
        tx.execute(
            "INSERT INTO team_request(id,caller,created,command,answer) VALUES(?,?,?,?,?)",
            params![
                self.id,
                caller,
                self.created,
                serde_json::to_string(&self.command)?,
                answer.to_string()
            ],
        )?;
        tx.commit()?;
        Ok(answer)
    }

    fn decide(
        &self,
        db: &mut Connection,
        live: &mut Live,
        turn: TurnId,
        active_goal: bool,
        transcript: Value,
        at: Time,
    ) -> Result<Value> {
        let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let caller = number(&tx, &self.rig)?;
        if let Some(saved) = self.replay(&tx, caller)? {
            return Ok(saved);
        }
        self.begin(&tx, live, caller, turn)?;
        let mut answer = match &self.command {
            Command::New { .. } => {
                unreachable!("a new launch reserves before crossing the provider")
            }
            Command::Add { target, .. } => {
                team::add(&tx, live, caller, number(&tx, target)?, &self.id, at)?
            }
            Command::Send { target, why, text } => {
                mail::post(&tx, caller, self, target, why, text, at)?
            }
            Command::Wait { targets, after } => {
                self.declare(&tx, live, caller, targets, *after, at)?
            }
            Command::Read { target } => {
                self.read(&tx, caller, target.as_deref(), transcript, at)?
            }
        };
        answer["requestId"] = json!(self.id);
        let pause = active_goal
            && matches!(self.command, Command::Wait { .. })
            && answer["waiting"] == true;
        if pause {
            ensure!(
                !delivery::paused(&tx)?,
                Refusal("Automatic wakes are paused. Leave the goal running.".into())
            );
            tx.execute(
                "INSERT INTO team_pause(caller) VALUES(?)
                ON CONFLICT(caller) DO UPDATE SET goal=NULL",
                [caller],
            )?;
        } else {
            self.save(&tx, &answer)?;
        }
        // The caller lane orders this grant with Window Later, which revokes
        // an earlier grant. Human words may share the next wake's client ID.
        let allow_restart = pause && !mail::human_waiting(&tx, caller)?;
        tx.commit()?;
        if allow_restart {
            live.permit
                .insert(self.rig.clone(), goals::Permission::new(turn));
        }
        Ok(answer)
    }

    fn begin(&self, tx: &Transaction<'_>, live: &Live, caller: Id, turn: TurnId) -> Result<()> {
        let (_, rows) = subject(tx, caller)?;
        ensure!(
            live.watch(&self.rig) == Watch::Current
                && rows
                    .latest()
                    .turn
                    .is_some_and(|t| t.id == turn && matches!(t.phase, Phase::Running(_))),
            Checking(caller)
        );
        tx.execute(
            "INSERT INTO team_request(id,caller,turn,created,command) VALUES(?,?,?,?,?)",
            params![
                self.id,
                caller,
                turn.to_string(),
                self.created,
                serde_json::to_string(&self.command)?
            ],
        )?;
        Ok(())
    }

    fn save(&self, tx: &Transaction<'_>, answer: &Value) -> Result<()> {
        tx.execute(
            "UPDATE team_request SET answer=? WHERE id=?",
            params![answer.to_string(), self.id],
        )?;
        Ok(())
    }

    fn declare(
        &self,
        tx: &Transaction<'_>,
        live: &Live,
        caller: Id,
        targets: &[String],
        after: Option<Time>,
        at: Time,
    ) -> Result<Value> {
        let mut ids = Vec::new();
        for name in targets {
            let id = number(tx, name)?;
            ensure!(id != caller, Refusal("You can’t wait for yourself.".into()));
            if !ids.contains(&id) {
                ids.push(id)
            }
        }
        if let Some(notice) = ready(tx, caller, at)? {
            consume(tx, caller, &notice)?;
            return Ok(json!({"waiting":false,"notice":notice}));
        }
        ensure!(
            !cycle(tx, caller, &ids)?,
            Refusal("That wait would create a cycle".into())
        );
        // A successful declaration always replaces the earlier one. Every
        // refusal rolls this transaction back, including the deletion.
        tx.execute("DELETE FROM team_wait WHERE caller=?", [caller])?;
        let deadline = after.map(|s| self.created.div_ceil(1000).saturating_add(s));
        let mut reachable = deadline.is_some();
        let mut cursors = BTreeMap::new();
        let mut results = Vec::new();
        for &id in &ids {
            let (key, mut rows) = subject(tx, id)?;
            rows.watch = live.watch(&key);
            ensure!(rows.watch == Watch::Current, Checking(id));
            if !live.permit.contains_key(&key) {
                remember(tx, id, &rows, at)?;
            }
            if let Some(result) = news(tx, caller, id, &rows)? {
                results.push(result);
                continue;
            }
            if rows.held() {
                return Ok(
                    json!({"waiting":false,"held":id,"reason":"Only Mathieu can resume this conversation or mark it Done."}),
                );
            }
            if look(tx, caller, id)?.is_none() {
                cursors.insert(id, ResultAt::latest(tx, id)?.map_or(0, |s| s.id));
            }
            if !reachable {
                reachable = can_progress(tx, live, at, id, &key, &rows)?;
            }
        }
        if !results.is_empty() {
            results.sort_by_key(|r| r.id);
            let notice = Notice {
                results,
                ..Notice::default()
            };
            consume(tx, caller, &notice)?;
            return Ok(json!({"waiting":false,"notice":notice}));
        }
        ensure!(
            reachable,
            Refusal("Nothing is running. Start work or add --in 20m.".into())
        );
        if deadline.is_some_and(|d| d <= at) {
            return Ok(json!({"waiting":false,"notice":{"reason":"Deadline"}}));
        }
        tx.execute(
            "INSERT INTO team_wait(caller,request,deadline) VALUES(?,?,?)",
            params![caller, self.id, deadline],
        )?;
        for id in &ids {
            tx.execute("INSERT INTO team_target VALUES(?,?)", params![caller, id])?;
        }
        for (id, n) in cursors {
            advance(tx, caller, id, n)?;
        }
        Ok(json!({"waiting":true,"targets":ids,"deadline":deadline,
            "instruction":"End this turn now. Rig will wake you with the first result or deadline."}))
    }

    fn read(
        &self,
        tx: &Transaction<'_>,
        caller: Id,
        target: Option<&str>,
        mut answer: Value,
        at: Time,
    ) -> Result<Value> {
        if let Some(notice) = ready(tx, caller, at)? {
            consume(tx, caller, &notice)?;
            answer["notice"] = json!(notice);
        }
        if let Some(name) = target {
            let id = number(tx, name)?;
            let (_, rows) = subject(tx, id)?;
            if let Some(result) = news(tx, caller, id, &rows)? {
                advance(tx, caller, id, result.id)?;
                answer["result"] = json!(result);
            } else if look(tx, caller, id)?.is_none() {
                advance(
                    tx,
                    caller,
                    id,
                    ResultAt::latest(tx, id)?.map_or(0, |s| s.id),
                )?;
            }
        } else if let Some(previous) = tx
            .query_row(
                "SELECT answer FROM team_request WHERE caller=? AND turn IS NOT NULL AND answer IS NOT NULL
                AND json_type(command,'$.Wait') IS NOT NULL ORDER BY rowid DESC LIMIT 1",
                [caller],
                |r| r.get::<_, String>(0),
            )
            .optional()?
        {
            // Also available when the CLI that declared it lost its reply.
            answer["lastWait"] = serde_json::from_str(&previous)?;
        }
        if target.is_none() {
            let receipts = mail::receipts(tx, caller)?;
            if !receipts.is_empty() {
                answer["sent"] = json!(receipts);
            }
        }
        answer["waiting"] = json!(tx.query_one(
            "SELECT EXISTS(SELECT 1 FROM team_wait WHERE caller=? AND NOT withdrawn)",
            [caller],
            |r| r.get::<_, bool>(0)
        )?);
        Ok(answer)
    }
}
