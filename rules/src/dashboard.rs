//! One row per conversation after Team::settle. Core supplies presentation data.
use crate::{team::*, *};
use serde::Serialize;
use std::collections::BTreeMap;
use ts_rs::TS;

#[derive(Default)]
pub struct Details {
    pub put_away: bool,
    pub order: usize,
    pub name: String,
    pub nodes: Vec<Vec<NodeRef>>,
    pub agent: Agent,
    pub line: Option<Line>,
    pub started: Option<Time>,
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
    Working,
    #[serde(rename = "Waiting for next goal turn")]
    GoalGap,
    #[serde(rename = "Asks permission")]
    Permission,
    #[serde(rename = "Needs an answer")]
    Answer,
    Asleep,
    #[serde(rename = "Mail pending")]
    Pending,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, TS)]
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
    pub reason: Status,
    // Other open user cards, excluding any result already shown as the reason.
    pub mail: Vec<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub goal: Option<Goal>,
    #[ts(as = "Option<f64>")]
    pub since: Option<Time>,
    pub watch: Watching,
    pub action: Option<Action>,
}

fn subject(key: Cause, card: &Card) -> Party {
    match key {
        Cause::Reminder(i, _) | Cause::Wake(i, _) => Some(i),
        _ => card.from,
    }
}

fn notice(key: Cause) -> Status {
    match key {
        Cause::Message(_) => Status::Answer,
        Cause::Result(..) => Status::Earlier,
        Cause::Delivery(_) => Status::Delivery,
        Cause::GoalReview(..) => Status::GoalReview,
        Cause::Lost(_) => Status::Lost,
        _ => Status::Handoff,
    }
}

impl Team {
    pub fn dashboard(
        &self,
        now: Time,
        mut details: impl FnMut(Id) -> Details,
    ) -> Vec<Conversation> {
        use Placement::*;
        let mut inbox = BTreeMap::<Party, Vec<_>>::new();
        for (key, card) in self.inbox(None) {
            inbox
                .entry(subject(key, card))
                .or_default()
                .push((card.at, key));
        }
        let mut rows = vec![];
        let mut sections = BTreeMap::new();
        for (&i, chat) in &self.chats {
            let view = self.view(i, now);
            let turn = chat.see.latest().turn;
            let result = turn.map(|t| Cause::Result(i, t.id));
            let receipt = result.and_then(|k| self.cards.get(&k));
            let user_receipt = chat.held() || receipt.is_some_and(|c| c.holder.is_none());
            let undo = self
                .done(i)
                .filter(|(_, at)| user_receipt && now.saturating_sub(*at) < RECENT)
                .map(|_| Action::Undo);
            let mut open = inbox.remove(&Some(i)).unwrap_or_default();
            open.sort_unstable();
            let d = details(i);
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
                State::Finished(a)
                    if receipt.is_some_and(|c| c.holder.is_none() && c.closed.is_none()) =>
                {
                    open.retain(|(_, key)| Some(*key) != result);
                    (YourTurn, Status::Stop(a.reason), ended, Some(Action::Done))
                }
                _ if !open.is_empty() => {
                    let (at, key) = open.remove(0);
                    (YourTurn, notice(key), Some(at), undo)
                }
                State::Done { at, .. } if undo.is_some() && !d.put_away => {
                    (Done, Status::Done, Some(at), undo)
                }
                State::Working(Work::Running) => (Working, Status::Working, d.started, None),
                _ if self.asleep(i) => (Asleep, Status::Asleep, ended, None),
                State::Working(Work::WaitingForGoalTurn) => (Working, Status::GoalGap, ended, None),
                State::Finished(a)
                    if !d.put_away
                        && receipt.is_some_and(|c| c.holder.is_some() && c.closed.is_none()) =>
                {
                    (Member, Status::Stop(a.reason), ended, None)
                }
                _ if self.inbox(Some(i)).next().is_some() => (Working, Status::Pending, None, undo),
                State::Finished(a) if !d.put_away && view.watch != Watch::Current => {
                    (Working, Status::Stop(a.reason), ended, None)
                }
                _ => continue,
            };
            sections.insert(i, section);
            let row = Conversation {
                id: i.to_string(),
                name: d.name,
                turn: turn.map(|t| t.id.to_string()),
                pilot: chat.pilot.map(|p| p.to_string()),
                nodes: d.nodes,
                agent: d.agent,
                line: d.line,
                section,
                reason,
                mail: open.into_iter().map(|(_, key)| notice(key)).collect(),
                goal: view.goal,
                since,
                watch: match view.watch {
                    Watch::Current => Watching::Current,
                    Watch::CatchingUp => Watching::CatchingUp,
                    Watch::NotWatching { since } => Watching::Lost(since),
                },
                action: action.filter(|_| view.watch == Watch::Current),
            };
            rows.push((d.order, i, row));
        }
        // A delegated stop is context only. Omit branches with no visible pilot.
        rows.retain(|&(_, mut i, ref row)| {
            if row.section != Member {
                return true;
            }
            while sections.get(&i) == Some(&Member) {
                let Some(p) = self.chats[&i].pilot else {
                    return false;
                };
                i = p;
            }
            sections.get(&i).is_some_and(|&s| s != Done)
        });
        rows.sort_by_key(|(order, _, _)| *order);
        let mut out: Vec<_> = rows.into_iter().map(|(_, _, row)| row).collect();
        // Open cards survive deletion. Never offer a link to a missing chat.
        for (who, mut cards) in inbox {
            cards.sort_unstable();
            let (at, key) = cards.remove(0);
            out.push(Conversation {
                id: who.map_or_else(|| "rig".into(), |i| i.to_string()),
                name: who.map_or_else(|| "Rig".into(), |i| format!("Deleted conversation {i}")),
                turn: None,
                pilot: None,
                nodes: vec![],
                agent: Agent::Rig,
                line: None,
                section: YourTurn,
                reason: notice(key),
                mail: cards.into_iter().map(|(_, key)| notice(key)).collect(),
                goal: None,
                since: Some(at),
                watch: Watching::Current,
                action: None,
            });
        }
        out
    }
}
