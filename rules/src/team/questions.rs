use super::*;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Question {
    pub text: String,
    pub why: Option<String>,
    pub choices: Vec<String>,
}

impl Team {
    pub fn ask(&mut self, who: Id, id: u64, question: Question, now: Time) -> Result<(), Refusal> {
        if !self.chats.contains_key(&who) {
            return Err(Refusal::Missing);
        }
        let key = Cause::Message(id);
        if question.text.trim().is_empty() || self.cards.contains_key(&key) {
            return Err(Refusal::Stale);
        }
        self.put(key, Some(who), None, Content::Question(question), now);
        Ok(())
    }

    fn question(&self, who: Id, id: u64) -> Result<&Card, Refusal> {
        let c = self
            .cards
            .get(&Cause::Message(id))
            .ok_or(Refusal::Missing)?;
        if c.from != Some(who) || c.holder.is_some() || !matches!(c.content, Content::Question(_)) {
            return Err(Refusal::NotHolder);
        }
        Ok(c)
    }

    /// Apply each checked draft in the same transaction, then settle once.
    pub fn answer(
        &mut self,
        who: Id,
        question: u64,
        id: u64,
        text: String,
        now: Time,
    ) -> Result<(), Refusal> {
        self.question(who, question)?;
        if !self.chats.contains_key(&who) {
            return Err(Refusal::Missing);
        }
        if text.trim().is_empty() || self.cards.contains_key(&Cause::Message(id)) {
            return Err(Refusal::Stale);
        }
        self.close(
            None,
            Cause::Message(question),
            format!("answered {id}"),
            now,
        )?;
        self.put(
            Cause::Message(id),
            None,
            Some(who),
            Content::Answer { question, text },
            now,
        );
        Ok(())
    }

    pub fn take_back(&mut self, who: Id, id: u64, now: Time) -> Result<Option<u64>, Refusal> {
        self.question(who, id)?;
        if let Some(answer) = self.cards.iter().find_map(|(k, c)| match (k, &c.content) {
            (Cause::Message(a), Content::Answer { question, .. }) if *question == id => Some(*a),
            _ => None,
        }) {
            return Ok(Some(answer));
        }
        self.close(None, Cause::Message(id), "taken back".into(), now)?;
        Ok(None)
    }

    pub fn later(&mut self, who: Id, k: Cause, words: String) -> Result<(), Refusal> {
        let c = self.cards.get_mut(&k).ok_or(Refusal::Missing)?;
        if c.holder != Some(who) {
            return Err(Refusal::NotHolder);
        }
        if c.closed.is_some() || words.trim().is_empty() || c.editing {
            return Err(Refusal::Stale);
        }
        c.later = Some(words);
        Ok(())
    }

    /// Core drops the edit reservation on cancel, disconnect or restart.
    pub fn edit(&mut self, who: Id, id: u64) -> Result<(), Refusal> {
        let k = Cause::Message(id);
        let card = self.cards.get_mut(&k).ok_or(Refusal::Missing)?;
        if card.holder != Some(who)
            || card.from.is_some()
            || card.closed.is_some()
            || card.editing
            || self.attempts.values().any(|a| a.mail.contains(&k))
        {
            return Err(Refusal::Stale);
        }
        card.editing = true;
        Ok(())
    }

    pub fn put_back(&mut self, who: Id, id: u64, text: Option<String>) -> Result<(), Refusal> {
        let card = self
            .cards
            .get_mut(&Cause::Message(id))
            .ok_or(Refusal::Missing)?;
        if !card.editing || card.closed.is_some() || card.holder != Some(who) {
            return Err(Refusal::Stale);
        }
        if let Some(text) = text {
            if text.trim().is_empty() {
                return Err(Refusal::Stale);
            }
            match &mut card.content {
                Content::Note(old) | Content::Answer { text: old, .. } => *old = text,
                _ => return Err(Refusal::Stale),
            }
        }
        card.editing = false;
        Ok(())
    }
}
