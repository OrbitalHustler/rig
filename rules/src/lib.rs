//! One conversation, one serialized stream of current reads.
#![forbid(unsafe_code)]
#![deny(
    clippy::disallowed_types,
    clippy::disallowed_methods,
    clippy::disallowed_macros,
    clippy::unused_async
)]

pub use uuid::Uuid as TurnId;
/// Unix seconds.
pub type Time = u64;
pub const GOAL_GAP: Time = 60;
pub const RECENT: Time = 24 * 60 * 60;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Turn {
    pub id: TurnId,
    pub phase: Phase,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Phase {
    Running(Option<Need>),
    Completed(Time),
    Failed(Time),
    Interrupted(Time),
    Abandoned,
    UsageLimited,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, ts_rs::TS, serde::Deserialize)]
pub enum Goal {
    Active,
    Complete,
    Blocked,
    Paused,
    #[serde(rename = "Budget limited")]
    BudgetLimited,
    #[serde(rename = "Usage limited")]
    UsageLimited,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct GoalSnapshot {
    pub status: Goal,
    pub updated: Time,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Watch {
    #[default]
    CatchingUp,
    Current,
    NotWatching {
        since: Time,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub turn: Option<Turn>,
    pub goal: Option<GoalSnapshot>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Input {
    Read(Snapshot),
    Observe(Watch),
    Done(TurnId),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, ts_rs::TS)]
pub enum Stop {
    Finished,
    Failed,
    #[serde(rename = "Stopped by you")]
    StoppedByYou,
    #[serde(rename = "Cut off")]
    CutOff,
    #[serde(rename = "Usage limited")]
    UsageLimited,
    #[serde(rename = "Goal stalled")]
    GoalStalled,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Attention {
    pub turn_id: TurnId,
    pub reason: Stop,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Rows {
    pub watch: Watch,
    pub latest: Option<Snapshot>,
    /// A settled historical turn, with no user Done time or result card.
    pub baseline: Option<TurnId>,
    pub done: Option<(TurnId, Time)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reply {
    Changed,
    Unchanged,
    Stale,
}

impl Rows {
    pub fn latest(&self) -> Snapshot {
        self.latest.unwrap_or_default()
    }

    /// First reason to hold this delivery. The caller supplies the pause
    /// applicable to this batch and the freshness of the observation.
    pub fn delivery_block(&self, paused: bool) -> Option<&'static str> {
        let snapshot = self.latest();
        if paused {
            Some("wakes are paused")
        } else if self.watch != Watch::Current {
            Some("checking the conversation")
        } else if self.held() {
            Some(match snapshot.turn.map(|t| t.phase) {
                Some(Phase::Interrupted(_)) => "stopped by the user",
                Some(Phase::UsageLimited) => "usage limited",
                _ => "conversation cut off",
            })
        } else if snapshot.goal.is_some_and(|g| g.status == Goal::Active) {
            Some("its goal is active")
        } else if matches!(snapshot.turn.map(|t| t.phase), Some(Phase::Running(_))) {
            Some("busy")
        } else {
            None
        }
    }

    pub fn decide(&mut self, input: Input, now: Time) -> Reply {
        match input {
            Input::Read(next) => {
                if self.latest == Some(next) {
                    return Reply::Unchanged;
                }
                // A serialized read can legitimately move backwards or become
                // empty after a terminal revert. Notifications never reach here.
                let previous = self.latest().turn;
                if previous != next.turn {
                    self.done = None;
                    // A correction to the enrolled turn is news. Keep its
                    // settlement across other turns in case of a revert.
                    if previous.map(|t| t.id) == self.baseline
                        && next.turn.map(|t| t.id) == self.baseline
                    {
                        self.baseline = None;
                    }
                }
                let first = self.latest.replace(next).is_none();
                match self.current(now) {
                    State::Finished(a) | State::CutOff(a) if first => {
                        self.baseline = Some(a.turn_id);
                    }
                    State::Working(_) | State::NeedsYou(_)
                        if next.turn.map(|t| t.id) == self.baseline =>
                    {
                        self.baseline = None;
                    }
                    _ => {}
                }
            }
            Input::Observe(watch) => {
                if self.watch == watch {
                    return Reply::Unchanged;
                }
                self.watch = watch;
            }
            Input::Done(id) => {
                if self.done.is_some_and(|(old, _)| old == id) {
                    return Reply::Unchanged;
                }
                match self.state(now) {
                    State::Finished(a) | State::CutOff(a) if a.turn_id == id => {
                        self.done = Some((id, now))
                    }
                    _ => return Reply::Stale,
                }
            }
        }
        Reply::Changed
    }

    fn state(&self, now: Time) -> State {
        match self.current(now) {
            State::Finished(a) | State::CutOff(a) if self.baseline == Some(a.turn_id) => {
                State::Settled
            }
            state => state,
        }
    }

    fn current(&self, now: Time) -> State {
        if let Some((turn_id, at)) = self.done {
            return State::Done { turn_id, at };
        }
        let Some(Turn { id, phase }) = self.latest().turn else {
            return State::NoTurns;
        };
        let attention = |reason| Attention {
            turn_id: id,
            reason,
        };
        match phase {
            Phase::Running(None) => State::Working(Work::Running),
            Phase::Running(Some(need)) => State::NeedsYou(need),
            Phase::Abandoned => State::CutOff(attention(Stop::CutOff)),
            Phase::Interrupted(_) => State::CutOff(attention(Stop::StoppedByYou)),
            Phase::Failed(_) => State::Finished(attention(Stop::Failed)),
            Phase::UsageLimited => State::CutOff(attention(Stop::UsageLimited)),
            Phase::Completed(_) => match self.latest().goal {
                _ if self.next_change(now).is_some() => State::Working(Work::WaitingForGoalTurn),
                Some(GoalSnapshot {
                    status: Goal::Active,
                    ..
                }) => State::Finished(attention(Stop::GoalStalled)),
                _ => State::Finished(attention(Stop::Finished)),
            },
        }
    }

    /// First future time when the view can change without a new observation.
    pub fn next_change(&self, now: Time) -> Option<Time> {
        if let Some((_, at)) = self.done {
            return Some(at.saturating_add(RECENT)).filter(|&at| at > now);
        }
        let Snapshot {
            turn:
                Some(Turn {
                    phase: Phase::Completed(end),
                    ..
                }),
            goal:
                Some(GoalSnapshot {
                    status: Goal::Active,
                    updated,
                }),
        } = self.latest()
        else {
            return None;
        };
        Some(end.max(updated).saturating_add(GOAL_GAP)).filter(|&at| at > now)
    }

    pub fn view(&self, now: Time) -> View {
        let state = self.state(now);
        let section = match state {
            State::NoTurns | State::Settled => None,
            State::Working(_) => Some(Section::Working),
            State::NeedsYou(_) | State::Finished(_) => Some(Section::YourTurn),
            State::CutOff(_) => Some(Section::Interrupted),
            State::Done { .. } => self.next_change(now).map(|_| Section::Done),
        };
        View {
            state,
            section,
            goal: self.latest().goal.map(|g| g.status),
            watch: self.watch,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Work {
    Running,
    WaitingForGoalTurn,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum Need {
    Permission,
    Answer,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    NoTurns,
    Settled,
    Working(Work),
    NeedsYou(Need),
    Finished(Attention),
    CutOff(Attention),
    Done { turn_id: TurnId, at: Time },
}
impl State {
    /// A worker can still produce news even before its assignment starts a turn.
    pub fn can_progress(self, permit: bool, sleeping: bool, mail_in_flight: bool) -> bool {
        permit || matches!(self, Self::Working(_) | Self::NeedsYou(_)) || sleeping || mail_in_flight
    }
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
    pub watch: Watch,
}
impl View {
    pub fn resume_all(&self) -> bool {
        matches!(self.state,State::CutOff(a) if a.reason!=Stop::StoppedByYou)
    }
}
pub mod dashboard;
pub mod history;
pub mod team;
