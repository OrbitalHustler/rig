//! Core supplies all live rows and serializes mutations. Settle before commit.
use super::*;
use std::collections::BTreeMap;

pub type Id = u64;
pub type Party = Option<Id>; // None is the user.

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Chat {
    pub pilot: Party,
    pub see: Rows,
    pub wait: Option<(TurnId, Wait)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Cause {
    Message(u64),
    Result(Id, TurnId),
    Wake(Id, TurnId),
    Reminder(Id, TurnId),
    GoalReview(Id, TurnId),
    Deleted(Id),
    Delivery(u64),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    Note(String),
    Stop(Stop),
    Woke(Reason),
    Over,
    Reminder { cards: Vec<Cause>, workers: Vec<Id> },
    GoalUnclear,
    HandOff(Vec<Cause>),
    Delivery(Evidence),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    pub from: Party,
    pub holder: Party,
    pub at: Time,
    pub content: Content,
    pub closed: Option<String>,
}
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Team {
    pub chats: BTreeMap<Id, Chat>,
    pub cards: BTreeMap<Cause, Card>,
    pub paused: bool,
    pub attempts: BTreeMap<u64, Attempt>,
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Missing,
    Cycle(Id),
    NeedsConsent,
    NotHolder,
    Stale,
    Wait(Reason),
}

impl Team {
    pub fn report_to(&mut self, who: Id, pilot: Party, approved: bool) -> Result<(), Refusal> {
        let mut parent = pilot;
        while let Some(p) = parent {
            if p == who {
                return Err(Refusal::Cycle(p));
            }
            parent = self.chats.get(&p).ok_or(Refusal::Missing)?.pilot;
        }
        let chat = self.chats.get_mut(&who).ok_or(Refusal::Missing)?;
        if chat.pilot.is_some() && chat.pilot != pilot && !approved {
            return Err(Refusal::NeedsConsent);
        }
        chat.pilot = pilot;
        Ok(())
    }

    pub fn send(
        &mut self,
        id: u64,
        from: Party,
        holder: Party,
        words: String,
        now: Time,
    ) -> Result<(), Refusal> {
        for who in [from, holder].into_iter().flatten() {
            if !self.chats.contains_key(&who) {
                return Err(Refusal::Missing);
            }
        }
        self.cards.entry(Cause::Message(id)).or_insert(Card {
            from,
            holder,
            at: now,
            content: Content::Note(words),
            closed: None,
        });
        Ok(())
    }

    pub fn close(
        &mut self,
        holder: Party,
        cause: Cause,
        reason: String,
        now: Time,
    ) -> Result<(), Refusal> {
        let card = self.cards.get_mut(&cause).ok_or(Refusal::Missing)?;
        if card.holder != holder {
            return Err(Refusal::NotHolder);
        }
        if card.closed.is_some() || reason.trim().is_empty() {
            return Err(Refusal::Stale);
        }
        // Resolving a delivery explicitly disposes of its still-undelivered
        // cards with the same words. Never touch a card handed to another owner.
        let mut closing = vec![(holder, cause)];
        while let Some((owner, k)) = closing.pop() {
            let Some(c) = self.cards.get_mut(&k) else {
                continue;
            };
            if c.holder != owner || c.closed.is_some() {
                continue;
            }
            c.closed = Some(reason.clone());
            match k {
                Cause::Result(i, turn) => {
                    if let Some(chat) = self.chats.get_mut(&i) {
                        chat.see.decide(Input::Done(turn), now);
                    }
                }
                Cause::Delivery(id) => {
                    let a = &self.attempts[&id];
                    closing.extend(a.mail.iter().map(|&m| (Some(a.who), m)));
                }
                _ => (),
            }
        }
        Ok(())
    }

    pub fn inbox(&self, holder: Party) -> impl Iterator<Item = (Cause, &Card)> {
        self.cards
            .iter()
            .filter(move |(_, c)| c.holder == holder && c.closed.is_none())
            .map(|(&k, c)| (k, c))
    }

    /// Run after a fact or request and at time boundaries, including catch-up.
    pub fn settle(&mut self, now: Time) {
        let ids: Vec<_> = self.chats.keys().copied().collect();
        for who in ids {
            let chat = &self.chats[&who];
            if chat.see.watch != Watch::Current {
                continue;
            }
            let State::Finished(a) = chat.see.state(now) else {
                continue;
            };
            let key = Cause::Result(who, a.turn_id);
            if self.cards.contains_key(&key)
                || self.cards.contains_key(&Cause::Wake(who, a.turn_id))
                || self.asleep(who)
            {
                continue;
            }
            let pilot = chat.pilot;
            let reminder = Cause::Reminder(who, a.turn_id);
            if self
                .cards
                .get(&reminder)
                .is_some_and(|c| c.closed.is_none())
            {
                continue;
            }
            let mut listed: Vec<_> = self
                .attempts
                .values()
                .filter(|x| x.who == who && x.evidence == Evidence::Read(a.turn_id))
                .flat_map(|x| x.mail.iter().copied())
                .filter(|k| matches!(k,Cause::Reminder(i,_) if *i==who))
                .collect();
            if self.cards.contains_key(&reminder) {
                listed.push(reminder)
            }
            if listed.is_empty() && a.reason != Stop::Failed {
                let cards: Vec<_> = self.inbox(Some(who)).map(|(k, _)| k).collect();
                let workers = self.running_workers(who);
                if !cards.is_empty() || !workers.is_empty() {
                    self.cards.insert(
                        reminder,
                        Card {
                            from: None,
                            holder: Some(who),
                            at: now,
                            content: Content::Reminder { cards, workers },
                            closed: None,
                        },
                    );
                    continue;
                }
            }
            for k in listed {
                if let Some(Card {
                    content: Content::Reminder { cards, .. },
                    closed,
                    ..
                }) = self.cards.get_mut(&k)
                {
                    closed.get_or_insert("shown".into());
                    for item in cards.clone() {
                        self.transfer(item, who, pilot)
                    }
                }
            }
            self.cards.insert(
                key,
                Card {
                    from: Some(who),
                    holder: pilot,
                    at: now,
                    content: Content::Stop(a.reason),
                    closed: None,
                },
            );
        }
        for card in self.cards.values().filter(|c| c.closed.is_none()) {
            if let Some(holder) = card.holder
                && let Some(c) = self.chats.get_mut(&holder)
                && c.held()
            {
                c.see.done = None;
            }
        }
        self.refresh_waits(now);
    }

    fn transfer(&mut self, k: Cause, who: Id, parent: Party) {
        if let Some(card) = self.cards.get_mut(&k)
            && card.holder == Some(who)
            && card.closed.is_none()
        {
            card.holder = if let Some(p) = parent
                && parent == card.from
            {
                self.chats[&p].pilot
            } else {
                parent
            };
        }
    }

    pub fn resume_all(&self, now: Time) -> impl Iterator<Item = Id> {
        self.chats.iter().filter_map(move |(&i, c)| {
            (c.see.watch == Watch::Current && c.see.view(now).resume_all()).then_some(i)
        })
    }

    pub fn done_interruption(&mut self, who: Id, turn: TurnId, now: Time) -> Result<(), Refusal> {
        let chat = self.chats.get_mut(&who).ok_or(Refusal::Missing)?;
        if !chat.held() || chat.see.latest.turn.map(|t| t.id) != Some(turn) {
            return Err(Refusal::Stale);
        }
        chat.see.decide(Input::Done(turn), now);
        let pilot = chat.pilot;
        let held: Vec<_> = self.inbox(Some(who)).map(|(k, _)| k).collect();
        for cause in held {
            self.close(Some(who), cause, "it is over".into(), now)?;
        }
        if pilot.is_some() {
            self.cards.entry(Cause::Result(who, turn)).or_insert(Card {
                from: Some(who),
                holder: pilot,
                at: now,
                content: Content::Over,
                closed: None,
            });
        }
        Ok(())
    }

    pub fn delete(&mut self, who: Id, now: Time) -> Result<(), Refusal> {
        let parent = self.chats.remove(&who).ok_or(Refusal::Missing)?.pilot;
        for chat in self.chats.values_mut() {
            if chat.pilot == Some(who) {
                chat.pilot = parent;
            }
        }
        let mut parked = vec![];
        for (&key, card) in &mut self.cards {
            if card.holder != Some(who) {
                continue;
            }
            if card.closed.is_some() {
                if matches!(key, Cause::Result(..)) {
                    parked.push(key);
                }
            } else {
                card.holder = if let Some(p) = parent
                    && parent == card.from
                {
                    self.chats[&p].pilot
                } else {
                    parent
                };
            }
        }
        if !parked.is_empty() {
            self.cards.insert(
                Cause::Deleted(who),
                Card {
                    from: Some(who),
                    holder: parent,
                    at: now,
                    content: Content::HandOff(parked),
                    closed: None,
                },
            );
        }
        Ok(())
    }

    pub fn wake(&self, who: Id, now: Time) -> Vec<Cause> {
        self.due(who, now).map_or_else(Vec::new, |a| a.mail)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Wait {
    /// Latest result the caller has already seen for each target.
    pub targets: BTreeMap<Id, Option<TurnId>>,
    pub request: Option<Cause>,
    pub until: Option<Time>,
    pub paused: Option<GoalSnapshot>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Reason {
    Deadline,
    Mail(Cause),
    Result(Id, TurnId),
    Closed(Cause),
    Stopped(Id),
    Over(Id),
    DeadEnd(Id),
    Cycle(Id),
}

impl Team {
    pub fn wait(&mut self, who: Id, turn: TurnId, wait: Wait, now: Time) -> Result<(), Refusal> {
        let chat = self.chats.get_mut(&who).ok_or(Refusal::Missing)?;
        if !matches!(chat.see.latest.turn,Some(Turn{id,phase:Phase::Running(_)}) if id==turn)
            || chat.wait.is_some()
        {
            return Err(Refusal::Stale);
        }
        chat.wait = Some((turn, wait));
        if let Some(reason) = self.reason(who, now, true) {
            self.chats.get_mut(&who).unwrap().wait = None;
            return Err(Refusal::Wait(reason));
        }
        Ok(())
    }

    pub fn asleep(&self, who: Id) -> bool {
        let chat = &self.chats[&who];
        matches!((chat.wait.as_ref(),chat.see.latest.turn),(Some((turn,_)),Some(Turn{id,phase:Phase::Completed(_)})) if *turn==id && !self.cards.contains_key(&Cause::Wake(who,id)))
    }

    fn reason(&self, who: Id, now: Time, new: bool) -> Option<Reason> {
        let (_, w) = self.chats[&who].wait.as_ref()?;
        if w.until.is_some_and(|end| end <= now) {
            return Some(Reason::Deadline);
        }
        if let Some((k, _)) = self.inbox(Some(who)).find(|(k, _)| !self.read(who, *k)) {
            return Some(Reason::Mail(k));
        }
        if w == &Wait::default() {
            return Some(Reason::DeadEnd(who));
        }
        if let Some(k) = w.request {
            let Some(card) = self.cards.get(&k) else {
                return Some(Reason::DeadEnd(who));
            };
            if card.closed.is_some() {
                return Some(Reason::Closed(k));
            }
            if let Some(i) = card.holder
                && new
                && self.chats[&i].user_stopped()
            {
                return Some(Reason::Stopped(i));
            }
        }
        for (&target, &observed) in &w.targets {
            let Some(c) = self.chats.get(&target) else {
                return Some(Reason::DeadEnd(target));
            };
            if c.held() && c.see.done.is_some() {
                return Some(Reason::Over(target));
            }
            match c.see.state(now) {
                State::CutOff(a) if new && a.reason == Stop::StoppedByYou => {
                    return Some(Reason::Stopped(target));
                }
                State::Finished(a)
                    if self.cards.contains_key(&Cause::Result(target, a.turn_id)) =>
                {
                    if Some(a.turn_id) != observed {
                        return Some(Reason::Result(target, a.turn_id));
                    }
                    return Some(Reason::DeadEnd(target));
                }
                State::NoTurns | State::Done { .. }
                    if self.inbox(Some(target)).next().is_none() =>
                {
                    return Some(Reason::DeadEnd(target));
                }
                _ => (),
            }
        }
        // Other waits settle independently. Follow their edges only for cycles.
        let mut stack = vec![who];
        let mut seen = std::collections::BTreeSet::new();
        while let Some(i) = stack.pop() {
            if !seen.insert(i) {
                continue;
            }
            let Some((_, wait)) = self.chats.get(&i).and_then(|c| c.wait.as_ref()) else {
                continue;
            };
            let holder = wait.request.and_then(|k| self.cards.get(&k)?.holder);
            for next in wait.targets.keys().copied().chain(holder) {
                if next == who {
                    return Some(Reason::Cycle(who));
                }
                stack.push(next);
            }
        }
        None
    }

    fn refresh_waits(&mut self, now: Time) {
        let waiting: Vec<_> = self
            .chats
            .iter()
            .filter_map(|(&i, c)| c.wait.as_ref().map(|(turn, _)| (i, *turn)))
            .collect();
        for (i, turn) in waiting {
            let chat = &self.chats[&i];
            if !matches!(chat.see.latest.turn,Some(Turn{id,phase:Phase::Running(_)|Phase::Completed(_)}) if id==turn)
            {
                self.chats.get_mut(&i).unwrap().wait = None;
                continue;
            }
            let key = Cause::Wake(i, turn);
            if !self.cards.contains_key(&key) {
                let Some(reason) = self.reason(i, now, false) else {
                    continue;
                };
                self.cards.insert(
                    Cause::Wake(i, turn),
                    Card {
                        from: None,
                        holder: Some(i),
                        at: now,
                        content: Content::Woke(reason),
                        closed: None,
                    },
                );
            }
            let goal = chat.see.latest.goal;
            let proof = chat.wait.as_ref().unwrap().1.paused;
            if goal.is_some_and(|g| g.status == Goal::Paused) {
                if goal == proof {
                    continue;
                }
                self.cards
                    .entry(Cause::GoalReview(i, turn))
                    .or_insert(Card {
                        from: Some(i),
                        holder: None,
                        at: now,
                        content: Content::GoalUnclear,
                        closed: None,
                    });
            }
            self.chats.get_mut(&i).unwrap().wait = None;
        }
    }
}

impl Chat {
    pub fn user_stopped(&self) -> bool {
        matches!(
            self.see.latest.turn.map(|t| t.phase),
            Some(Phase::Interrupted(_))
        )
    }
    pub fn held(&self) -> bool {
        matches!(
            self.see.latest.turn.map(|t| t.phase),
            Some(Phase::Interrupted(_) | Phase::Abandoned | Phase::UsageLimited)
        )
    }
}

mod dispatch;
pub use dispatch::*;
