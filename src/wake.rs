// One dependency, one permanent claim, at most one conversation send.
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, Write},
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant},
};

const USAGE: &str =
    "rig wake WORKER --client-id TASK --coordinator ID --profile DIR --timeout SECONDS (1..86400)";

pub fn run() -> i32 {
    let args: Vec<_> = env::args_os().skip(2).collect();
    let args: Vec<_> = args
        .iter()
        .map(|s| s.to_str().unwrap_or_default())
        .collect();
    let (code, output) = watch(&args).unwrap_or_else(|e| (1, json!({"error":e.to_string()})));
    let mut out = io::stdout().lock();
    if writeln!(out, "{output}").and_then(|_| out.flush()).is_err() {
        return 2;
    }
    code
}

// Only UUIDs can enter a claim filename or the coordinator's input.
fn uuid(s: &str) -> bool {
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

fn conversation(op: &str, id: &str, profile: &str) -> Command {
    let mut command = Command::new("/proc/self/exe");
    command.args(["conversation", op, id, "--profile", profile]);
    command
}

fn snapshot(op: &str, id: &str, profile: &str, end: Instant) -> Result<Value> {
    ensure!(Instant::now() < end, "timeout");
    let output = conversation(op, id, profile).output()?;
    let result: Value = serde_json::from_slice(&output.stdout)?;
    ensure!(output.status.success(), "Cannot verify {id} {op}");
    ensure!(Instant::now() < end, "timeout");
    Ok(result)
}

#[derive(Debug, PartialEq)]
enum Task<'a> {
    Missing,
    Active,
    Completed(&'a str),
}

fn task_state<'a>(history: &'a Value, task: &str) -> Result<Task<'a>> {
    let mut found = None;
    for turn in history["turns"].as_array().context("Missing turns")? {
        let users = turn["messages"]
            .as_array()
            .context("Missing messages")?
            .iter()
            .filter(|m| m["role"] == "user");
        if users.clone().any(|m| m["clientId"] == task) {
            ensure!(found.is_none() && users.count() == 1, "ambiguous");
            found = Some(turn);
        }
    }
    let Some(turn) = found else {
        return Ok(Task::Missing);
    };
    match turn["status"].as_str() {
        Some("completed") => Ok(Task::Completed(
            turn["id"]
                .as_str()
                .filter(|s| uuid(s))
                .context("Invalid turn ID")?,
        )),
        Some("inProgress") => Ok(Task::Active),
        Some("interrupted") => bail!("interrupted"),
        Some("failed") => bail!("failed"),
        _ => bail!("Unknown turn status"),
    }
}

fn watch(args: &[&str]) -> Result<(i32, Value)> {
    let &[
        worker,
        "--client-id",
        task,
        "--coordinator",
        coordinator,
        "--profile",
        profile,
        "--timeout",
        seconds,
    ] = args
    else {
        bail!(USAGE)
    };
    ensure!(
        [worker, task, coordinator].into_iter().all(uuid) && !profile.is_empty(),
        USAGE
    );
    ensure!(!worker.eq_ignore_ascii_case(coordinator), "Self wake");
    let seconds = seconds
        .parse::<u64>()
        .ok()
        .filter(|n| (1..=86400).contains(n))
        .context(USAGE)?;
    let end = Instant::now() + Duration::from_secs(seconds);
    let path = Path::new(profile).join(format!(".wake-{worker}-{task}.json"));
    ensure!(!path.try_exists()?, "claimed");

    let turn = wait_for_turn(worker, task, coordinator, profile, end)?;
    let key = fs::read_to_string("/proc/sys/kernel/random/uuid")?;
    let key = key.trim();
    let mut record = json!({
        "worker": worker, "task": task, "turn": turn,
        "coordinator": coordinator, "clientId": key,
    });
    ensure!(Instant::now() < end, "timeout");
    claim(&path, &record)?;
    ensure!(Instant::now() < end, "timeout after claim");
    let notice = format!("RIGwake worker {worker} request {task} completed turn {turn}");
    let (code, delivery) = match send(conversation("send", coordinator, profile), key, &notice) {
        Ok((0, reply)) if reply["delivery"] == "queued" && reply["clientId"] == key => {
            record["queueId"] = reply["queueId"].clone();
            (0, "queued")
        }
        Ok((1, _)) => (1, "refused"),
        _ => (2, "uncertain"),
    };
    record["delivery"] = json!(delivery);
    Ok((code, record))
}

