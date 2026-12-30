//! The reporting relationship is independent of both pages and waits.
use super::*;
use crate::conversations::{
    Budget, Launch, Lookup, PreparedCodex, Preview, Profile, Provider, Reservation,
    bind_and_enroll, load, managed_folder, prepare_folder, profile_directory, state,
};
use rig_rules::team::{Party, Refusal as Rule, check_pilot};
use rusqlite::TransactionBehavior::Immediate;

pub(super) fn publish(store: &CoreStore, db: &Connection) {
    if let Ok(sequence) = crate::versions::sequence(db) {
        store.publish(sequence, None);
    }
    store.see.changed();
}

impl Request {
    // A replay returns the saved answer at the door. Only the transaction
    // winner below can cross thread/start, even for a file on disk at restart.
    pub(super) fn launch(
        &self,
        store: &CoreStore,
        db: &mut Connection,
        pilot: Id,
        turn: TurnId,
        name: &str,
    ) -> Result<Value> {
        let Command::New { choice, node, .. } = &self.command else {
            anyhow::bail!("Expected worker")
        };
        let mut choice = choice.clone().unwrap_or_default();
        if choice.provider.is_empty() {
            choice.provider = db.query_one(
                "SELECT provider FROM conversations WHERE number=?",
                [pilot],
                |r| r.get(0),
            )?;
        }
        choice.validate()?;
        let budget = Budget::new()?;
        let dir = profile_directory(db)?.to_path_buf();
        let cwd = dir
            .join(managed_folder(&self.id))
            .to_str()
            .context("Invalid path")?
            .to_owned();
        prepare_folder(&cwd)?;
        let profile = if choice.provider == "claude" {
            Profile::Claude(super::super::claude::resolve(&budget, &cwd, None)?)
        } else {
            Profile::Codex {
                root: codex::home()?,
            }
        };
        let preview = Preview {
            key: self.id.clone(),
            nodes: node.iter().copied().collect(),
            cwd,
            profile,
        };
        let prepared = match &preview.profile {
            Profile::Codex { root } => Some(PreparedCodex::prepare(&budget, root, &preview.cwd)?),
            _ => None,
        };
        let mut answer = json!({
            "requestId": self.id, "id": self.id, "pilot": pilot, "pending": true
        });
        store.see.observing(|live| -> Result<()> {
            let tx = db.transaction_with_behavior(Immediate)?;
            self.begin(&tx, live, pilot, turn)?;
            match state::reserve(&tx, &preview, &[], Some(name), Some(pilot), None)? {
                Reservation::Fresh => choice.save(&tx, &preview.key)?,
                Reservation::Existing => {
                    return Err(
                        Refusal("That request ID already names a conversation.".into()).into(),
                    );
                }
                Reservation::Refused(reason) => return Err(Refusal(reason).into()),
            }
            answer["number"] = json!(tx.query_one(
                "SELECT number FROM conversations WHERE rig=?",
                [&self.id],
                |r| r.get::<_, Id>(0)
            )?);
            self.save(&tx, &answer)?;
            tx.commit()?;
            Ok(())
        })?;
        publish(store, db);
        let (provider, outcome) = match (&preview.profile, prepared) {
            (Profile::Claude(profile), None) => {
                let mut cmd =
                    super::super::claude::prepare(&budget, &preview.cwd, profile, &self.id)?;
                super::super::bridge::install(&dir, &preview, &choice, &mut cmd)?;
                (
                    Provider::Claude,
                    super::super::claude::start(&budget, &preview.cwd, &self.id, profile, cmd),
                )
            }
            (_, Some(prepared)) => (
                Provider::Codex,
                prepared.launch_with(&budget, &preview, &choice, None),
            ),
            _ => anyhow::bail!("Missing launch"),
        };
        let Launch::Bound(session) = outcome else {
            return Ok(answer);
        };
        answer["threadId"] = json!(session);
        answer["message"] = json!(super::super::HISTORY_UNVERIFIED);
        let bound = (|| -> Result<()> {
            let tx = db.transaction_with_behavior(Immediate)?;
            bind_and_enroll(&tx, provider, &self.id, &session)?;
            self.save(&tx, &answer)?;
            tx.commit()?;
            Ok(())
        })();
        if let Err(e) = bound {
            answer["message"] = json!(format!(
                "Rig started the worker. Saving its ID was not confirmed ({e}). Do not start another."
            ));
            return Ok(answer);
        }
        store.see.reload();
        publish(store, db);
        // The reply still carries the known thread ID if verification or
        // recording the final receipt fails.
        let verified = (|| -> Result<Value> {
            let link = load(db, &self.id)?;
            if let Profile::Codex { root } = &preview.profile {
                codex::lookup(&budget, root, &link, &session, Lookup::Verify)?;
            }
            let mut receipt = answer.clone();
            receipt.as_object_mut().unwrap().remove("pending");
            receipt.as_object_mut().unwrap().remove("message");
            let tx = db.transaction()?;
            self.save(&tx, &receipt)?;
            tx.commit()?;
            Ok(receipt)
        })();
        Ok(verified.unwrap_or(answer))
    }
}

