//! Core supplies all live rows and serializes mutations. Settle before commit.
use super::*;
use std::collections::BTreeMap;

pub type Id = u64;
pub type Party = Option<Id>; // None is the user.

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Chat {
    pub pilot: Party,
    pub see: Rows,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Cause {
    Message(u64),
    Result(Id, TurnId),
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    Note(String),
    Stop(Stop),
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
}
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    Missing,
    Cycle(Id),
    NeedsConsent,
    NotHolder,
    Stale,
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
        card.closed = Some(reason);
        if let Cause::Result(who, turn) = cause
            && let Some(chat) = self.chats.get_mut(&who)
        {
            chat.see.decide(Input::Done(turn), now);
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
        for (&who, chat) in &self.chats {
            if chat.see.watch != Watch::Current {
                continue;
            }
            if let State::Finished(a) = chat.see.state(now) {
                self.cards
                    .entry(Cause::Result(who, a.turn_id))
                    .or_insert(Card {
                        from: Some(who),
                        holder: chat.pilot,
                        at: now,
                        content: Content::Stop(a.reason),
                        closed: None,
                    });
            }
        }
    }

    pub fn wake(&self, who: Id, now: Time) -> Vec<Cause> {
        let chat = &self.chats[&who];
        if chat.see.watch != Watch::Current
            || matches!(
                chat.see.state(now),
                State::NeedsYou(_) | State::Working(_) | State::CutOff(_)
            )
        {
            return vec![];
        }
        let mut mail: Vec<_> = self.inbox(Some(who)).collect();
        mail.sort_by_key(|(_, c)| (c.from.is_some(), c.at));
        mail.into_iter().map(|(k, _)| k).collect()
    }
}
