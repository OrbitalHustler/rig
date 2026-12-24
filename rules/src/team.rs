//! Decisions and facts used by Core. SQLite owns membership, messages and waits.
use super::*;
use std::collections::BTreeSet;

pub type Id = u64;
pub type Party = Option<Id>; // None is the user.

/// Include the proposed replacement in the snapshot. Only the caller's
/// outgoing edges changed, so any new cycle must lead back to it.
pub fn wait_cycle<I: IntoIterator<Item = Id>>(who: Id, targets: impl Fn(Id) -> I) -> bool {
    let mut stack = vec![who];
    let mut seen = BTreeSet::new();
    while let Some(i) = stack.pop() {
        if seen.insert(i) {
            for next in targets(i) {
                if next == who {
                    return true;
                }
                stack.push(next);
            }
        }
    }
    false
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Missing,
    Cycle(Id),
    NeedsConsent,
    Stale,
}

/// Validate a reporting link against the current parents. A missing chat
/// differs from a known chat reporting directly to the user (Some(None)).
pub fn check_pilot(
    who: Id,
    pilot: Party,
    approved: bool,
    parent: impl Fn(Id) -> Option<Party>,
) -> Result<(), Refusal> {
    let mut next = pilot;
    while let Some(id) = next {
        if id == who {
            return Err(Refusal::Cycle(id));
        }
        next = parent(id).ok_or(Refusal::Missing)?;
    }
    let current = parent(who).ok_or(Refusal::Missing)?;
    if current.is_some() && current != pilot && !approved {
        return Err(Refusal::NeedsConsent);
    }
    Ok(())
}

impl Rows {
    /// Unlike a dashboard alert, a first explicit look can see an old result.
    pub fn result(&self, now: Time) -> Option<Attention> {
        match self.current(now) {
            State::Finished(a) => Some(a),
            _ => None,
        }
    }

    fn user_stopped(&self) -> bool {
        matches!(
            self.latest().turn.map(|t| t.phase),
            Some(Phase::Interrupted(_))
        )
    }
    pub fn held(&self) -> bool {
        matches!(
            self.latest().turn.map(|t| t.phase),
            Some(Phase::Interrupted(_) | Phase::Abandoned | Phase::UsageLimited)
        )
    }
}

/// Facts for Core. No changes are stored here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Change {
    Interrupted(Id, TurnId),
    Cut(Id, Attention),
    Resumed {
        who: Id,
        previous: TurnId,
        turn: TurnId,
    },
    Done {
        who: Id,
        turn: TurnId,
        by: Party,
    },
    Undone(Id, TurnId),
}

impl Rows {
    /// The returned facts belong to the same commit as the changed row.
    pub fn observe(&mut self, i: Id, input: Input, now: Time) -> (Reply, Vec<Change>) {
        let mut changes = vec![];
        let old = self.latest().turn;
        let held = self.held();
        let reply = self.decide(input, now);
        if let Some(turn) = self.latest().turn
            && Some(turn) != old
        {
            if held
                && let Some(prev) = old
                && turn.id > prev.id
            {
                changes.push(Change::Resumed {
                    who: i,
                    previous: prev.id,
                    turn: turn.id,
                });
            }
            if let State::CutOff(a) = self.state(now) {
                changes.push(if self.user_stopped() {
                    Change::Interrupted(i, a.turn_id)
                } else {
                    Change::Cut(i, a)
                });
            }
        }
        if let Input::Done(turn) = input
            && reply == Reply::Changed
        {
            changes.push(Change::Done {
                who: i,
                turn,
                by: None,
            });
        }
        (reply, changes)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Evidence {
    Pending,
    Unknown,
    Queued,
    Refused,
    Read(TurnId),
    ByCommand,
}
impl Evidence {
    /// Pending and ByCommand are created locally, never learned from Codex.
    /// An absent queue entry can become Unknown and later acquire proof.
    pub fn record(&mut self, observed: Self) -> bool {
        if matches!(self, Self::Read(_) | Self::ByCommand | Self::Refused)
            || matches!(observed, Self::Pending | Self::ByCommand)
        {
            return false;
        }
        *self = observed;
        true
    }
}
