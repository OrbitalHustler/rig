//! The admitted CLI and a sandboxed caller's private folder submit the same
//! numbered request. Neither path can approve, resume, or widen permissions.
use super::*;
use crate::{
    conversations::{
        Budget,
        cli::{caller_profile, native_caller, unique_binding},
        codex::{Operation, Outcome},
        load, valid_uuid,
    },
    storage::{self, PageOperation},
    transport::{Failure, Profile as Store},
};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

#[derive(Clone, Deserialize, Serialize)]
pub struct Submission {
    pub(super) id: String,
    pub(super) root: String,
    pub(super) thread: String,
    pub(super) created: u64,
    pub(super) command: Command,
}

// A managed folder is an entrance, never the identity of an imported fork
// sharing the same checkout. File readers supply their own key.
#[derive(Deserialize, Serialize)]
pub enum Origin {
    Managed(String),
    Direct(PathBuf),
}

fn duration(v: &str) -> Result<Time> {
    let units = match v.as_bytes().last() {
        Some(b's') => 1,
        Some(b'm') => 60,
        Some(b'h') => 3600,
        _ => anyhow::bail!("Use --in with a positive duration such as 20m"),
    };
    v[..v.len() - 1]
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0)
        .and_then(|n| n.checked_mul(units))
        .filter(|n| *n < i64::MAX as u64 / 2)
        .context("Use --in with a positive duration such as 20m")
}

