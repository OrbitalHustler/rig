use super::{Live, Target};
use crate::conversations::codex::listener::{Reading, TurnLine};
use anyhow::{Context, Result};
use rig_rules::{
    Input, Rows, Snapshot, Time, Turn, TurnId,
    dashboard::{Action, Click},
    team::{Change, Id},
};
use rusqlite::{Connection, Row, Transaction, TransactionBehavior, params};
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
    pub line: Option<TurnLine>,
    pub history: u64,
}

// Readers and writers resolve the current conversation and revision together.
// A NULL see.rig distinguishes an old conversation from an enrolled empty one.
pub(crate) const SOURCE: &str = "
    SELECT c.rig,c.number,c.provider,c.session,n.name,s.rig AS enrolled,
           s.turn,s.phase,s.goal,s.baseline,s.done,s.done_at,s.started,s.line,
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
        Change::Cut(_, attention) => ("Cut", &attention.turn_id),
        Change::Resumed { previous, turn, .. } => {
            return json!({"event":"Resumed","turn":turn.to_string(),"previous":previous.to_string()});
        }
        Change::Done { turn, .. } => ("Done", turn),
        Change::Undone(_, turn) => ("Undone", turn),
    };
    json!({"event":event,"turn":turn.to_string()})
}

pub(super) fn observe(
    db: &mut Connection,
    target: &Target,
    reading: Reading,
    now: Time,
) -> Result<bool> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let (number, mut record) = {
        let mut stmt = tx.prepare_cached(&format!(
            "{SOURCE} AND c.rig=? AND c.session=? AND c.provider='codex'"
        ))?;
        let mut rows = stmt.query([&target.key, &target.thread])?;
        let row = rows.next()?.context("Binding unavailable")?;
        (row.get::<_, Id>("number")?, Record::read(row)?)
    };
    let (reply, changes) = record
        .rows
        .observe(number, Input::Read(reading.snapshot), now);
    if reply == rig_rules::Reply::Unchanged
        && record.line == reading.line
        && record.started == reading.started
    {
        return Ok(false);
    }
    record.line = reading.line;
    record.started = reading.started;
    record.save(&tx, &target.key, now, "Observed", &changes)?;
    tx.commit()?;
    Ok(true)
}

pub(super) fn act(
    db: &mut Connection,
    live: &Live,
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
        let mut stmt = tx.prepare(&format!("{SOURCE} AND c.number=? AND c.provider='codex'"))?;
        let mut rows = stmt.query([number])?;
        let Some(row) = rows.next()? else {
            return Ok(false);
        };
        (row.get::<_, String>("rig")?, Record::read(row)?)
    };
    record.rows.watch = live.watch(&key);
    let Ok(change) = record.rows.act(number, record.history, click, now) else {
        return Ok(false);
    };
    let cause = match selection.action {
        Action::Done => "Done",
        Action::Undo => "Undone",
    };
    record.save(&tx, &key, now, cause, &[change])?;
    tx.commit()?;
    Ok(true)
}

pub(super) fn history(db: &Connection, id: Id) -> Result<Value> {
    let mut stmt = db.prepare(
        "SELECT h.id,h.at,h.actor,h.events FROM see_history h
         JOIN conversations c USING(rig) WHERE c.number=? AND h.events!='[]' ORDER BY h.id DESC",
    )?;
    let mut rows = stmt.query([id])?;
    let mut entries = vec![];
    while let Some(row) = rows.next()? {
        let events: Vec<Value> = serde_json::from_str(row.get_ref("events")?.as_str()?)?;
        for mut event in events.into_iter().rev() {
            event["history"] = json!(row.get::<_, u64>(0)?.to_string());
            event["at"] = json!(row.get::<_, Time>(1)?);
            event["actor"] = json!(row.get_ref(2)?.as_str()?);
            entries.push(event);
        }
    }
    Ok(Value::Array(entries))
}
