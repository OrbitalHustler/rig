//! One position per request. Only the person's waiting words can change. Waiting belongs to Rig. Once claimed,
//! the linked Act attempt is the only source of provider evidence.
use super::*;
use ts_rs::TS;

#[derive(Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Message {
    pub request_id: String,
    pub sender: Option<String>,
    pub recipient: Option<String>,
    pub at: String,
    pub why: Option<String>,
    pub text: String,
    pub delivery: String,
    pub closed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue: Option<String>,
}

pub(super) fn post(
    tx: &Transaction<'_>,
    caller: Id,
    request: &Request,
    target: &str,
    why: &str,
    text: &str,
    at: Time,
) -> Result<Value> {
    let to = match target {
        "up" => tx.query_one(
            "SELECT pilot FROM conversations WHERE number=?",
            [caller],
            |r| r.get(0),
        )?,
        "user" => None,
        name => Some(number(tx, name)?),
    };
    ensure!(
        to != Some(caller),
        Refusal("You can’t send a message to yourself.".into())
    );
    Letter {
        request: &request.id,
        created: request.created,
        why: Some(why),
        text,
    }
    .enqueue(tx, Some(caller), to, None, at)?;
    Ok(
        json!({"accepted":true,"delivery":"waiting","recipient":to.map_or(json!("user"), |id| json!(id))}),
    )
}

struct Letter<'a> {
    request: &'a str,
    created: u64,
    why: Option<&'a str>,
    text: &'a str,
}

