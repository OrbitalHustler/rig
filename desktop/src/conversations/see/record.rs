use super::{Live, Target};
use crate::conversations::codex::{
    listener::{Reading, TurnLine},
    turn_millis,
};
use crate::conversations::together;
use anyhow::{Context, Result};
use rig_rules::{
    Input, Rows, Snapshot, Time, Turn, TurnId,
    dashboard::{Action, Click},
    team::{Change, Id},
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Serialize, Deserialize)]
pub struct Selection {
    pub id: String,
    pub turn: String,
    pub history: String,
    pub action: Action,
}

#[derive(Default, PartialEq)]
pub(crate) struct Record {
    pub rows: Rows,
    pub started: Option<Time>,
    pub activity: Option<Time>,
    pub line: Option<TurnLine>,
    pub history: u64,
}

// Readers and writers resolve the current conversation and revision together.
// A NULL see.rig distinguishes an old conversation from an enrolled empty one.
pub(crate) const SOURCE: &str = "
    SELECT c.rig,c.number,c.provider,c.session,c.pilot,n.name,s.rig AS enrolled,
           s.turn,s.phase,s.goal,s.baseline,s.done,s.done_at,s.started,s.line,s.activity,
           (SELECT max(id) FROM see_history h WHERE h.rig=c.rig) AS history
    FROM conversations c
    LEFT JOIN conversation_names n ON n.rig=c.rig
    LEFT JOIN see s ON s.rig=c.rig
    WHERE c.session IS NOT NULL";

impl Record {
    pub fn read(r: &Row<'_>) -> Result<Self> {
        if r.get_ref("enrolled")?.as_str_or_null()?.is_none() {
            return Ok(Self::default());
        }
        let id = |key: &str| -> Result<Option<TurnId>> {
            Ok(r.get_ref(key)?
                .as_str_or_null()?
                .map(TurnId::parse_str)
                .transpose()?)
        };
        let turn = if let Some(id) = id("turn")? {
            Some(Turn {
                id,
                phase: serde_json::from_str(r.get_ref("phase")?.as_str()?)?,
            })
        } else {
            None
        };
        let goal = r
            .get_ref("goal")?
            .as_str_or_null()?
            .map(serde_json::from_str)
            .transpose()?;
        let done = id("done")?.zip(r.get("done_at")?);
        let rows = Rows {
            latest: Some(Snapshot { turn, goal }),
            baseline: id("baseline")?,
            done,
            ..Rows::default()
        };
        Ok(Self {
            rows,
            started: r.get("started")?,
            activity: r.get("activity")?,
            line: r
                .get_ref("line")?
                .as_str_or_null()?
                .map(serde_json::from_str)
                .transpose()?,
            history: r.get::<_, Option<u64>>("history")?.unwrap_or_default(),
        })
    }

    fn save(
        &self,
        tx: &Transaction<'_>,
        key: &str,
        at: Time,
        cause: &str,
        changes: &[Change],
    ) -> Result<()> {
        let events: Vec<_> = changes.iter().map(event).collect();
        // Keep the prior facts for a revision, never the prior message body.
        let actor = if cause == "Observed" { "Rig" } else { "You" };
        tx.execute(
            "INSERT INTO see_history(rig,at,actor,cause,before,events)
             VALUES(?1,?2,?3,?4,(SELECT json_object('turn',turn,'phase',json(phase),
                 'goal',json(goal),'baseline',baseline,'done',done,'doneAt',done_at,'started',started)
                FROM see WHERE rig=?1),?5)",
            params![key,at,actor,cause,serde_json::to_string(&events)?],
        )?;
        let facts = self.rows.latest();
        let done = self.rows.done;
        tx.execute(
            "INSERT INTO see(rig,turn,phase,goal,baseline,done,done_at,started,line)
             VALUES(?,?,?,?,?,?,?,?,?)
             ON CONFLICT(rig) DO UPDATE SET turn=excluded.turn,phase=excluded.phase,
              goal=excluded.goal,baseline=excluded.baseline,done=excluded.done,
              done_at=excluded.done_at,started=excluded.started,line=excluded.line",
            params![
                key,
                facts.turn.map(|t| t.id.to_string()),
                facts
                    .turn
                    .map(|t| serde_json::to_string(&t.phase))
                    .transpose()?,
                facts.goal.as_ref().map(serde_json::to_string).transpose()?,
                self.rows.baseline.map(|id| id.to_string()),
                done.map(|(id, _)| id.to_string()),
                done.map(|(_, at)| at),
                self.started,
                self.line.as_ref().map(serde_json::to_string).transpose()?
            ],
        )?;
        Ok(())
    }
}

