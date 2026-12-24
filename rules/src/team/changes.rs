use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Observe(Id, Input),
    Close(Party, Cause, String),
    Undo(Id, TurnId),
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

impl Team {
    /// Serialize with other team requests. Core stores the event with returned facts.
    pub fn decide(&mut self, event: Event, now: Time) -> Result<Vec<Change>, Refusal> {
        let mut changes = vec![];
        let before: BTreeMap<_, _> = self.chats.keys().map(|&i| (i, self.done(i))).collect();
        let mut by = None;
        let receipt = matches!(event, Event::Observe(_, Input::Done(_)) | Event::Close(..));
        match event {
            Event::Observe(i, Input::Done(turn)) => {
                let chat = self.chats.get(&i).ok_or(Refusal::Missing)?;
                if self.done(i).is_some_and(|(t, _)| t == turn)
                    && !(chat.held() && self.inbox(Some(i)).next().is_some())
                {
                    return Ok(changes);
                }
                if chat.held() {
                    self.done_interruption(i, turn, now)?;
                } else {
                    self.close(None, Cause::Result(i, turn), "done".into(), now)?;
                }
            }
            Event::Observe(i, input) => {
                let chat = self.chats.get_mut(&i).ok_or(Refusal::Missing)?;
                changes = chat.see.observe(i, input, now).1;
            }
            Event::Close(holder, key, words) => {
                by = holder;
                self.close(holder, key, words, now)?;
            }
            Event::Undo(i, turn) => {
                let Some((t, at)) = self.done(i) else {
                    return Err(Refusal::Stale);
                };
                if t != turn || now.saturating_sub(at) >= RECENT {
                    return Err(Refusal::Stale);
                }
                if !self.chats[&i].held() {
                    let result = self
                        .cards
                        .get_mut(&Cause::Result(i, t))
                        .ok_or(Refusal::Missing)?;
                    if result.holder.is_some() {
                        return Err(Refusal::NotHolder);
                    }
                    result.closed = None;
                } else {
                    self.chats.get_mut(&i).unwrap().see.done = None;
                }
                changes.push(Change::Undone(i, t));
                return Ok(changes);
            }
        }
        for (&who, old) in &before {
            if receipt
                && let Some((turn, _)) = self.done(who)
                && *old != self.done(who)
            {
                changes.push(Change::Done { who, turn, by });
            }
        }
        self.settle(now);
        Ok(changes)
    }
}