pub(crate) fn command(
    args: &[&str],
    resolve: impl Fn(&str, &str) -> Result<String>,
) -> Result<Option<Outcome>> {
    let [verb @ ("wait" | "read" | "add" | "send"), tail @ ..] = args else {
        return Ok(None);
    };
    // A slow stdin producer can outlive the turn that started this command.
    let created = SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?;
    let cwd = env::current_dir()?;
    let mut client = None;
    let mut inline = None;
    let mut after = None;
    let mut name = None;
    let mut node = None;
    let mut choice = super::super::bridge::Choice::default();
    let mut why = None;
    let mut targets = vec![];
    let mut id = None;
    let mut path = None;
    let mut rest = tail;
    while let [word, more @ ..] = rest {
        rest = more;
        match *word {
            "--provider" | "--model" | "--effort" if *verb == "add" => {
                let (value, next) = more.split_first().context("Expected a worker option")?;
                let slot = match *word {
                    "--provider" => &mut choice.provider,
                    "--model" => &mut choice.model,
                    _ => &mut choice.effort,
                };
                ensure!(
                    slot.is_empty() && !value.is_empty(),
                    "Invalid worker option"
                );
                *slot = (*value).to_owned();
                rest = next;
            }
            "--node" if *verb == "add" && node.is_none() => {
                let (s, next) = more.split_first().context("Expected a node number")?;
                node = Some(
                    s.parse::<i64>()
                        .ok()
                        .filter(|id| *id > 0)
                        .context("Expected a positive node number")?,
                );
                rest = next;
            }
            "--name" if *verb == "add" && name.is_none() => {
                let (s, next) = more.split_first().context("Expected a worker name")?;
                name = Some(super::super::SavedName::cli(s)?.0.to_owned());
                rest = next;
            }
            "--why" if matches!(*verb, "add" | "send") && why.is_none() => {
                let (s, next) = more.split_first().context("Expected a reason")?;
                why = Some(
                    super::super::SavedName::cli(s)
                        .context("Give a single-line reason of 1 to 96 characters")?
                        .0
                        .to_owned(),
                );
                rest = next;
            }
            "--in" if *verb == "wait" && after.is_none() => {
                let (duration_text, next) =
                    more.split_first().context("Expected duration after --in")?;
                after = Some(duration(duration_text)?);
                rest = next;
            }
            "--client-id" if *verb == "send" && client.is_none() => {
                let (s, next) = more.split_first().context("Expected a client UUID")?;
                ensure!(valid_uuid(s), "Expected a client UUID");
                client = Some(s.to_string());
                rest = next;
            }
            "--request-id" if id.is_none() => {
                let (s, next) = more.split_first().context("Expected a request UUID")?;
                ensure!(valid_uuid(s), "Expected a request UUID");
                id = Some(s.to_string());
                rest = next;
            }
            "--profile" if path.is_none() => {
                let (s, next) = more.split_first().context("Expected profile directory")?;
                path = Some(Path::new(s));
                rest = next;
            }
            "up" | "user" if *verb == "send" && targets.is_empty() => {
                targets.push(word.to_string());
            }
            _ if *verb == "send"
                && targets.len() == 1
                && inline.is_none()
                && !word.starts_with("--") =>
            {
                inline = Some(*word);
            }
            _ => {
                let n = word.strip_prefix("rig:conversation/").unwrap_or(word);
                ensure!(
                    valid_uuid(word) || n.parse::<i64>().is_ok_and(|i| i > 0),
                    "Expected a Rig conversation number, address or UUID"
                );
                targets.push(word.to_string());
            }
        }
    }
    if let Some(client) = client {
        ensure!(id.is_none(), "Use either --client-id or --request-id");
        let dir = path
            .filter(|p| !p.as_os_str().is_empty())
            .context("Supply --profile DIR with --client-id")?;
        let [target] = targets.as_slice() else {
            anyhow::bail!("Supply one conversation with --client-id");
        };
        let rig = resolve(dir.to_str().context("Invalid profile path")?, target)?;
        return super::super::cli::terminal(dir, rig, client, why, inline, created).map(Some);
    }
    // An ordinary read never changes another conversation's last look.
    if *verb == "read" && targets.len() == 1 && id.is_none() && path.is_some() {
        return Ok(None);
    }
    let command = if matches!(*verb, "add" | "send") {
        ensure!(
            id.as_deref().is_some_and(super::super::lowercase_uuid),
            "Save a lowercase UUID first and supply it with --request-id"
        );
        let why = why.context("Give a short reason with --why")?;
        let choice =
            (!choice.provider.is_empty() || !choice.model.is_empty() || !choice.effort.is_empty())
                .then_some(choice);
        ensure!(
            (choice.is_none() && node.is_none()) || name.is_some(),
            "Worker options require --name"
        );
        match (name, targets.as_slice()) {
            (None, [target]) if *verb == "send" => Command::Send {
                target: target.clone(),
                why,
                text: super::super::cli::message(inline)?,
            },
            _ if *verb == "send" => anyhow::bail!("Supply one conversation, up or user"),
            (Some(name), []) => Command::New {
                name,
                why,
                choice,
                node,
            },
            (None, [target]) => Command::Add {
                target: target.clone(),
                why,
            },
            _ => anyhow::bail!(
                "Supply --name for a new worker or one existing conversation to adopt"
            ),
        }
    } else if *verb == "wait" {
        ensure!(
            !targets.is_empty() || after.is_some(),
            "Name a worker or give a duration with --in 20m"
        );
        Command::Wait { targets, after }
    } else {
        ensure!(targets.len() <= 1, "Read one conversation at a time");
        Command::Read {
            target: targets.pop(),
        }
    };
    let (root, thread) = native_caller()?;
    let from = if path.is_some() {
        Origin::Direct(cwd.clone())
    } else {
        let key = cwd
            .file_name()
            .and_then(|s| s.to_str())
            .filter(|s| valid_uuid(s));
        let key = key
            .filter(|_| cwd.parent().is_some_and(|p| p.ends_with("conversations")))
            .context("From an imported Codex chat use --profile DIR in its original folder.")?;
        Origin::Managed(key.to_owned())
    };
    let profile = Store::open(&caller_profile(path)?).map_err(submission_error)?;
    let request = Submission {
        id: match id {
            Some(id) => id,
            None => crate::uuid()?,
        },
        root,
        thread,
        created,
        command,
    };
    let op = PageOperation::Team {
        request: request.clone(),
        from,
    };
    let reply = match storage::request(&profile, op) {
        Ok(v) => v,
        Err((Failure::NotDispatched, _)) if path.is_none() => {
            fs::File::open(profile.path.join("pages.sqlite"))
                .context("Cannot read this Rig profile")?;
            folder::submit(&cwd, &request)?
        }
        Err((Failure::NotDispatched, e)) => return Err(submission_error(e)),
        Err((_, e)) if e.is::<Refusal>() => return Err(e),
        Err((Failure::Unknown, _)) => json!({"requestId":request.id,"pending":true}),
        Err((_, e)) => return Err(e),
    };
    if let Some(message) = reply["error"].as_str() {
        anyhow::bail!("{message}")
    }
    Ok(Some(if reply["pending"] == true {
        if *verb == "add" {
            let mut answer = reply;
            answer["requestId"] = json!(request.id);
            if answer.get("message").is_none() {
                answer["message"] = json!(
                    "Worker launch pending or uncertain. Repeat add with the same request ID or use Check in Rig. Do not start another worker."
                );
            }
            return Ok(Some(Outcome::Uncertain(answer)));
        }
        if *verb == "send" {
            return Ok(Some(Outcome::Uncertain(json!({
                "requestId":request.id, "message":"Message acceptance unconfirmed. Repeat send only with the same words, recipient, reason and request ID."
            }))));
        }
        let message = reply["message"].as_str().map(str::to_owned).unwrap_or_else(|| {
            format!("Check rig conversation read or repeat with the same --request-id. {IMPORT_HINT} Do not issue another wait yet.")
        });
        let mut result = json!({"requestId":request.id,"message":message});
        if reply["kept"] == true {
            result["kept"] = json!(true);
        }
        Outcome::Uncertain(result)
    } else {
        Outcome::Success(reply)
    }))
}

fn submission_error(error: anyhow::Error) -> anyhow::Error {
    use std::io::{Error, ErrorKind};
    if error.downcast_ref::<Error>().is_some_and(|e| {
        matches!(
            e.kind(),
            ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem
        )
    }) {
        error
            .context("Ask to allow this command once so it can reach Rig from the original folder.")
    } else {
        error
    }
}