fn event(change: &Change) -> Value {
    let (event, turn) = match change {
        Change::Interrupted(_, turn) => ("Interrupted", turn),
        Change::Cut(_, attention) if attention.reason == rig_rules::Stop::UsageLimited => {
            ("Usage limited", &attention.turn_id)
        }
        Change::Cut(_, attention) => ("Cut", &attention.turn_id),
        Change::Resumed { previous, turn, .. } => {
            return json!({"event":"Resumed","turn":turn.to_string(),"previous":previous.to_string()});
        }
        Change::Done { turn, .. } => ("Done", turn),
        Change::Undone(_, turn) => ("Undone", turn),
    };
    json!({"event":event,"turn":turn.to_string()})
}

pub(crate) struct Observation {
    pub state: bool,
    pub activity: bool,
}

pub(crate) fn observe(
    db: &mut Connection,
    target: &Target,
    mut reading: Reading,
    now: Time,
    live: &mut Live,
) -> Result<Observation> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if let Some((client, text)) = reading.input.as_deref()
        && crate::conversations::codex::act::talk::is_delivery(&tx, &target.key, client, text)?
    {
        reading.line = None;
    }
    let (number, mut record) = {
        let mut stmt = tx.prepare_cached(&format!("{SOURCE} AND c.rig=? AND c.session=?"))?;
        let mut rows = stmt.query([&target.key, &target.thread])?;
        let row = rows.next()?.context("Binding unavailable")?;
        (row.get::<_, Id>("number")?, Record::read(row)?)
    };
    let previous = record.rows.latest();
    if target.previous.get().is_some() {
        for turn in reading
            .earlier
            .iter()
            .map(|(t, _)| *t)
            .chain(reading.snapshot.turn)
        {
            if !matches!(turn.phase, rig_rules::Phase::Running(_)) && previous.turn != Some(turn) {
                super::super::folders::request(&tx, &target.key, &target.thread, turn)?;
            }
        }
    }
    // A launch owns its whole history. For an unchecked manual link,
    // only a turn begun after opening can supply a missing first boundary.
    if previous.turn.map(|t| t.id) != reading.snapshot.turn.map(|t| t.id) {
        for turn in reading
            .earlier
            .iter()
            .map(|(t, _)| *t)
            .chain(reading.snapshot.turn)
        {
            tx.execute("UPDATE links SET first_turn=? WHERE rig=? AND opened IS NOT NULL AND ended IS NULL AND first_turn IS NULL
                AND ((initial AND ?) OR opened < ?)",
                params![turn.id.to_string(),target.key,!target.imported,turn_millis(turn.id)])?;
        }
    }
    if reading.gap
        && let Some(turn) = previous.turn
    {
        together::record(
            &tx,
            number,
            turn.id,
            "History changed, check the conversation",
            now,
        )?;
        // Re-enroll only exposed history. A new turn may already have
        // finished after a revert while Core was away.
        if reading
            .snapshot
            .turn
            .is_none_or(|t| turn_millis(t.id) <= turn_millis(turn.id))
        {
            record.rows = Rows::default();
            if let Some(exposed) = reading.snapshot.turn {
                // Take the last departure even if it followed Undo. Filtering
                // for a receipt before LIMIT would revive an older Done.
                let prior = tx
                    .query_row(
                        "SELECT before -> '$.phase',json_extract(before,'$.doneAt')
                     FROM see_history WHERE rig=? AND json_extract(before,'$.turn')=?
                     ORDER BY id DESC LIMIT 1",
                        params![target.key, exposed.id.to_string()],
                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<Time>>(1)?)),
                    )
                    .optional()?;
                if let Some((phase, Some(at))) = prior {
                    // Let Rows apply the same correction rule as a live read.
                    record.rows.latest = Some(Snapshot {
                        turn: Some(Turn {
                            id: exposed.id,
                            phase: serde_json::from_str(&phase)?,
                        }),
                        goal: None,
                    });
                    record.rows.done = Some((exposed.id, at));
                }
            }
        }
    }
    // A goal continuation has no new request. Never apply the current
    // goal retroactively to a turn that finished before it started.
    let mut earlier = reading.earlier.into_iter().peekable();
    while let Some((turn, line)) = earlier.next() {
        let next = earlier.peek().map(|(t, _)| *t).or(reading.snapshot.turn);
        let boundary = next.is_some_and(|t| reading.requests.contains(&t.id));
        let before_goal = match turn.phase {
            rig_rules::Phase::Completed(end) => {
                reading.goal_started.is_some_and(|start| end < start)
            }
            _ => false,
        };
        // The goal may already be complete when we catch up. A new request
        // or a later goal separates runs, a change in status alone does not.
        let goal = if boundary || before_goal {
            None
        } else if previous.turn.is_some_and(|t| t.id == turn.id) {
            previous.goal
        } else {
            reading.snapshot.goal.or(previous.goal)
        };
        let snapshot = Snapshot {
            turn: Some(turn),
            goal,
        };
        let prior = record.rows.latest().turn;
        let (reply, changes) = record.rows.observe(number, Input::Read(snapshot), now);
        if reply != rig_rules::Reply::Unchanged {
            record.line = line;
            record.started = None;
            record.save(&tx, &target.key, now, "Observed", &changes)?;
            if !super::super::bridge::is_claude(&tx, &target.key)? {
                super::super::summary::observe(&tx, &target.key, &record.rows, prior, now)?;
            }
        }
        // A paused completion can be either the sleeping turn or a wake
        // awaiting continuation. Only the former asked to sleep.
        let completed = matches!(turn.phase, rig_rules::Phase::Completed(_));
        let slept = completed
            && previous.turn == Some(turn)
            && together::ended_asleep(&tx, number, turn.id)?;
        if !slept && (goal.is_none() || !completed) {
            together::remember(&tx, number, &record.rows, now)?;
        }
    }
    let prior = record.rows.latest().turn;
    let (reply, changes) = record
        .rows
        .observe(number, Input::Read(reading.snapshot), now);
    let withdrawn = together::delivery::settle(&tx, number, &record.rows)?;
    let changed = previous.turn != reading.snapshot.turn
        || reply != rig_rules::Reply::Unchanged
        || record.line != reading.line
        || record.started != reading.started;
    if changed {
        record.line = reading.line;
        record.started = reading.started;
        record.save(&tx, &target.key, now, "Observed", &changes)?;
        super::super::summary::observe(&tx, &target.key, &record.rows, prior, now)?;
    }
    let goal = reading.snapshot.goal;
    let unpaused = if !goal.is_some_and(|g| g.status == rig_rules::Goal::Paused) {
        tx.execute(
            "DELETE FROM team_pause WHERE caller=? AND goal IS NOT NULL",
            [number],
        )? > 0
    } else {
        false
    };
    if unpaused || withdrawn {
        live.revoke(&target.key);
    }
    let result = !live.permit.contains_key(&target.key)
        && together::remember(&tx, number, &record.rows, now)?;
    let activity = reading
        .activity
        .max(reading.started)
        .max(reading.snapshot.turn.and_then(|turn| match turn.phase {
            rig_rules::Phase::Completed(at)
            | rig_rules::Phase::Interrupted(at)
            | rig_rules::Phase::Failed(at) => Some(at),
            _ => None,
        }));
    let advanced = activity > record.activity;
    if target.previous.get().is_some()
        && (advanced || previous.turn != reading.snapshot.turn)
        && !super::super::bridge::is_claude(&tx, &target.key)?
    {
        super::super::bookkeeper::schedule(&tx, &target.key, now, false, None)?;
    }
    if advanced {
        tx.execute(
            "UPDATE see SET activity=? WHERE rig=?",
            params![activity, target.key],
        )?;
    }
    // Only a live transition can restart a stopped conversation. Later arrivals
    // and repeated observations of a stopped turn never grant permission.
    let interrupted = match (previous.turn, reading.snapshot.turn) {
        (
            Some(Turn {
                id,
                phase: rig_rules::Phase::Running(_),
            }),
            Some(Turn {
                id: next,
                phase: rig_rules::Phase::Interrupted(_),
            }),
        ) if id == next && target.previous.get().is_some() => {
            together::delivery::last_waiting(&tx, number)?.map(|last| (id.to_string(), last))
        }
        _ => None,
    };
    tx.commit()?;
    if previous.turn != reading.snapshot.turn {
        live.follow_up.remove(&target.key);
    }
    if let Some(boundary) = interrupted {
        live.follow_up.insert(target.key.clone(), boundary);
    }
    // An ordinary repair read of the same idle chat keeps its start time.
    record.rows.watch = rig_rules::Watch::Current;
    if record.rows.delivery_block(false).is_none() {
        live.idle_since.entry(target.key.clone()).or_insert(now);
    } else {
        live.idle_since.remove(&target.key);
    }
    target
        .previous
        .set(Some(reading.snapshot.turn.map(|t| t.id)));
    Ok(Observation {
        state: changed || result || withdrawn || unpaused,
        activity: advanced,
    })
}

