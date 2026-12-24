//! Core supplies the facts for one conversation at a time.
use crate::{team::*, *};
use serde::Serialize;
use ts_rs::TS;

#[derive(Default)]
pub struct Details {
    /// Last committed per-conversation history ID, supplied by Core.
    pub history: u64,
    /// The current pilot can differ from the recipient of this ending.
    pub pilot: Party,
    pub reported: bool,
    pub pending_mail: usize,
    pub starting: bool,
    pub personal: Option<Status>,
    pub leads_request: bool,
    pub put_away: bool,
    pub order: usize,
    pub name: String,
    pub nodes: Vec<Vec<NodeRef>>,
    pub agent: Agent,
    pub line: Option<Line>,
    pub started: Option<Time>,
    pub last_activity: Option<Time>,
    /// A timer alone also puts a conversation to sleep.
    pub waiting_for: Option<Vec<String>>,
}

#[derive(Serialize, TS)]
pub struct NodeRef {
    pub id: String,
    pub name: String,
}

#[derive(Default, Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Agent {
    #[default]
    Codex,
    Claude,
    Rig,
}

#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Line {
    Reply {
        text: String,
    },
    Task {
        text: String,
        #[serde(rename = "askedBy", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        asked_by: Option<String>,
    },
    Goal {
        text: String,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
pub enum Placement {
    #[serde(rename = "Your turn")]
    YourTurn,
    Interrupted,
    Working,
    Asleep,
    Member,
    #[serde(rename = "Done recently")]
    Done,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
pub enum Status {
    Starting,
    #[serde(rename = "Launch unconfirmed")]
    Launch,
    #[serde(rename = "Cannot start delivery. Rig will retry")]
    StartRetry,
    Working,
    #[serde(rename = "Waiting for next goal turn")]
    GoalGap,
    #[serde(rename = "Asks permission")]
    Permission,
    #[serde(rename = "Needs an answer")]
    Answer,
    Asleep,
    #[serde(rename = "Messages waiting")]
    Pending,
    #[serde(rename = "Message for you")]
    Message,
    #[serde(rename = "Change pilot")]
    Pilot,
    Done,
    #[serde(rename = "Earlier result")]
    Earlier,
    #[serde(rename = "Check delivery")]
    Delivery,
    #[serde(rename = "Check paused goal")]
    GoalReview,
    #[serde(rename = "Rig lost track of this one")]
    Lost,
    #[serde(rename = "Handed over")]
    Handoff,
    #[serde(untagged)]
    Stop(Stop),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS, serde::Deserialize)]
pub enum Action {
    Done,
    Undo,
}

#[derive(Serialize, TS)]
pub enum Watching {
    #[serde(rename = "current")]
    Current,
    #[serde(rename = "catching up")]
    CatchingUp,
    #[serde(untagged)]
    Lost(#[ts(type = "number")] Time),
}

/// The marker describes the turn even when an open card changes placement.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
pub enum Activity {
    Working,
    Asleep,
    Waiting,
    Finished,
    Interrupted,
    Done,
    Idle,
}

#[derive(Serialize, TS)]
pub struct Conversation {
    pub id: String,
    pub name: String,
    pub turn: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pilot: Option<String>,
    pub nodes: Vec<Vec<NodeRef>>,
    pub agent: Agent,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<Line>,
    pub section: Placement,
    pub activity: Activity,
    pub reason: Status,
    pub questions: usize,
    pub watches: Vec<String>,
    // Other open user cards, excluding any result already shown as the reason.
    pub mail: Vec<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub waiting: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub goal: Option<Goal>,
    #[ts(as = "Option<f64>")]
    pub since: Option<Time>,
    pub watch: Watching,
    pub action: Option<Action>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub history: Option<String>,
}

#[derive(Serialize, TS)]
pub struct Named {
    pub id: String,
    pub name: String,
}

/// Core supplies bound Codex chats in tree order, including quiet ones.
#[derive(Default, Serialize, TS)]
pub struct Dashboard {
    pub rows: Vec<Conversation>,
    pub checked: usize,
    pub total: usize,
    pub failed: Vec<Named>,
    pub terminal: Vec<Named>,
}

impl Dashboard {
    pub fn push(&mut self, i: Id, rows: &Rows, now: Time, d: Details) {
        self.total += 1;
        match rows.watch {
            Watch::Current => self.checked += 1,
            Watch::CatchingUp => (),
            Watch::NotWatching { .. } => self.failed.push(Named {
                id: i.to_string(),
                name: d.name.clone(),
            }),
        }
        if let Some(row) = rows.dashboard(i, now, d) {
            self.rows.push(row);
        }
    }
}

/// Core resolves the Rig number and loads the latest history ID in the write transaction.
pub struct Click {
    pub turn: TurnId,
    pub history: u64,
    pub action: Action,
}

impl Rows {
    pub fn act(
        &mut self,
        who: Id,
        history: u64,
        click: Click,
        now: Time,
    ) -> Result<Change, Refusal> {
        if self.watch != Watch::Current || history != click.history {
            return Err(Refusal::Stale);
        }
        let turn = click.turn;
        match click.action {
            Action::Done if self.decide(Input::Done(turn), now) == Reply::Changed => {
                Ok(Change::Done {
                    who,
                    turn,
                    by: None,
                })
            }
            Action::Undo
                if self
                    .done
                    .is_some_and(|(id, at)| id == turn && now.saturating_sub(at) < RECENT) =>
            {
                self.done = None;
                Ok(Change::Undone(who, turn))
            }
            _ => Err(Refusal::Stale),
        }
    }

    pub fn dashboard(&self, i: Id, now: Time, d: Details) -> Option<Conversation> {
        let view = self.view(now);
        let asleep = d.waiting_for.is_some();
        let pending = d.pending_mail > 0;
        let undo = (view.section == Some(Section::Done)).then_some(Action::Undo);
        use Placement::*;
        let turn = self.latest().turn;
        let ended = match turn.map(|t| t.phase) {
            Some(Phase::Completed(at) | Phase::Failed(at) | Phase::Interrupted(at)) => Some(at),
            _ => None,
        };
        let (section, reason, since, action) = match view.state {
            State::NeedsYou(need) => (
                YourTurn,
                match need {
                    Need::Permission => Status::Permission,
                    Need::Answer => Status::Answer,
                },
                None,
                None,
            ),
            State::CutOff(a) => (
                Interrupted,
                Status::Stop(a.reason),
                ended,
                Some(Action::Done),
            ),
            State::Finished(a) if !asleep && !d.reported => {
                (YourTurn, Status::Stop(a.reason), ended, Some(Action::Done))
            }
            // Done settles the interruption. New work still needs the person
            // to resume the conversation, even after the Undo window closes.
            _ if pending && self.held() => (Interrupted, Status::Pending, None, undo),
            _ if let Some(request) = d.personal => (YourTurn, request, None, undo),
            State::Done { .. } if pending => (Working, Status::Pending, None, undo),
            _ if d.leads_request && undo.is_some() => (Member, Status::Done, ended, undo),
            State::Done { at, .. } if undo.is_some() && !d.put_away => {
                (Done, Status::Done, Some(at), undo)
            }
            State::Working(Work::Running) => (Working, Status::Working, d.started, None),
            _ if asleep => (Asleep, Status::Asleep, ended, None),
            State::Working(Work::WaitingForGoalTurn) => (Working, Status::GoalGap, ended, None),
            State::Finished(a) if !d.put_away && d.reported => {
                (Member, Status::Stop(a.reason), ended, None)
            }
            State::NoTurns if d.starting => (Working, Status::Starting, None, None),
            _ if pending => (Working, Status::Pending, None, undo),
            State::Finished(a) if !d.put_away && view.watch != Watch::Current => {
                (Working, Status::Stop(a.reason), ended, None)
            }
            _ if d.leads_request => (Member, Status::Earlier, None, None),
            _ => return None,
        };
        let section = if d.personal.is_some() {
            YourTurn
        } else {
            section
        };

        let action = action.filter(|_| view.watch == Watch::Current);
        Some(Conversation {
            id: i.to_string(),
            name: d.name,
            turn: turn.map(|t| t.id.to_string()),
            pilot: d.pilot.map(|p| p.to_string()),
            nodes: d.nodes,
            agent: d.agent,
            line: d.line,
            section,
            activity: match view.state {
                State::NeedsYou(_) => Activity::Waiting,
                State::CutOff(_) => Activity::Interrupted,
                State::Working(_) => Activity::Working,
                _ if asleep => Activity::Asleep,
                State::Finished(_) => Activity::Finished,
                State::Done { .. } => Activity::Done,
                State::NoTurns if d.starting => Activity::Working,
                _ => Activity::Idle,
            },
            questions: 0,
            watches: d.waiting_for.unwrap_or_default(),
            reason,
            waiting: pending.then_some(d.pending_mail),
            mail: (pending && reason != Status::Pending)
                .then_some(Status::Pending)
                .into_iter()
                .collect(),
            goal: view.goal,
            since: d.last_activity.or(since),
            watch: match view.watch {
                Watch::Current => Watching::Current,
                Watch::CatchingUp => Watching::CatchingUp,
                Watch::NotWatching { since } => Watching::Lost(since),
            },
            history: action.map(|_| d.history.to_string()),
            action,
        })
    }
}

/// Team order, also used when several conversations share a node.
pub const URGENCY: [Placement; 5] = [
    Placement::YourTurn,
    Placement::Interrupted,
    Placement::Working,
    Placement::Asleep,
    Placement::Done,
];
pub const ATTENTION: [Placement; 2] = [Placement::YourTurn, Placement::Interrupted];

#[derive(Serialize, TS)]
pub struct Node {
    pub id: String,
    pub name: String,
    pub parent: Option<String>,
    pub tasks: usize,
}

#[derive(Serialize, TS)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub agent: Agent,
    pub section: Placement,
    pub activity: Activity,
    pub reason: Status,
    pub questions: usize,
    pub nodes: Vec<String>,
}

#[derive(Serialize, TS)]
pub struct Nodes {
    pub tree: Vec<Node>,
    pub people: Vec<Person>,
}