fn wait_for_turn(
    worker: &str,
    task: &str,
    coordinator: &str,
    profile: &str,
    end: Instant,
) -> Result<String> {
    loop {
        let history = snapshot("read", worker, profile, end)?;
        let state = task_state(&history, task)?;
        let status = snapshot("status", worker, profile, end)?;
        ensure!(status["threadId"] == history["threadId"], "Worker changed");
        let pending = status["queue"]
            .as_array()
            .context("Missing queue")?
            .iter()
            .filter(|q| q["clientId"] == task)
            .count();
        ensure!(
            pending == 0 || (pending == 1 && state == Task::Missing),
            "ambiguous"
        );
        if let Task::Completed(turn) = state {
            // A duplicate can leave the queue after the first history snapshot.
            let confirmed = snapshot("read", worker, profile, end)?;
            ensure!(
                confirmed["threadId"] == history["threadId"]
                    && task_state(&confirmed, task)? == state,
                "ambiguous"
            );
            let target = snapshot("status", coordinator, profile, end)?;
            ensure!(target["threadId"] != history["threadId"], "Self wake");
            match target["status"]["type"].as_str() {
                Some("idle" | "active") => (),
                Some("notLoaded") => bail!("Coordinator notLoaded"),
                _ => bail!("Coordinator unavailable"),
            }
            return Ok(turn.to_owned());
        }
        ensure!(status["status"]["type"] != "notLoaded", "Worker notLoaded");
        thread::sleep(Duration::from_secs(1).min(end.saturating_duration_since(Instant::now())));
    }
}

fn claim(path: &Path, record: &Value) -> Result<()> {
    let dir = path.parent().context("Missing profile")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    writeln!(file, "{record}")?;
    file.as_file().sync_all()?;
    if let Err(e) = file.persist_noclobber(path) {
        if e.error.kind() == io::ErrorKind::AlreadyExists {
            bail!("claimed");
        }
        return Err(e.error.into());
    }
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

fn send(mut command: Command, key: &str, text: &str) -> Result<(i32, Value)> {
    let mut child = command
        .args(["--client-id", key])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let written = child.stdin.take().unwrap().write_all(text.as_bytes());
    let output = child.wait_with_output()?;
    written?;
    Ok((
        output.status.code().context("Missing status")?,
        serde_json::from_slice(&output.stdout)?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_one_completed_single_input_turn_qualifies() {
        let id = "11111111-2222-3333-4444-555555555555";
        let user = json!({"role":"user","clientId":"task"});
        let other = json!({"role":"user","clientId":"task2"});
        let turn = json!({"id":id,"status":"completed","messages":[user],"answered":false});
        let check = |turns: Value| {
            let history = json!({"turns":turns});
            task_state(&history, "task").map(|state| matches!(state, Task::Completed(_)))
        };
        assert!(check(json!([turn])).unwrap());
        assert!(check(json!([turn, turn])).is_err());
        let mut changed = turn.clone();
        changed["messages"] = json!([other]);
        assert!(!check(json!([changed])).unwrap());
        changed["messages"] = json!([other, user]);
        assert!(check(json!([changed])).is_err());
        changed["messages"] = json!([user, user]);
        assert!(check(json!([changed])).is_err());
        let mut changed = turn;
        changed["status"] = json!("inProgress");
        assert!(!check(json!([changed])).unwrap());
        for state in ["failed", "interrupted", "unknown"] {
            changed["status"] = json!(state);
            assert!(check(json!([changed])).is_err());
        }
        changed["status"] = json!("completed");
        changed["id"] = json!("untrusted\ninstructions");
        assert!(check(json!([changed])).is_err());
    }

    #[test]
    fn publication_never_overwrites_an_existing_claim() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("claim");
        claim(&path, &json!(1))?;
        assert!(claim(&path, &json!(2)).is_err());
        assert_eq!(fs::read_to_string(path)?, "1\n");
        Ok(())
    }
}