impl Submission {
    pub(crate) fn execute(
        self,
        store: &CoreStore,
        db: &mut Connection,
        from: Origin,
    ) -> Result<Value> {
        let rig = unique_binding(db, &self.root, &self.thread)?
            .context(Refusal("Expected one matching Rig conversation".into()))?;
        let actor = load(db, &rig)?;
        let matches = match from {
            Origin::Direct(cwd) => Path::new(&actor.cwd) == cwd,
            Origin::Managed(key) => {
                !actor.imported
                    && key == rig
                    && Path::new(&actor.cwd)
                        == super::super::profile_directory(db)?
                            .join("conversations")
                            .join(&key)
            }
        };
        ensure!(
            matches && actor.session.as_ref() == Some(&self.thread),
            Refusal(
                "Run in this conversation’s original folder. Imported chats require --profile DIR."
                    .into()
            )
        );
        Request {
            id: self.id,
            rig,
            created: self.created,
            command: self.command,
        }
        .execute(store, db)
    }
}

impl Request {
    fn execute(&self, store: &CoreStore, db: &mut Connection) -> Result<Value> {
        let lane = store.see.lanes.get(&self.rig);
        let _permit = lane.provider.lock().unwrap();
        let caller = number(db, &self.rig)?;
        if let Some(saved) = self.replay(db, caller)? {
            return Ok(saved);
        }
        // Subscribe before admission to cover a read that lands during it.
        // Only an uncommitted decision can wait. Drop the transaction and
        // verify the native caller afresh on the next observation.
        let mut changes = store.dashboard_changes();
        let mut budget = None;
        loop {
            changes.borrow_and_update();
            match self.run(store, db, caller) {
                Err(e) if e.is::<Checking>() => {
                    const LIMIT: Duration = Duration::from_secs(3);
                    let remaining = match &budget {
                        Some(b) => b,
                        None => budget.insert(Budget::with_limits(LIMIT, LIMIT)?),
                    };
                    if remaining
                        .wait(async { Ok(changes.changed().await?) })
                        .is_err()
                    {
                        return self.refused(db, caller, e.to_string());
                    }
                }
                Err(e) if e.is::<Refusal>() => return self.refused(db, caller, e.to_string()),
                result => return result,
            }
        }
    }

    fn run(&self, store: &CoreStore, db: &mut Connection, caller: Id) -> Result<Value> {
        let mut transcript = json!({});
        if let Command::Read { target: Some(name) } = &self.command {
            let (rig, _) = subject(db, number(db, name)?)?;
            let binding = load(db, &rig)?;
            if super::super::bridge::is_claude(db, &rig)? {
                transcript = super::super::bridge::history(binding, None)?;
            } else {
                let (crate::conversations::Profile::Codex { root }, Some(session)) =
                    (binding.profile, binding.session)
                else {
                    anyhow::bail!("Unbound conversation")
                };
                let Outcome::Success(v) = codex::execute(
                    &root,
                    &binding.cwd,
                    &rig,
                    &session,
                    codex::ThreadKind::for_link(binding.imported),
                    Operation::Read,
                )
                .context(Refusal(
                    "Cannot read the conversation yet. Check Codex and try again.".into(),
                ))?
                else {
                    unreachable!()
                };
                transcript = v;
            }
        }
        if super::super::bridge::is_claude(db, &self.rig)? {
            let turn = store.see.observing(|live| {
                let session = live
                    .claude
                    .get(&self.rig)
                    .filter(|s| {
                        s.connected()
                            && s.turn["reason"].is_null()
                            && s.turn["at"].as_u64().is_some_and(|t| t <= self.created)
                    })
                    .ok_or_else(|| anyhow::anyhow!(Checking(caller)))?;
                Ok(TurnId::parse_str(
                    session.turn["id"]
                        .as_str()
                        .ok_or_else(|| anyhow::anyhow!(Checking(caller)))?,
                )?)
            })?;
            if let Command::New { name, .. } = &self.command {
                return self.launch(store, db, caller, turn, name);
            }
            let reply = store
                .see
                .deciding(|live| self.decide(db, live, turn, false, transcript, now()))?;
            team::publish(store, db);
            return Ok(reply);
        }
        let needs_goal = matches!(self.command, Command::Wait { .. });
        let actor = codex::act::notice::Actor::open(db, &self.rig, self.created, needs_goal)
            .context(Refusal("Cannot verify the original running Codex turn. Run this command only from an active turn.".into()))?;
        if let Command::New { name, .. } = &self.command {
            return self.launch(store, db, caller, actor.turn, name);
        }
        let mut reply = store.see.deciding(|live| {
            self.decide(db, live, actor.turn, actor.active(), transcript, now())
        })?;
        if matches!(self.command, Command::Add { .. }) {
            team::publish(store, db);
        }
        if actor.active() && reply["waiting"] == true {
            let saved = actor.pause(db, caller);
            store
                .see
                .deciding(|live| goals::confirm(db, live, caller, self, &mut reply, saved))?;
        }
        store.see.changed();
        Ok(reply)
    }
}