fn assign(
    tx: &Transaction<'_>,
    live: &Live,
    pilot: Id,
    worker: Id,
    request: &str,
    approved: bool,
    at: Time,
) -> Result<bool> {
    let parents = tx
        .prepare("SELECT number,pilot FROM conversations WHERE session IS NOT NULL")?
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
        .collect::<rusqlite::Result<BTreeMap<Id, Party>>>()?;
    match check_pilot(worker, Some(pilot), approved, |id| {
        parents.get(&id).copied()
    }) {
        Err(Rule::NeedsConsent) => return Ok(false),
        Err(Rule::Cycle(_)) => {
            return Err(Refusal("That reporting link would create a cycle.".into()).into());
        }
        Err(_) => return Err(Refusal("Expected two bound conversations.".into()).into()),
        Ok(()) => (),
    }
    let (rig, rows) = subject(tx, worker)?;
    ensure!(live.watch(&rig) == Watch::Current, Checking(worker));
    if !live.permit.contains_key(&rig) {
        remember(tx, worker, &rows, at)?;
    }
    if tx.execute(
        "UPDATE conversations SET pilot=? WHERE number=? AND pilot IS NOT ?",
        [pilot, worker, pilot],
    )? == 1
    {
        tx.execute(
            "INSERT INTO adoption VALUES(?,CAST(unixepoch('subsec')*1000 AS INTEGER))",
            [request],
        )?;
    }
    Ok(true)
}

pub(super) fn add(
    tx: &Transaction<'_>,
    live: &Live,
    pilot: Id,
    worker: Id,
    request: &str,
    at: Time,
) -> Result<Value> {
    if assign(tx, live, pilot, worker, request, false, at)? {
        return Ok(json!({"number":worker,"pilot":pilot}));
    }
    ensure!(
        tx.execute(
            "INSERT INTO team_change VALUES(?,?) ON CONFLICT(subject) DO NOTHING",
            params![worker, request]
        )? == 1,
        Refusal(format!(
            "Mathieu already has a pilot change to decide for #{worker}."
        ))
    );
    Ok(json!({
        "number": worker,
        "approvalRequired": true,
        "proposedPilot": pilot,
        "message": "Asked Mathieu in Rig. The current pilot stays until he accepts."
    }))
}

pub(crate) fn decide(
    store: &CoreStore,
    db: &mut Connection,
    request: &str,
    accept: bool,
) -> Result<Value> {
    let reply = store
        .see
        .observing(|live| resolve(db, live, request, accept))?;
    publish(store, db);
    Ok(reply)
}

pub(super) fn resolve(
    db: &mut Connection,
    live: &Live,
    request: &str,
    accept: bool,
) -> Result<Value> {
    let tx = db.transaction_with_behavior(Immediate)?;
    let pending: Option<(Id, Id)> = tx
        .query_row(
            "SELECT subject,caller FROM team_change
             JOIN team_request ON id=request WHERE request=?",
            [request],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let Some((worker, pilot)) = pending else {
        return Ok(json!("stale"));
    };
    if accept && let Err(error) = assign(&tx, live, pilot, worker, request, true, now()) {
        if error.is::<Refusal>() || error.is::<Checking>() {
            return Ok(json!({"error":error.to_string()}));
        }
        return Err(error);
    }
    tx.execute("DELETE FROM team_change WHERE request=?", [request])?;
    tx.commit()?;
    Ok(json!("applied"))
}

#[derive(Serialize)]
pub(crate) struct Change {
    request: String,
    why: String,
    pub(crate) worker: rig_rules::dashboard::Named,
    current: rig_rules::dashboard::Named,
    proposed: rig_rules::dashboard::Named,
}

pub(crate) fn changes(db: &Connection) -> Result<Vec<Change>> {
    let mut q = db.prepare(
        "WITH named AS (SELECT number, pilot, coalesce(name,CASE provider WHEN 'claude' THEN 'Claude #' ELSE 'Codex #' END||number) AS name
            FROM conversations LEFT JOIN conversation_names USING(rig))
         SELECT r.id, json_extract(r.command,'$.Add.why'), w.number,w.name,p.number,p.name,n.number,n.name
         FROM team_change c JOIN team_request r ON r.id=c.request
         JOIN named w ON w.number=c.subject
         JOIN named p ON p.number=w.pilot
         JOIN named n ON n.number=r.caller
         ORDER BY r.rowid",
    )?;
    Ok(q.query_map([], |r| {
        let named = |col: usize| -> rusqlite::Result<_> {
            Ok(rig_rules::dashboard::Named {
                id: r.get::<_, Id>(col)?.to_string(),
                name: r.get(col + 1)?,
            })
        };
        Ok(Change {
            request: r.get(0)?,
            why: r.get(1)?,
            worker: named(2)?,
            current: named(4)?,
            proposed: named(6)?,
        })
    })?
    .collect::<rusqlite::Result<_>>()?)
}
