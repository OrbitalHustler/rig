//! Step 1 observes one Rig conversation at a time. Core owns routing and persistence.
#![forbid(unsafe_code)]
#![deny(
    clippy::disallowed_types,
    clippy::disallowed_methods,
    clippy::disallowed_macros,
    clippy::unused_async
)]

use std::collections::BTreeMap;

/// Unix seconds. Never used to order turns or daemon incarnations.
pub type Time = u64;
pub const GOAL_GAP: Time = 60;
pub const RECENT: Time = 24 * 60 * 60;

/// Stable chronological position in this chat, starting at one.
pub type Position = u64;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Turn {
    pub position: Position,
    pub id: String,
    pub phase: Phase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Phase {
    Running,
    Completed(Time),
    Failed(Time),
    Interrupted(Time),
    Abandoned,
    UsageLimited,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Goal {
    Active,
    Complete,
    Blocked,
    Paused,
    BudgetLimited,
    UsageLimited,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GoalSnapshot {
    pub status: Goal,
    pub updated: Time,
}

/// Sequence of changes observed by Core, including a clear (None).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct GoalChange {
    pub sequence: u64,
    pub current: Option<GoalSnapshot>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct RequestId {
    pub daemon: u64,
    pub number: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Native {
    Permission,
    Question { blocking: bool, count: usize },
    Resolved,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Watch {
    CatchingUp,
    Current,
    NotWatching { since: Time },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Observation {
    pub version: u64,
    pub daemon: u64,
    pub watch: Watch,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Input {
    Turn(Turn),
    Goal(GoalChange),
    Native {
        position: Position,
        id: RequestId,
        status: Native,
    },
    Observe(Observation),
    Done(Position),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stop {
    Finished,
    Failed,
    StoppedByYou,
    CutOff,
    UsageLimited,
    GoalStalled,
}

/// Current explanation for a turn end. Only its position is acknowledged.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attention {
    pub position: Position,
    pub reason: Stop,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rows {
    pub observation: Option<Observation>,
    pub turn: Option<Turn>,
    pub goal: Option<GoalChange>,
    /// Resolutions survive until the turn or daemon changes.
    pub requests: BTreeMap<(Position, RequestId), Native>,
    pub done: Option<(Position, Time)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reply {
    Changed,
    Unchanged,
    Stale,
}

impl Rows {
    fn position(&self) -> Position {
        self.turn.as_ref().map_or(0, |t| t.position)
    }

    fn accepts(&self, position: Position, id: RequestId) -> bool {
        self.observation.is_none_or(|o| id.daemon >= o.daemon)
            && (position > self.position()
                || (position == self.position()
                    && matches!(self.turn.as_ref().map(|t| t.phase), Some(Phase::Running))))
    }

    fn merge_turn(&mut self, next: Turn) -> bool {
        if let Some(old) = &self.turn
            && (next.position < old.position
                || (next.position == old.position
                    && (old.phase != Phase::Running || next.phase == Phase::Running)))
        {
            return false;
        }
        self.done = None;
        self.turn = Some(next);
        true
    }

    /// Mutates only the supplied conversation. Core commits it only on Changed.
    pub fn decide(&mut self, input: Input, now: Time) -> Reply {
        match input {
            Input::Turn(turn) => {
                if !self.merge_turn(turn) {
                    return Reply::Unchanged;
                }
            }
            Input::Goal(next) => {
                if self.goal.is_some_and(|g| g.sequence >= next.sequence) {
                    return Reply::Unchanged;
                }
                self.goal = Some(next);
            }
            Input::Native {
                position,
                id,
                status,
            } => {
                if !self.accepts(position, id) {
                    return Reply::Unchanged;
                }
                let key = (position, id);
                if let Some(old) = self.requests.get(&key)
                    && (*old == Native::Resolved || *old == status)
                {
                    return Reply::Unchanged;
                }
                self.requests.insert(key, status);
                return Reply::Changed;
            }
            Input::Observe(next) => {
                if self
                    .observation
                    .is_some_and(|old| old.version >= next.version)
                {
                    return Reply::Unchanged;
                }
                self.observation = Some(next);
            }
            Input::Done(target) => {
                if self.done.is_some_and(|(a, _)| a == target) {
                    return Reply::Unchanged;
                }
                if self.stop(now).map(|a| a.position) != Some(target) {
                    return Reply::Stale;
                }
                self.done = Some((target, now));
                return Reply::Changed;
            }
        }
        let mut requests = core::mem::take(&mut self.requests);
        requests.retain(|&(position, id), _| self.accepts(position, id));
        self.requests = requests;
        Reply::Changed
    }

    fn stop(&self, now: Time) -> Option<Attention> {
        let turn = self.turn.as_ref()?;
        let reason = match turn.phase {
            Phase::Running => return None,
            Phase::Abandoned => Stop::CutOff,
            Phase::Interrupted(_) => Stop::StoppedByYou,
            Phase::Failed(_) => Stop::Failed,
            Phase::UsageLimited => Stop::UsageLimited,
            Phase::Completed(end) => match self.goal.and_then(|g| g.current) {
                Some(GoalSnapshot {
                    status: Goal::Active,
                    updated,
                }) => {
                    if now.saturating_sub(end.max(updated)) < GOAL_GAP {
                        return None;
                    }
                    Stop::GoalStalled
                }
                _ => Stop::Finished,
            },
        };
        Some(Attention {
            position: turn.position,
            reason,
        })
    }

    pub fn open_requests(&self) -> impl Iterator<Item = (RequestId, Native)> + '_ {
        self.requests
            .iter()
            .filter_map(|(&(position, id), &status)| {
                (position == self.position()
                    && self.observation.is_some_and(|o| o.daemon == id.daemon)
                    && status != Native::Resolved)
                    .then_some((id, status))
            })
    }

    pub fn view(&self, now: Time) -> View {
        let mut questions = 0;
        let mut permissions = 0;
        let mut blocked = false;
        for (_, request) in self.open_requests() {
            match request {
                Native::Permission => permissions += 1,
                Native::Question { blocking, count } => {
                    questions += count;
                    blocked |= blocking;
                }
                Native::Resolved => unreachable!(),
            }
        }
        let state = if permissions > 0 {
            State::NeedsYou(Need::Permission)
        } else if blocked {
            State::NeedsYou(Need::Answer)
        } else if let Some((position, at)) = self.done {
            State::Done { position, at }
        } else if let Some(stop) = self.stop(now) {
            match stop.reason {
                Stop::CutOff | Stop::StoppedByYou | Stop::UsageLimited => State::CutOff(stop),
                _ => State::Finished(stop),
            }
        } else {
            match &self.turn {
                None => State::NoTurns,
                Some(t) if t.phase == Phase::Running => State::Working(Work::Running),
                Some(_) => State::Working(Work::WaitingForGoalTurn),
            }
        };
        let section = match state {
            State::NoTurns => None,
            State::Working(_) if questions == 0 => Some(Section::Working),
            State::Working(_) | State::NeedsYou(_) | State::Finished(_) => Some(Section::YourTurn),
            State::CutOff(_) => Some(Section::Interrupted),
            State::Done { at, .. } => (now.saturating_sub(at) < RECENT).then_some(Section::Done),
        };
        View {
            goal: self.goal.and_then(|g| g.current).map(|g| g.status),
            state,
            section,
            questions,
            permissions,
            watch: self.observation.map_or(Watch::CatchingUp, |o| o.watch),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Work {
    Running,
    WaitingForGoalTurn,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Need {
    Permission,
    Answer,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    NoTurns,
    Working(Work),
    NeedsYou(Need),
    Finished(Attention),
    CutOff(Attention),
    Done { position: Position, at: Time },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Section {
    Working,
    YourTurn,
    Interrupted,
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct View {
    pub goal: Option<Goal>,
    pub state: State,
    pub section: Option<Section>,
    pub questions: usize,
    pub permissions: usize,
    pub watch: Watch,
}

impl View {
    pub fn resume_all(&self) -> bool {
        matches!(self.state, State::CutOff(a) if a.reason != Stop::StoppedByYou)
    }
}
