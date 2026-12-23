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

impl Team {
    /// Serialize with other team requests. Core stores the event with returned facts.
    pub fn decide(&mut self, event: Event, now: Time) -> Result<Vec<Change>, Refusal> {
        let mut changes = vec![];
        let before: BTreeMap<_, _> = self.chats.iter().map(|(&i, c)| (i, c.see.done)).collect();
        let mut by = None;
        match event {
            Event::Observe(i, Input::Done(turn)) => {
                let chat = self.chats.get(&i).ok_or(Refusal::Missing)?;
                if chat.see.done.is_some_and(|(t, _)| t == turn) {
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
                let old = chat.see.latest.turn;
                let held = chat.held();
                chat.see.decide(input, now);
                if let Some(turn) = chat.see.latest.turn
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
                    if let State::CutOff(a) = chat.see.state(now) {
                        changes.push(if chat.user_stopped() {
                            Change::Interrupted(i, a.turn_id)
                        } else {
                            Change::Cut(i, a)
                        });
                    }
                }
            }
            Event::Close(holder, key, words) => {
                by = holder;
                self.close(holder, key, words, now)?;
            }
            Event::Undo(i, turn) => {
                let chat = self.chats.get_mut(&i).ok_or(Refusal::Missing)?;
                let Some((t, at)) = chat.see.done else {
                    return Err(Refusal::Stale);
                };
                if t != turn || now.saturating_sub(at) >= RECENT {
                    return Err(Refusal::Stale);
                }
                if !chat.held() {
                    let result = self
                        .cards
                        .get_mut(&Cause::Result(i, t))
                        .ok_or(Refusal::Missing)?;
                    if result.holder.is_some() {
                        return Err(Refusal::NotHolder);
                    }
                    result.closed = None;
                }
                chat.see.done = None;
                changes.push(Change::Undone(i, t));
                return Ok(changes);
            }
        }
        for (&who, c) in &self.chats {
            if let Some((turn, _)) = c.see.done
                && before[&who] != c.see.done
            {
                changes.push(Change::Done { who, turn, by });
            }
        }
        self.settle(now);
        Ok(changes)
    }
}
