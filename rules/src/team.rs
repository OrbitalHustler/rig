//! Core supplies all live rows and serializes mutations. Settle before commit.
use super::*;
use std::collections::{BTreeMap, BTreeSet};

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
    Lost(Id),
    Delivery(u64),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    Note(String),
    Question(Question),
    Answer { question: u64, text: String },
    Stop(Stop),
    Woke(Reason),
    Reminder,
    LostTrack,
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
    pub later: Option<String>,
    pub editing: bool,
    pub closed: Option<(String, Time)>,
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

impl Team {
    pub fn report_to(&mut self, who: Id, pilot: Party, approved: bool) -> Result<(), Refusal> {
        check_pilot(who, pilot, approved, |id| {
            self.chats.get(&id).map(|c| c.pilot)
        })?;
        self.chats.get_mut(&who).ok_or(Refusal::Missing)?.pilot = pilot;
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
        self.put(Cause::Message(id), from, holder, Content::Note(words), now);
        Ok(())
    }

    fn put(&mut self, key: Cause, from: Party, holder: Party, content: Content, at: Time) {
        self.cards.entry(key).or_insert(Card {
            from,
            holder,
            at,
            content,
            closed: None,
            later: None,
            editing: false,
        });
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
        if card.editing || card.closed.is_some() || reason.trim().is_empty() {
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
            c.closed = Some((reason.clone(), now));
            if let Cause::Delivery(id) = k {
                let a = &self.attempts[&id];
                closing.extend(
                    a.mail
                        .iter()
                        .filter(|&&m| !self.read(a.who, m))
                        .map(|&m| (Some(a.who), m)),
                );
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

    /// Both reminders and results name live work, never a copied inbox.
    pub fn leftovers(&self, i: Id) -> (Vec<Cause>, Vec<Id>) {
        let open = self
            .inbox(Some(i))
            .filter_map(|(k, c)| (!c.editing && !matches!(k, Cause::Reminder(..))).then_some(k))
            .collect();
        (open, self.running_workers(i))
    }

    /// Interruptions have no result card. Every other receipt is the
    /// closure of the latest result, including after a history revert.
    pub fn done(&self, i: Id) -> Option<(TurnId, Time)> {
        let chat = self.chats.get(&i)?;
        if chat.held() {
            return chat.see.done;
        }
        let t = chat.see.latest().turn?.id;
        self.cards
            .get(&Cause::Result(i, t))?
            .closed
            .as_ref()
            .map(|(_, at)| (t, *at))
    }

    pub fn view(&self, i: Id, now: Time) -> View {
        let mut rows = self.chats[&i].see.clone();
        let mail = self.inbox(Some(i)).next().is_some();
        rows.done = self.done(i).filter(|_| !mail);
        // Fresh mail needs a human before dispatch to a stopped conversation.
        if mail && self.chats[&i].held() {
            rows.baseline = None;
        }
        rows.view(now)
    }

    pub fn settle(&mut self, now: Time) {
        for i in self.chats.keys().copied().collect::<Vec<_>>() {
            let c = &self.chats[&i];
            if c.see.watch == Watch::Current
                && let State::Finished(a) = c.see.state(now)
            {
                self.finish(i, a, now);
            }
        }
        self.refresh_waits(now);
        self.check_exits(now);
    }

    fn finish(&mut self, i: Id, a: Attention, now: Time) {
        let t = a.turn_id;
        let result = Cause::Result(i, t);
        if self.cards.contains_key(&result) {
            return;
        }
        let wake = Cause::Wake(i, t);
        if self.asleep(i) || (self.open(wake) && !self.read(i, wake)) {
            return;
        }
        let mine = |k: &Cause| matches!(k,Cause::Reminder(owner,_) if *owner==i);
        let checked = self
            .attempts
            .values()
            .any(|x| x.who == i && x.evidence == Evidence::Read(t) && x.mail.iter().any(mine));
        if !checked && a.reason != Stop::Failed {
            // An outstanding reminder may have caused this very turn.
            if self.inbox(Some(i)).any(|(k, _)| mine(&k)) {
                return;
            }
            let reminder = Cause::Reminder(i, t);
            let (cards, workers) = self.leftovers(i);
            if !self.cards.contains_key(&reminder) && (!cards.is_empty() || !workers.is_empty()) {
                self.put(reminder, None, Some(i), Content::Reminder, now);
                return;
            }
        }
        // The receipt can arrive after the candidate reminder. The stop
        // supersedes only that reminder, never the rest of the inbox.
        if let Some(card) = self.cards.get_mut(&Cause::Reminder(i, t)) {
            card.closed.get_or_insert(("already checked".into(), now));
        }
        let owner = self.chats[&i].pilot;
        self.put(result, Some(i), owner, Content::Stop(a.reason), now);
    }

    fn open(&self, k: Cause) -> bool {
        self.cards.get(&k).is_some_and(|c| c.closed.is_none())
    }

    /// Start only at real exits. A cycle cannot make itself reachable.
    fn check_exits(&mut self, now: Time) {
        let mut live = BTreeSet::new();
        loop {
            let before = live.len();
            for (&i, c) in &self.chats {
                if live.contains(&i) {
                    continue;
                }
                let exit = |k| {
                    self.cards.get(&k).is_some_and(|x| {
                        x.closed.is_none() && x.holder.is_none_or(|h| live.contains(&h))
                    })
                };
                let covered = match c.see.state(now) {
                    State::Finished(a) => {
                        self.done(i).is_some() || exit(Cause::Result(i, a.turn_id))
                    }
                    State::NoTurns | State::Settled => self.inbox(Some(i)).next().is_none(),
                    _ => true, // running, user attention, or explicitly settled
                };
                let wait = c.wait.as_ref().is_some_and(|(_, w)| {
                    w.until.is_some_and(|t| t > now)
                        || w.request.is_some_and(exit)
                        || w.targets.keys().any(|j| live.contains(j))
                });
                let sending = self.attempts.iter().any(|(&k, x)| {
                    x.who == i && (x.evidence == Evidence::Pending || exit(Cause::Delivery(k)))
                });
                if covered || wait || sending || self.unsent(i).next().is_some() {
                    live.insert(i);
                }
            }
            if live.len() == before {
                break;
            }
        }
        for i in self.chats.keys().copied().collect::<Vec<_>>() {
            if !live.contains(&i) && self.chats[&i].see.watch == Watch::Current {
                self.put(Cause::Lost(i), Some(i), None, Content::LostTrack, now);
                self.cards.get_mut(&Cause::Lost(i)).unwrap().closed = None;
            }
        }
    }

    pub fn resume_all(&self, now: Time) -> impl Iterator<Item = Id> {
        self.chats.iter().filter_map(move |(&i, c)| {
            (c.see.watch == Watch::Current && self.view(i, now).resume_all()).then_some(i)
        })
    }

    fn done_interruption(&mut self, who: Id, turn: TurnId, now: Time) -> Result<(), Refusal> {
        if !matches!(self.view(who, now).state, State::CutOff(a) if a.turn_id == turn) {
            return Err(Refusal::Stale);
        }
        let rows = &mut self.chats.get_mut(&who).unwrap().see;
        if rows.baseline == Some(turn) {
            rows.baseline = None;
        }
        rows.decide(Input::Done(turn), now);
        let held: Vec<_> = self.inbox(Some(who)).map(|(k, _)| k).collect();
        for cause in held {
            self.cards.get_mut(&cause).unwrap().editing = false;
            self.close(Some(who), cause, "it is over".into(), now)?;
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
            card.editing = false;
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
            let handoff = Content::HandOff(parked);
            self.put(Cause::Deleted(who), Some(who), parent, handoff, now);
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
        if !matches!(chat.see.latest().turn,Some(Turn{id,phase:Phase::Running(_)}) if id==turn)
            || chat.wait.as_ref().is_some_and(|(old, _)| *old != turn)
        {
            return Err(Refusal::Stale);
        }
        let prior = chat.wait.replace((turn, wait));
        if let Some(reason) = self.reason(who, now, true) {
            self.chats.get_mut(&who).unwrap().wait = prior;
            return Err(Refusal::Wait(reason));
        }
        Ok(())
    }

    pub fn asleep(&self, who: Id) -> bool {
        let chat = &self.chats[&who];
        matches!((chat.wait.as_ref(),chat.see.latest().turn),(Some((turn,_)),Some(Turn{id,phase:Phase::Completed(_)})) if *turn==id && !self.cards.contains_key(&Cause::Wake(who,id)))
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
        let mut targets = w.targets.clone();
        if let Some(k) = w.request {
            let Some(card) = self.cards.get(&k) else {
                return Some(Reason::DeadEnd(who));
            };
            if card.closed.is_some() {
                return Some(Reason::Closed(k));
            }
            if let Some(i) = card.holder {
                if new && self.chats[&i].user_stopped() {
                    return Some(Reason::Stopped(i));
                }
                if self.read(i, k) {
                    targets.insert(i, None);
                }
            }
        }
        for (i, seen) in targets {
            let Some(c) = self.chats.get(&i) else {
                return Some(Reason::DeadEnd(i));
            };
            if new && c.user_stopped() {
                return Some(Reason::Stopped(i));
            }
            if let Some((t, _)) = self.done(i) {
                if c.held() {
                    return Some(Reason::Over(i));
                }
                if w.request.is_some() {
                    return Some(Reason::Result(i, t));
                }
                if self.unsent(i).next().is_none() {
                    return Some(Reason::DeadEnd(i));
                }
            }
            match c.see.state(now) {
                State::Finished(a) if self.open(Cause::Result(i, a.turn_id)) => {
                    if seen != Some(a.turn_id) {
                        return Some(Reason::Result(i, a.turn_id));
                    }
                    return Some(Reason::DeadEnd(i));
                }
                State::NoTurns | State::Settled | State::Done { .. }
                    if self.unsent(i).next().is_none() =>
                {
                    return Some(Reason::DeadEnd(i));
                }
                _ => (),
            }
        }
        wait_cycle(who, |i| {
            self.chats
                .get(&i)
                .and_then(|c| c.wait.as_ref())
                .into_iter()
                .flat_map(|(_, wait)| {
                    let holder = wait.request.and_then(|k| self.cards.get(&k)?.holder);
                    wait.targets.keys().copied().chain(holder)
                })
        })
        .then_some(Reason::Cycle(who))
    }

    fn refresh_waits(&mut self, now: Time) {
        let waiting: Vec<_> = self
            .chats
            .iter()
            .filter_map(|(&i, c)| c.wait.as_ref().map(|(turn, _)| (i, *turn)))
            .collect();
        for (i, turn) in waiting {
            let latest = self.chats[&i].see.latest();
            let valid = matches!(latest.turn,Some(Turn{id,phase:Phase::Running(_)|Phase::Completed(_)}) if id==turn);
            let key = Cause::Wake(i, turn);
            if valid && !self.cards.contains_key(&key) {
                let Some(reason) = self.reason(i, now, false) else {
                    continue;
                };
                self.put(key, None, Some(i), Content::Woke(reason), now);
            }
            self.chats.get_mut(&i).unwrap().wait = None;
        }
    }
}

impl Chat {
    pub fn user_stopped(&self) -> bool {
        self.see.user_stopped()
    }
    pub fn held(&self) -> bool {
        self.see.held()
    }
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

mod questions;
pub use questions::*;
mod dispatch;
pub use dispatch::*;

mod changes;
pub use changes::*;
