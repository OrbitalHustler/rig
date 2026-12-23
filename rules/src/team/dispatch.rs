use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Evidence {
    Pending,
    Unknown,
    Queued,
    Refused,
    Read(TurnId),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attempt {
    pub who: Id,
    pub mail: Vec<Cause>,
    pub evidence: Evidence,
}

impl Team {
    pub fn read(&self, who: Id, k: Cause) -> bool {
        self.attempts
            .values()
            .any(|a| a.who == who && a.mail.contains(&k) && matches!(a.evidence, Evidence::Read(_)))
    }

    pub(super) fn running_workers(&self, who: Id) -> Vec<Id> {
        self.chats
            .iter()
            .filter_map(|(&i, c)| {
                (c.pilot == Some(who)
                    && matches!(
                        c.see.latest().turn.map(|t| t.phase),
                        Some(Phase::Running(_))
                    ))
                .then_some(i)
            })
            .collect()
    }

    pub(super) fn unsent(&self, who: Id) -> impl Iterator<Item = (Cause, &Card)> {
        self.inbox(Some(who)).filter(move |(k, _)| {
            !self
                .attempts
                .values()
                .any(|a| a.who == who && a.mail.contains(k))
        })
    }

    fn eligible(&self, who: Id) -> Option<&Chat> {
        let c = self.chats.get(&who)?;
        (!self.paused && !c.held() && self.chats.values().all(|x| x.see.watch == Watch::Current))
            .then_some(c)
    }

    /// Preview only. Core commits claim() before it sends anything.
    pub fn due(&self, who: Id, now: Time) -> Option<Attempt> {
        let chat = self.eligible(who)?;
        if self.goal_action(who).is_some()
            || matches!(chat.see.state(now), State::Working(_) | State::NeedsYou(_))
            || self
                .attempts
                .values()
                .any(|a| a.who == who && a.evidence == Evidence::Pending)
        {
            return None;
        }
        let mut mail: Vec<_> = self.unsent(who).collect();
        mail.sort_by_key(|(_, c)| (c.from.is_some(), c.at));
        (!mail.is_empty()).then(|| Attempt {
            who,
            mail: mail.into_iter().map(|(k, _)| k).collect(),
            evidence: Evidence::Pending,
        })
    }

    pub fn goal_action(&self, who: Id) -> Option<GoalAction> {
        let chat = self.eligible(who)?;
        let (turn, wait) = chat.wait.as_ref()?;
        let goal = chat.see.latest().goal?;
        if self.cards.contains_key(&Cause::Wake(who, *turn)) {
            (wait.paused == Some(goal) && goal.status == Goal::Paused).then_some(GoalAction::Start)
        } else {
            (goal.status == Goal::Active).then_some(GoalAction::Pause)
        }
    }

    pub fn claim(&mut self, id: u64, who: Id, now: Time) -> Option<&Attempt> {
        if self.attempts.contains_key(&id) {
            return None;
        }
        let next = self.due(who, now)?;
        self.attempts.insert(id, next);
        self.attempts.get(&id)
    }

    /// On recovery reconcile every Pending attempt against history and queue.
    pub fn outcome(&mut self, id: u64, evidence: Evidence, now: Time) {
        let Some(a) = self.attempts.get_mut(&id) else {
            return;
        };
        if matches!(a.evidence, Evidence::Read(_) | Evidence::Refused)
            || evidence == Evidence::Pending
        {
            return;
        }
        let key = Cause::Delivery(id);
        let who = a.who;
        a.evidence = evidence;
        if matches!(evidence, Evidence::Read(_)) {
            for k in &a.mail {
                if matches!(k, Cause::Reminder(..))
                    && let Some(c) = self.cards.get_mut(k)
                {
                    c.closed.get_or_insert(("shown".into(), now));
                }
            }
            if let Some(card) = self.cards.get_mut(&key) {
                card.closed.get_or_insert(("confirmed".into(), now));
            }
        } else {
            let holder = if evidence == Evidence::Refused {
                self.chats.get(&who).and_then(|c| c.pilot)
            } else {
                None
            };
            self.put(key, Some(who), holder, Content::Delivery(evidence), now);
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GoalAction {
    Pause,
    Start,
}