pub(super) fn act(
    db: &mut Connection,
    live: &mut Live,
    selection: Selection,
    now: Time,
) -> Result<bool> {
    let number = selection.id.parse::<Id>()?;
    let click = Click {
        turn: TurnId::parse_str(&selection.turn)?,
        history: selection.history.parse()?,
        action: selection.action,
    };
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (key, mut record) = {
        let mut stmt = tx.prepare(&format!("{SOURCE} AND c.number=?"))?;
        let mut rows = stmt.query([number])?;
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        (row.get::<_, String>("rig")?, Record::read(row)?)
    };
    record.rows.watch = live.watch(&key);
    if together::sleeping(&tx, number, &record.rows)? {
        return Ok(false);
    }
    let Ok(change) = record.rows.act(number, record.history, click, now) else {
        return Ok(false);
    };
    let cause = match selection.action {
        Action::Done => "Done",
        Action::Undo => "Undone",
    };
    if let Change::Done { turn, .. } = change {
        together::record(&tx, number, turn, "Done", now)?;
    }
    record.save(&tx, &key, now, cause, &[change])?;
    tx.commit()?;
    live.revoke(&key);
    Ok(true)
}

pub(super) fn history(db: &Connection, id: Id) -> Result<Value> {
    let mut stmt = db.prepare(
        // A stop report is already durable. Done also has its own See event.
        // Several turns can be observed in one second after a reconnect.
        // Within a turn, Resume precedes its result, then Done and Undo.
        "SELECT h.id,h.at,h.actor,h.events,json_extract(h.events,'$[0].turn') AS turn,
                CASE WHEN h.cause='Observed' THEN 0 ELSE 2 END AS step
         FROM see_history h
         JOIN conversations c USING(rig) WHERE c.number=?1 AND h.events!='[]'
         UNION ALL
         SELECT -s.id,s.at,'Rig',json_array(json_object('event',s.reason,'turn',s.turn,'message',s.words)),s.turn,1
         FROM team_stop s WHERE s.subject=?1 AND s.reason IN ('Finished','Failed','Goal stalled')
         ORDER BY 2 DESC,5 DESC,6 DESC,1 DESC",
    )?;
    let mut rows = stmt.query([id])?;
    let mut entries = vec![];
    while let Some(row) = rows.next()? {
        let events: Vec<Value> = serde_json::from_str(row.get_ref("events")?.as_str()?)?;
        for (position, mut event) in events.into_iter().enumerate().rev() {
            event["position"] = json!(position);
            event["history"] = json!(row.get::<_, i64>(0)?.to_string());
            event["at"] = json!(row.get::<_, Time>(1)?);
            event["actor"] = json!(row.get_ref(2)?.as_str()?);
            entries.push(event);
        }
    }
    Ok(Value::Array(entries))
}
