use super::*;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Evidence {
    Pending,
    Unknown,
    Queued,
    Refused,
    Read(TurnId),
    GoalChanged,
    Paused(GoalSnapshot),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Purpose {
    Deliver,
    LastCheck(TurnId, Vec<Id>),
    PauseGoal(TurnId),
    ResumeGoal(TurnId),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attempt {
    pub who: Id,
    pub purpose: Purpose,
    pub mail: Vec<Cause>,
    pub evidence: Evidence,
}

impl Team {
    pub fn read(&self, who: Id, k: Cause) -> bool {
        self.attempts
            .values()
            .any(|a| a.who == who && a.mail.contains(&k) && matches!(a.evidence, Evidence::Read(_)))
    }

    pub(super) fn checked(&self, who: Id, turn: TurnId) -> Option<&Attempt> {
        self.attempts.values().find(|a| {
            a.who == who
                && matches!(a.purpose, Purpose::LastCheck(..))
                && (a.evidence == Evidence::Read(turn)
                    || (a.evidence == Evidence::Refused
                        && matches!(a.purpose,Purpose::LastCheck(t,_) if t==turn)))
        })
    }

    fn running_workers(&self, who: Id) -> Vec<Id> {
        self.chats
            .iter()
            .filter_map(|(&i, c)| {
                (c.pilot == Some(who)
                    && matches!(c.see.latest.turn.map(|t| t.phase), Some(Phase::Running(_))))
                .then_some(i)
            })
            .collect()
    }

    pub(super) fn pending_stop(&self, who: Id, a: Attention) -> bool {
        if a.reason == Stop::Failed {
            return false;
        }
        if self.asleep(who) || self.cards.contains_key(&Cause::Wake(who, a.turn_id)) {
            return true;
        }
        self.checked(who, a.turn_id).is_none()
            && (self.inbox(Some(who)).next().is_some()
                || !self.running_workers(who).is_empty()
                || self.attempts.values().any(|p| {
                    p.who == who && matches!(p.purpose,Purpose::LastCheck(id,_) if id==a.turn_id)
                }))
    }

    /// Preview only. Core commits claim() before it sends anything.
    pub fn due(&self, who: Id, now: Time) -> Option<Attempt> {
        let chat = self.chats.get(&who)?;
        if self.paused || self.chats.values().any(|c| c.see.watch != Watch::Current) || chat.held()
        {
            return None;
        }
        let mut next = Attempt {
            who,
            purpose: Purpose::Deliver,
            mail: vec![],
            evidence: Evidence::Pending,
        };
        let prior = || self.attempts.values().filter(|a| a.who == who);
        if prior().any(|a| a.evidence == Evidence::Pending) {
            return None;
        }
        if let Some((turn, _)) = chat.wait.as_ref() {
            if chat.see.latest.goal?.status != Goal::Active {
                return None;
            }
            next.purpose = Purpose::PauseGoal(*turn);
            return (!prior().any(|a| a.purpose == next.purpose)).then_some(next);
        }
        // Only the turn that received this wait’s wake may continue its goal.
        if let Some(Turn {
            id,
            phase: Phase::Running(_),
        }) = chat.see.latest.turn
        {
            for pause in prior() {
                if let (Purpose::PauseGoal(turn), Evidence::Paused(goal)) =
                    (&pause.purpose, pause.evidence)
                    && chat.see.latest.goal == Some(goal)
                    && prior().any(|a| {
                        a.evidence == Evidence::Read(id)
                            && a.mail.contains(&Cause::Wake(who, *turn))
                    })
                    && !prior().any(|a| a.purpose == Purpose::ResumeGoal(*turn))
                {
                    next.purpose = Purpose::ResumeGoal(*turn);
                    return Some(next);
                }
            }
        }
        match chat.see.state(now) {
            State::Working(_) | State::NeedsYou(_) | State::CutOff(_) => return None,
            State::Finished(a)
                if !self.cards.contains_key(&Cause::Result(who, a.turn_id))
                    && !self.cards.contains_key(&Cause::Wake(who, a.turn_id))
                    && self.pending_stop(who, a)
                    && !prior()
                        .any(|p| matches!(p.purpose,Purpose::LastCheck(id,_) if id==a.turn_id)) =>
            {
                next.purpose = Purpose::LastCheck(a.turn_id, self.running_workers(who));
            }
            _ => (),
        }
        let mut mail: Vec<_> = self
            .inbox(Some(who))
            .filter(|(k, _)| {
                !prior().any(|a| a.mail.contains(k))
                    || (next.purpose != Purpose::Deliver && self.read(who, *k))
            })
            .collect();
        mail.sort_by_key(|(_, c)| (c.from.is_some(), c.at));
        next.mail = mail.into_iter().map(|(k, _)| k).collect();
        (next.purpose != Purpose::Deliver || !next.mail.is_empty()).then_some(next)
    }

    pub fn claim(&mut self, id: u64, who: Id, now: Time) -> Option<&Attempt> {
        if self.attempts.contains_key(&id) {
            return None;
        }
        let next = self.due(who, now)?;
        self.attempts.insert(id, next);
        self.attempts.get(&id)
    }

    /// Core invalidates ownership on another pause, a different goal or an observation gap.
    pub fn lost_pause(&mut self, who: Id, now: Time) {
        let lost: Vec<_> = self
            .attempts
            .iter()
            .filter_map(|(&id, a)| {
                if let Purpose::PauseGoal(turn) = a.purpose
                    && a.who == who
                    && matches!(a.evidence, Evidence::Paused(_))
                    && !self
                        .attempts
                        .values()
                        .any(|r| r.who == who && r.purpose == Purpose::ResumeGoal(turn))
                {
                    Some(id)
                } else {
                    None
                }
            })
            .collect();
        for id in lost {
            self.outcome(id, Evidence::Unknown, now);
        }
    }

    /// On recovery reconcile every Pending attempt against history and queue.
    pub fn outcome(&mut self, id: u64, evidence: Evidence, now: Time) {
        let Some(a) = self.attempts.get_mut(&id) else {
            return;
        };
        if matches!(evidence, Evidence::Paused(_)) && a.evidence != Evidence::Pending {
            return;
        }
        if matches!(
            a.evidence,
            Evidence::Read(_) | Evidence::GoalChanged | Evidence::Refused
        ) || evidence == Evidence::Pending
        {
            return;
        }
        let key = Cause::Delivery(id);
        let who = a.who;
        a.evidence = evidence;
        if let Purpose::LastCheck(turn, _) = a.purpose
            && evidence == Evidence::Refused
        {
            let mail = a.mail.clone();
            let pilot = self.chats.get(&who).and_then(|c| c.pilot);
            for k in mail {
                self.transfer(k, who, pilot)
            }
            self.cards.entry(Cause::Result(who, turn)).or_insert(Card {
                from: Some(who),
                holder: pilot,
                at: now,
                content: Content::Delivery(evidence),
                closed: None,
            });
            return;
        }
        if matches!(
            evidence,
            Evidence::Read(_) | Evidence::GoalChanged | Evidence::Paused(_)
        ) {
            if let Some(card) = self.cards.get_mut(&key) {
                card.closed.get_or_insert("confirmed".into());
            }
        } else {
            let holder = if evidence == Evidence::Refused {
                self.chats.get(&who).and_then(|c| c.pilot)
            } else {
                None
            };
            self.cards.entry(key).or_insert(Card {
                from: Some(who),
                holder,
                at: now,
                content: Content::Delivery(evidence),
                closed: None,
            });
        }
    }
}