impl Letter<'_> {
    fn enqueue(
        &self,
        tx: &Transaction<'_>,
        sender: Option<Id>,
        to: Option<Id>,
        terminal_reason: Option<&str>,
        at: Time,
    ) -> Result<()> {
        tx.execute(
            "INSERT INTO team_mail(request,sender,recipient,created,why,words,terminal_reason)
         VALUES(?,?,?,?,?,?,?)",
            params![
                self.request,
                sender,
                to,
                self.created,
                self.why,
                self.text,
                terminal_reason
            ],
        )?;
        if let Some(recipient) = to {
            tx.execute(
                "UPDATE team_wait SET notice=json_object('reason',CASE WHEN deadline<=?1
             THEN 'Deadline' ELSE 'New message' END),ready=?1 WHERE caller=?2 AND notice IS NULL",
                params![at, recipient],
            )?;
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
pub struct Terminal {
    pub(crate) rig: String,
    pub(crate) target: crate::Bound,
    pub(crate) client: String,
    pub(crate) created: u64,
    pub(crate) why: Option<String>,
    pub(crate) text: String,
}

impl Terminal {
    pub(crate) fn execute(self, store: &CoreStore, db: &mut Connection) -> Result<Value> {
        let receipt = store.see.observing(|live| {
            let tx = db
                .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                .map_err(|e| Refusal(format!("Could not start saving the message: {e}")))?;
            ensure!(
                super::super::cli::saved_bound(&tx, &self.rig)? == self.target,
                Refusal("Conversation changed".into())
            );
            let recipient = number(&tx, &self.rig)?;
            let reason = self
                .accept(&tx, live, recipient)
                .map_err(|e| Refusal(e.to_string()))?;
            tx.commit()?;
            Ok(
                json!({"accepted":true, "id":self.rig, "threadId":self.target.thread,
                    "clientId":self.client,"delivery":"waiting","reason":reason}),
            )
        })?;
        store.see.changed();
        Ok(receipt)
    }

    fn accept(&self, tx: &Transaction<'_>, live: &Live, recipient: Id) -> Result<String> {
        if let Some(reason) = tx
            .query_row(
                "SELECT terminal_reason FROM team_mail WHERE request=? AND recipient=?
                AND terminal_reason IS NOT NULL AND words=? AND why IS ?",
                params![self.client, recipient, self.text, self.why],
                |row| row.get(0),
            )
            .optional()?
        {
            return Ok(reason);
        }
        // An imported worktree can go away after the original acceptance.
        self.target
            .check(super::super::profile_directory(tx)?, &self.rig)?;
        // IDs previously submitted straight to Codex still belong to those attempts.
        ensure!(!tx.prepare_cached(
            "SELECT 1 FROM team_mail WHERE request=?1 UNION ALL SELECT 1 FROM attempt WHERE client=?1
             UNION ALL SELECT 1 FROM team_request WHERE id=?1"
        )?.exists([&self.client])?, Refusal("That client ID has already been used. Check the original message.".into()));
        let (_, mut rows) = subject(tx, recipient)?;
        rows.watch = live.watch(&self.rig);
        let reason = rows
            .delivery_block(delivery::paused(tx)?)
            .unwrap_or("ready to send");
        Letter {
            request: &self.client,
            created: self.created,
            why: self.why.as_deref(),
            text: &self.text,
        }
        .enqueue(tx, None, Some(recipient), Some(reason), now())?;
        Ok(reason.to_owned())
    }
}

pub(crate) fn terminal_receipts(tx: &Transaction<'_>, rig: &str) -> Result<Vec<Value>> {
    let mut q = tx.prepare_cached(
        "SELECT request,delivery FROM mail_status WHERE recipient=(SELECT number FROM conversations WHERE rig=?)
         AND terminal_reason IS NOT NULL ORDER BY id DESC"
    )?;
    Ok(q.query_map([rig], |row| {
        Ok(json!({"clientId":row.get::<_,String>(0)?,"delivery":row.get::<_,String>(1)?}))
    })?
    .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn human_waiting(db: &Connection, caller: Id) -> Result<bool> {
    Ok(db
        .prepare_cached("SELECT 1 FROM mail_waiting WHERE recipient=? AND personal")?
        .exists([caller])?)
}

// Sending an assignment and waiting for it can precede the first observed
// turn. A refusal or an uncertain delivery is not a reason to sleep forever.
pub(super) fn in_flight(db: &Connection, who: Id) -> Result<bool> {
    Ok(db
        .prepare_cached(
            "SELECT 1 FROM mail_status WHERE recipient=? AND NOT seen
                 AND delivery IN ('waiting','pending','queued')",
        )?
        .exists([who])?)
}

fn messages(db: &Connection, filter: &str, args: impl rusqlite::Params) -> Result<Vec<Message>> {
    let mut stmt = db
        .prepare_cached(&format!(
        "SELECT request, CASE WHEN terminal_reason IS NOT NULL THEN 'terminal' ELSE CAST(sender AS TEXT) END,
                recipient,strftime('%Y-%m-%dT%H:%M:%fZ',created/1000.0,'unixepoch'),
                why,words,delivery,closed FROM mail_status WHERE {filter}"))?;
    Ok(stmt
        .query_map(args, |r| {
            Ok(Message {
                request_id: r.get(0)?,
                sender: r.get(1)?,
                recipient: r.get::<_, Option<Id>>(2)?.map(|n| n.to_string()),
                at: r.get(3)?,
                why: r.get(4)?,
                text: r.get(5)?,
                delivery: r.get(6)?,
                closed: r.get(7)?,
                issue: None,
            })
        })?
        .collect::<rusqlite::Result<_>>()?)
}

// One answer can be retried, or the person can write a new answer. A
// successful or still viable delivery beats any failed one.
enum Answer {
    Handled,
    Open(Option<String>),
}

fn answer(db: &Connection, live: &Live, question: &str) -> Result<Answer> {
    let mut q = db.prepare_cached(
        "SELECT delivery,submission,confirmed FROM mail_status WHERE reply_to=? ORDER BY id DESC",
    )?;
    let mut rows = q.query([question])?;
    let mut reason = None;
    while let Some(row) = rows.next()? {
        let trouble = match row.get_ref(0)?.as_str()? {
            "refused" => "Reply refused",
            "removed" => "Reply removed",
            "unknown" => "Delivery uncertain. Check before replying again.",
            "pending" if !row.get::<_, bool>(2)? => {
                match live.submissions.get(row.get_ref(1)?.as_str()?) {
                    Some(None) => return Ok(Answer::Handled),
                    Some(Some(message)) => message,
                    None => "Delivery uncertain. Check before replying again.",
                }
            }
            _ => return Ok(Answer::Handled),
        };
        reason.get_or_insert_with(|| trouble.to_owned());
    }
    Ok(Answer::Open(reason))
}

pub(crate) fn for_person(db: &Connection, live: &Live) -> Result<Vec<Message>> {
    let mut open = Vec::new();
    for mut m in messages(db, "recipient IS NULL AND NOT closed ORDER BY id", [])? {
        if let Answer::Open(issue) = answer(db, live, &m.request_id)? {
            m.issue = issue;
            open.push(m);
        }
    }
    Ok(open)
}

pub(crate) fn question(db: &Connection, who: Id, request: &str) -> Result<Option<Message>> {
    Ok(messages(
        db,
        "recipient IS NULL AND sender=? AND request=?",
        params![who, request],
    )?
    .pop())
}

pub(crate) fn answering(db: &Connection, live: &Live, who: Id, request: &str) -> Result<()> {
    ensure!(matches!(answer(db,live,request)?,Answer::Open(_)) &&
        db.execute("UPDATE team_mail SET seen=1 WHERE sender=? AND recipient IS NULL AND request=? AND NOT closed",
            params![who,request])?==1,
        "This question is already handled. Cancel reply to send a separate message.");
    Ok(())
}

pub(super) fn claimed(db: &Connection, client: &str) -> Result<Vec<Message>> {
    messages(db, "client=? ORDER BY NOT personal,id", [client])
}

pub(crate) fn in_chat(db: &Connection, who: Id) -> Result<Vec<Message>> {
    messages(
        db,
        "recipient=?1 AND delivery='waiting' ORDER BY NOT personal,id",
        [who],
    )
}

pub(super) fn receipts(tx: &Transaction<'_>, caller: Id) -> Result<Vec<Value>> {
    let mut q = tx.prepare_cached(
        "SELECT request,recipient,delivery,
                closed OR EXISTS (SELECT 1 FROM mail_status reply
                    WHERE reply.reply_to=m.request AND reply.delivery='read'),
                client,read_turn
         FROM mail_status m WHERE sender=? ORDER BY id DESC",
    )?;
    Ok(q.query_map([caller], |r| {
        let mut receipt = json!({
            "requestId":r.get::<_,String>(0)?,
            "recipient":r.get::<_,Option<Id>>(1)?.map_or(json!("user"), |id| json!(id)),
            "delivery":r.get::<_,String>(2)?,"closed":r.get::<_,bool>(3)?
        });
        if let Some(client) = r.get::<_, Option<String>>(4)? {
            receipt["clientId"] = json!(client);
        }
        if let Some(turn) = r.get::<_, Option<String>>(5)? {
            receipt["turn"] = json!(turn);
        }
        Ok(receipt)
    })?
    .collect::<rusqlite::Result<_>>()?)
}

// A read from a running agent can take its notes, never the person's
// deferred words. An automatic claim can take only unclaimed messages.
pub(super) fn waiting(db: &Connection, caller: Id, request: &str, text: &str) -> Result<Message> {
    messages(
        db,
        "id IN (SELECT id FROM mail_waiting WHERE recipient=? AND request=?) AND words=?",
        params![caller, request, text],
    )?
    .pop()
    .context("Queued message changed or already sent")
}

pub(super) fn unread(tx: &Transaction<'_>, caller: Id, automatic: bool) -> Result<Vec<Message>> {
    through(tx, caller, automatic, i64::MAX)
}

pub(super) fn through(
    tx: &Transaction<'_>,
    caller: Id,
    automatic: bool,
    last: i64,
) -> Result<Vec<Message>> {
    let mut rows = messages(
        tx,
        "recipient=?1 AND id<=?4 AND
        CASE WHEN ?2 THEN id IN (SELECT id FROM mail_waiting WHERE recipient=?1 AND (personal OR NOT ?3))
             ELSE NOT seen AND NOT closed AND NOT personal AND delivery!='removed' END
         ORDER BY NOT personal,id LIMIT 64",
        params![caller, automatic, delivery::paused(tx)?,last],
    )?;
    let mut bytes = 0;
    let take = rows
        .iter()
        .take_while(|m| {
            bytes += m.text.len();
            bytes <= super::super::cli::MAX_INPUT
        })
        .count();
    rows.truncate(take);
    Ok(rows)
}

pub(super) fn mark_read(tx: &Transaction<'_>, items: &[Message]) -> Result<()> {
    let mut mark = tx.prepare_cached("UPDATE team_mail SET seen=1 WHERE request=?")?;
    for item in items {
        mark.execute([&item.request_id])?;
    }
    Ok(())
}

pub(crate) fn receive(
    db: &Connection,
    live: &Live,
    rig: &str,
    request: &str,
    done: bool,
) -> Result<()> {
    ensure!(
        matches!(answer(db, live, request)?, Answer::Open(_)),
        "This question already has an answer."
    );
    let changed=db.execute(
        "UPDATE team_mail SET seen=1,closed=? WHERE request=? AND recipient IS NULL AND sender=? AND NOT closed",
        params![done,request,number(db,rig)?],
    )?;
    ensure!(changed == 1, "This message is already closed.");
    Ok(())
}

pub(crate) fn own(
    db: &Connection,
    rig: &str,
    request: &str,
) -> Result<Option<(String, Option<String>)>> {
    Ok(db
        .query_row(
            "SELECT coalesce(original,words),reply_to FROM team_mail WHERE request=? AND personal AND recipient=?",
            params![request, number(db, rig)?],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?)
}

// Delivery selects the batch and claims it in a single transaction.
pub(crate) fn revise(
    db: &mut Connection,
    rig: &str,
    request: &str,
    before: &str,
    text: &str,
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let changed = tx.execute(
        "UPDATE team_mail SET original=coalesce(original,words), words=?
         WHERE id=(SELECT id FROM mail_waiting WHERE request=? AND recipient=? AND personal)
           AND words=?",
        params![text, request, number(&tx, rig)?, before],
    )?;
    ensure!(
        changed == 1,
        "The original changed, left Rig or was removed. Your edit is still a draft."
    );
    tx.execute("UPDATE draft SET revision=NULL WHERE rig=?", [rig])?;
    tx.commit()?;
    Ok(())
}

pub(crate) fn remove(db: &Connection, rig: &str, request: &str) -> Result<()> {
    let changed = db.execute(
        "UPDATE team_mail SET closed=1 WHERE id=(SELECT id FROM mail_waiting WHERE request=? AND recipient=? AND personal)",
        params![request, number(db, rig)?],
    )?;
    ensure!(
        changed == 1,
        "These words already left Rig or were removed. Check the conversation."
    );
    Ok(())
}
