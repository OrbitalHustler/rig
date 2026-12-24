//! The admitted CLI and a sandboxed caller's private folder submit the same
//! numbered request. Neither path can approve, resume, or widen permissions.
use super::*;
use crate::{
    conversations::{
        Profile,
        cli::caller_profile,
        codex::{Operation, Outcome},
        load, valid_uuid,
    },
    storage::{self, PageOperation},
    transport::{Failure, Profile as Store},
};
use std::{
    env, fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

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

pub(crate) fn agent(args: &[&str]) -> Result<Option<Outcome>> {
    let [verb @ ("wait" | "read"), tail @ ..] = args else {
        return Ok(None);
    };
    let cwd = env::current_dir()?;
    let dedicated = cwd.parent().is_some_and(|p| p.ends_with("conversations"))
        && cwd
            .file_name()
            .and_then(|s| s.to_str())
            .is_some_and(valid_uuid);
    let mut after = None;
    let mut targets = vec![];
    let mut id = None;
    let mut path = None;
    let mut rest = tail;
    while let [word, more @ ..] = rest {
        rest = more;
        match *word {
            "--in" if *verb == "wait" && after.is_none() => {
                let (duration_text, next) =
                    more.split_first().context("Expected duration after --in")?;
                after = Some(duration(duration_text)?);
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
    // An ordinary read never changes another conversation's last look.
    if *verb == "read"
        && targets.len() == 1
        && id.is_none()
        && (!dedicated
            || env::var_os("CODEX_THREAD_ID").is_none()
            || path.is_some_and(|p| !cwd.starts_with(p)))
    {
        return Ok(None);
    }
    let command = if *verb == "wait" {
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
    let thread = env::var("CODEX_THREAD_ID").context("Run inside a Rig Codex conversation")?;
    ensure!(
        valid_uuid(&thread) && env::var("CODEX_SESSION_ID").as_ref() == Ok(&thread),
        "Missing or conflicting Codex identity"
    );
    ensure!(
        dedicated,
        "Run in the dedicated folder of a Rig-created Codex conversation"
    );
    let profile = Store::open(&caller_profile(path)?)?;
    ensure!(
        cwd.parent() == Some(profile.path.join("conversations").as_path()),
        "Run in this profile’s original conversation folder"
    );
    let request = Request {
        id: match id {
            Some(id) => id,
            None => crate::uuid()?,
        },
        rig: cwd.file_name().unwrap().to_str().unwrap().to_owned(),
        root: codex::home()?,
        thread,
        created: SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_millis()
            .try_into()?,
        command,
    };
    let op = PageOperation::Team {
        request: request.clone(),
    };
    let reply = match storage::request(&profile, op) {
        Ok(v) => v,
        Err((Failure::NotDispatched, _)) => {
            fs::File::open(profile.path.join("pages.sqlite"))
                .context("Cannot read this Rig profile")?;
            folder::submit(&cwd, &request)?
        }
        Err((_, e)) if e.is::<Refusal>() => return Err(e),
        Err((Failure::Unknown, _)) => json!({"requestId":request.id,"pending":true}),
        Err((_, e)) => return Err(e),
    };
    if let Some(message) = reply["error"].as_str() {
        anyhow::bail!("{message}")
    }
    Ok(Some(if reply["pending"] == true {
        let mut result = json!({"requestId":request.id,"message":reply["message"].as_str()
            .unwrap_or("Check conversation read or repeat with the same --request-id. Do not issue another wait yet.")});
        if reply["kept"] == true {
            result["kept"] = json!(true);
        }
        Outcome::Uncertain(result)
    } else {
        Outcome::Success(reply)
    }))
}

impl Request {
    pub(crate) fn execute(&self, store: &CoreStore, db: &mut Connection) -> Result<Value> {
        let actor = load(db, &self.rig)?;
        ensure!(
            !actor.imported
                && actor.session.as_ref() == Some(&self.thread)
                && matches!(actor.profile,Profile::Codex{root} if root==self.root)
                && Path::new(&actor.cwd)
                    == super::super::profile_directory(db)?
                        .join("conversations")
                        .join(&self.rig),
            Refusal("Expected this conversation’s original Codex folder and thread".into())
        );
        let lane = store.see.lanes.get(&self.rig);
        let _permit = lane.provider.lock().unwrap();
        let caller = number(db, &self.rig)?;
        if let Some(saved) = self.replay(db, caller)? {
            return Ok(saved);
        }
        // Both entrances use the same saved outcome. A client may die
        // between seeing a refusal and removing the corresponding file.
        match self.run(store, db, caller) {
            Err(e) if e.is::<Refusal>() => self.refused(db, caller, e.to_string()),
            result => result,
        }
    }

    fn run(&self, store: &CoreStore, db: &mut Connection, caller: Id) -> Result<Value> {
        let mut transcript = json!({});
        if let Command::Read { target: Some(name) } = &self.command {
            let (rig, _) = subject(db, number(db, name)?)?;
            let binding = load(db, &rig)?;
            let (Profile::Codex { root }, Some(session)) = (binding.profile, binding.session)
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
        let needs_goal = matches!(self.command, Command::Wait { .. });
        let actor = codex::act::notice::Actor::open(db, &self.rig, self.created, needs_goal)
            .context(Refusal("Cannot verify the original running Codex turn. Start a new wait only from an active turn.".into()))?;
        let mut reply = store.see.deciding(|live| {
            self.decide(db, live, actor.turn, actor.active(), transcript, now())
        })?;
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
