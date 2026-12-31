//! The pause is a fact on disk. Permission to continue it only lives for
//! as long as this Core has watched the conversation without interruption.
use super::*;
use crate::conversations::codex::listener::Update;

pub(crate) fn pending(db: &Connection, id: Id) -> Result<bool> {
    Ok(db.query_one(
        "SELECT EXISTS(SELECT 1 FROM team_pause WHERE caller=? AND goal IS NULL)",
        [id],
        |r| r.get(0),
    )?)
}

pub(super) fn confirm(
    db: &mut Connection,
    live: &mut Live,
    caller: Id,
    req: &Request,
    answer: &mut Value,
    saved: Result<Value>,
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if let Ok(goal) = saved
        && pending(&tx, caller)?
    {
        tx.execute(
            "UPDATE team_pause SET goal=? WHERE caller=?",
            params![goal.to_string(), caller],
        )?;
        answer["goalPaused"] = json!(true);
    } else {
        live.revoke(&req.rig);
        tx.execute("DELETE FROM team_pause WHERE caller=?", [caller])?;
        answer["pending"] = json!(true);
        answer["kept"] = json!(true);
        answer["message"] = json!(
            "Wait saved. Goal pause unconfirmed. Check your goal. Rig will not change it again."
        );
        explain(&tx, &req.rig, "Goal pause unconfirmed. Check the goal.")?;
    }
    req.save(&tx, answer)?;
    tx.commit()?;
    Ok(())
}

/// Core died between storing a declaration and confirming the setter.
/// The wait still exists. An unproved pause cannot authorize a restart.
pub(crate) fn recover(db: &mut Connection) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    tx.execute(
        "UPDATE team_request SET answer=json_object(
            'requestId',id,'pending',json('true'),'kept',json('true'),'waiting',json('true'),
            'message','Wait saved. Check the goal. Pause was not confirmed.')
          WHERE answer IS NULL",
        [],
    )?;
    tx.execute("DELETE FROM team_pause WHERE goal IS NULL", [])?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn explain(db: &Connection, rig: &str, reason: &str) -> Result<()> {
    db.execute(
        "INSERT INTO see_history(rig,at,actor,cause,events)
        SELECT ?1,?2,'Rig','Goal',json_array(json_object('event','Goal','turn',turn,'message',?3))
        FROM see WHERE rig=?1",
        params![rig, now(), reason],
    )?;
    Ok(())
}

pub(crate) struct Permission {
    echo: bool,
    next: ResumeAfter,
}

enum ResumeAfter {
    Direct(TurnId),
    Entry(String),
    // The setter has been taken. Keep the wake from looking like a finish
    // until the listener sees its result. Never call the setter again.
    Starting,
}

impl Permission {
    pub(super) fn new(turn: TurnId) -> Self {
        Self {
            echo: true,
            next: ResumeAfter::Direct(turn),
        }
    }

    pub(crate) fn claimed(&mut self, client: String) {
        self.next = ResumeAfter::Entry(client);
    }
}

impl Live {
    pub(crate) fn revoke(&mut self, rig: &str) -> bool {
        self.permit.remove(rig).is_some()
    }

    pub(in crate::conversations) fn intent(&mut self, rig: &str, event: &Update) -> bool {
        let Some(p) = self.permit.get_mut(rig) else {
            return false;
        };
        let interrupted = match event {
            Update::Lost => true,
            // Our own pause can be observed on either side of the reply.
            // A second pause counts even in the same second.
            Update::GoalChanged { paused } => !*paused || !std::mem::take(&mut p.echo),
            Update::Input { client } => {
                !matches!(&p.next, ResumeAfter::Entry(own) if Some(own)==client.as_ref())
            }
            Update::Read(r) => {
                r.gap
                    || matches!(
                        r.snapshot.turn,
                        Some(rig_rules::Turn {
                            phase: Phase::Interrupted(_)
                                | Phase::Abandoned
                                | Phase::Failed(_)
                                | Phase::UsageLimited,
                            ..
                        })
                    )
            }
            Update::ToolFinished(_) | Update::Checking | Update::Book { .. } => false,
        };
        interrupted && self.revoke(rig)
    }
}

pub(crate) fn paused_goal(db: &Connection, caller: Id) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT goal FROM team_pause WHERE caller=? AND goal IS NOT NULL",
            [caller],
            |r| r.get(0),
        )
        .optional()?)
}

#[derive(PartialEq)]
pub(crate) struct Proof {
    pub turn: String,
    pub goal: Value,
}

pub(super) fn proof(db: &Connection, live: &Live, rig: &str) -> Result<Option<Proof>> {
    let Some(p) = live.permit.get(rig) else {
        return Ok(None);
    };
    if live.watch(rig) != Watch::Current || paused_or_waiting(db, rig)? {
        return Ok(None);
    }
    let turn = match &p.next {
        ResumeAfter::Starting => return Ok(None),
        ResumeAfter::Direct(turn) => turn.to_string(),
        ResumeAfter::Entry(client) => {
            let Some(entered) = db.query_row(
                "SELECT read_turn FROM attempt WHERE client=? AND evidence='read' AND conflict IS NULL",
                [client], |r| r.get::<_,String>(0),
            ).optional()? else {return Ok(None)};
            entered
        }
    };
    let id = number(db, rig)?;
    let (_, rows) = subject(db, id)?;
    // A receipt can arrive before the observer sees the new turn.
    if rows.held()
        || !rows.latest().turn.is_some_and(|t| {
            t.id.to_string() == turn && matches!(t.phase, Phase::Running(_) | Phase::Completed(_))
        })
    {
        return Ok(None);
    }
    let Some(goal) = paused_goal(db, id)? else {
        return Ok(None);
    };
    Ok(Some(Proof {
        turn,
        goal: serde_json::from_str(&goal)?,
    }))
}

fn paused_or_waiting(db: &Connection, rig: &str) -> Result<bool> {
    Ok(db.query_one(
        "SELECT paused OR EXISTS(SELECT 1 FROM team_wait w JOIN conversations c ON w.caller=c.number WHERE c.rig=?) FROM team_control",
        [rig],|r|r.get(0))?)
}

pub(crate) fn take(
    db: &Connection,
    live: &mut Live,
    rig: &str,
    expected: &Proof,
    same: bool,
) -> Result<bool> {
    if proof(db, live, rig)?.as_ref() != Some(expected) {
        return Ok(false);
    }
    if !same {
        live.revoke(rig);
        return Ok(false);
    }
    live.permit.get_mut(rig).unwrap().next = ResumeAfter::Starting;
    Ok(true)
}
