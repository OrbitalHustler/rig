pub(crate) mod background;
use crate::core::Profile;
use anyhow::{Context, Result, bail, ensure};
use rig_pages::{Bindings, Bound, MessageOperation as Operation, Outcome, uuid, valid_uuid};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{self, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

const USAGE: &str = "rig wake serve --profile DIR | rig wake inspect WORKER --client-id TASK --profile DIR | rig wake [submit] WORKER --client-id TASK --coordinator ID --profile DIR --timeout SECONDS (1..86400) | rig wake list --profile DIR | rig wake reconcile WORKER --client-id TASK --profile DIR";

#[derive(Debug, PartialEq)]
enum Task<'a> {
    Missing,
    Stopped(&'static str),
    Active,
    Completed(&'a str),
}

fn matching_turn<'a>(history: &'a Value, task: &str) -> Result<Option<&'a Value>> {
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
    Ok(found)
}

fn task_state<'a>(history: &'a Value, task: &str) -> Result<Task<'a>> {
    let found = matching_turn(history, task)?;
    let Some(turn) = found else {
        return Ok(Task::Missing);
    };
    match turn["status"].as_str() {
        Some("completed") => Ok(Task::Completed(
            turn["id"]
                .as_str()
                .filter(|s| valid_uuid(s))
                .context("Invalid turn ID")?,
        )),
        Some("inProgress") => Ok(Task::Active),
        Some("interrupted") => Ok(Task::Stopped("interrupted")),
        Some("failed") => Ok(Task::Stopped("failed")),
        _ => bail!("Unknown turn status"),
    }
}

#[derive(Serialize, Deserialize, PartialEq, Clone)]
#[serde(tag = "state", rename_all = "camelCase")]
enum State {
    Pending {
        reason: String,
    },
    Stopped {
        error: String,
    },
    Uncertain,
    Queued {
        turn: String,
        #[serde(rename = "queueId")]
        queue_id: String,
    },
    Observed,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Wait {
    worker: String,
    task: String,
    coordinator: String,
    links: [Bound; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    executor: Option<Profile>,
    deadline_ms: u64,
    client_id: String,
    #[serde(flatten)]
    state: State,
}

fn now() -> Result<u64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

fn publish(path: &Path, record: &impl Serialize, exclusive: bool) -> Result<()> {
    let dir = path.parent().context("Missing profile")?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, record)?;
    writeln!(file)?;
    file.as_file().sync_all()?;
    if exclusive {
        file.persist_noclobber(path).map_err(|e| e.error)?;
    } else {
        file.persist(path).map_err(|e| e.error)?;
    }
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}

struct Files<'a> {
    profile: &'a Path,
    wait: PathBuf,
    claim: PathBuf,
}
impl<'a> Files<'a> {
    fn new(profile: &'a Path, worker: &str, task: &str) -> Result<Self> {
        ensure!(
            valid_uuid(worker) && valid_uuid(task) && !profile.as_os_str().is_empty(),
            USAGE
        );
        Ok(Self {
            profile,
            wait: profile.join(format!(".wait-{worker}-{task}.json")),
            claim: profile.join(format!(".wake-{worker}-{task}.json")),
        })
    }
}

fn wait_record(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(".wait-") && name.ends_with(".json"))
}

fn load(path: &Path) -> Result<Wait> {
    ensure!(path.symlink_metadata()?.is_file(), "Invalid wait");
    let mut w: Wait = serde_json::from_reader(fs::File::open(path)?)?;
    let files = Files::new(
        path.parent().context("Missing profile")?,
        &w.worker,
        &w.task,
    )?;
    ensure!(
        files.wait == path
            && valid_uuid(&w.coordinator)
            && valid_uuid(&w.client_id)
            && !w.worker.eq_ignore_ascii_case(&w.coordinator),
        "Invalid wait"
    );
    // A crash can leave the wait pending after permanent publication.
    if files.claim.try_exists()? && matches!(w.state, State::Pending { .. } | State::Stopped { .. })
    {
        w.state = State::Uncertain;
    }
    Ok(w)
}

pub(crate) fn watch(args: &[&str]) -> Result<(i32, Value)> {
    match *args {
        ["serve" | "supervised", "--profile", _] => {
            use std::os::unix::process::CommandExt;
            let core = env::current_exe()?.with_file_name("rig-core");
            Err(std::process::Command::new(core).args(args).exec())
                .context("Cannot start sibling rig-core")
        }
        ["inspect", worker, "--client-id", task, "--profile", dir] => {
            background::request(Path::new(dir), worker, task, None)
        }
        ["submit", ref rest @ ..] => {
            let (profile, worker, task, start) = registration(rest)?;
            background::request(profile, worker, task, Some(start))
        }
        ["list", "--profile", dir] => {
            let profile = Path::new(dir);
            rig_pages::validate_profile(&std::path::absolute(profile)?)?;
            let mut waits = Vec::new();
            for entry in fs::read_dir(profile)? {
                let path = entry?.path();
                if wait_record(&path) {
                    waits.push(load(&path)?);
                }
            }
            waits.sort_by_key(|w| w.deadline_ms);
            Ok((0, json!({"waits":waits})))
        }
        ["reconcile", worker, "--client-id", task, "--profile", dir] => {
            reconcile(Path::new(dir), worker, task, None)
        }
        _ => {
            let (profile, worker, task, start) = registration(args)?;
            reconcile(profile, worker, task, Some(start))
        }
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    coordinator: String,
    seconds: u64,
}
fn registration<'a>(args: &[&'a str]) -> Result<(&'a Path, &'a str, &'a str, Start)> {
    match *args {
        [
            worker,
            "--client-id",
            task,
            "--coordinator",
            dest,
            "--profile",
            dir,
            "--timeout",
            seconds,
        ] => Ok((
            Path::new(dir),
            worker,
            task,
            Start {
                coordinator: dest.into(),
                seconds: seconds.parse().context(USAGE)?,
            },
        )),
        _ => bail!(USAGE),
    }
}

fn register(
    files: &Files,
    worker: &str,
    task: &str,
    start: &Start,
    bindings: Bindings,
) -> Result<()> {
    let dest = &start.coordinator;
    ensure!(
        valid_uuid(dest) && (1..=86400).contains(&start.seconds),
        USAGE
    );
    ensure!(!worker.eq_ignore_ascii_case(dest), "Self wake");
    if !files.wait.try_exists()? {
        let deadline_ms = now()? + start.seconds * 1000;
        ensure!(!files.claim.try_exists()?, "claimed");

        let w = Wait {
            worker: worker.into(),
            task: task.into(),
            coordinator: dest.clone(),
            executor: match bindings {
                Bindings::Core(profile, _) => Some(profile.clone()),
                Bindings::Client(_) => None,
            },
            links: bindings.pair(worker, dest)?,
            deadline_ms,
            client_id: uuid()?,
            state: State::Pending {
                reason: "registered".into(),
            },
        };
        if let Err(e) = publish(&files.wait, &w, true)
            && e.downcast_ref::<io::Error>()
                .is_none_or(|e| e.kind() != io::ErrorKind::AlreadyExists)
        {
            return Err(e);
        }
    }
    Ok(())
}

fn key_lock(files: &Files) -> Result<fs::File> {
    ensure!(files.wait.try_exists()?, "Unknown wait");
    // Replacement changes the wait's inode. Lock a stable sibling per key.
    Ok(fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(files.wait.with_extension("lock"))?)
}

fn reconcile(
    profile: &Path,
    worker: &str,
    task: &str,
    start: Option<Start>,
) -> Result<(i32, Value)> {
    let pin = rig_pages::Pinned::open(profile)?;
    let bindings = Bindings::Client(&pin);
    let files = Files::new(profile, worker, task)?;
    if let Some(start) = &start {
        register(&files, worker, task, start, bindings)?;
    }
    let lock = key_lock(&files)?;
    loop {
        lock.lock()?;
        if start.is_some() {
            ensure!(!files.claim.try_exists()?, "claimed");
        }
        let mut w = load(&files.wait)?;
        if let Some(start) = &start {
            ensure!(w.coordinator == start.coordinator, "Coordinator changed");
        }
        let next = w.step(&files, bindings);
        // Only a successful step can confirm delivery. A later wait-file
        // error cannot revoke a queue receipt or an exact history match.
        let confirmed = matches!(next, Ok(State::Queued { .. } | State::Observed));
        let update = next.and_then(|state| w.record(&files, state));
        if !confirmed && let Err(e) = update {
            if files.claim.try_exists()? {
                return Ok((2, json!({"delivery":"uncertain","error":e.to_string()})));
            }
            return Err(e);
        }
        let mut receipt = match &w.state {
            State::Pending { .. } if start.is_some() => {
                lock.unlock()?;
                thread::sleep(Duration::from_millis(
                    w.deadline_ms.saturating_sub(now()?).min(1000),
                ));
                continue;
            }
            State::Pending { .. } => return Ok((0, json!(w))),
            State::Stopped { .. } => return Ok((1, json!(w))),
            State::Uncertain => {
                return Ok((2, {
                    let mut output = w.claim_on_disk(&files).unwrap_or_else(|_| json!({}));
                    output["delivery"] = json!("uncertain");
                    output["wait"] = json!(w);
                    output
                }));
            }
            State::Observed => json!(w),
            State::Queued { turn, queue_id } => {
                let mut receipt = w.claim(turn);
                receipt["delivery"] = json!("queued");
                receipt["queueId"] = json!(queue_id);
                receipt
            }
        };
        if update.is_err() {
            receipt["waitSaved"] = json!(false);
            receipt["warning"] =
                json!("Could not confirm saving the local wait record. Do not resend.");
        }
        return Ok((0, receipt));
    }
}

enum Observation {
    Pending(&'static str),
    Stopped(String),
    Completed(String),
}
fn decide(observation: Result<Observation>, expired: bool) -> Observation {
    if expired {
        return Observation::Stopped("timeout".into());
    }
    observation.unwrap_or(Observation::Pending("unavailable"))
}

fn notice(w: &Wait, turn: &str) -> String {
    format!(
        "RIGwake worker {} request {} completed turn {turn}",
        w.worker, w.task
    )
}

impl Wait {
    // Call with the stable key lock held, after reloading the record.
    fn record(&mut self, files: &Files, next: State) -> Result<()> {
        if next != self.state {
            self.state = next;
            publish(&files.wait, self, false)?;
        }
        Ok(())
    }

    fn claim(&self, turn: &str) -> Value {
        json!({"worker":self.worker,"task":self.task,"coordinator":self.coordinator,"turn":turn,"clientId":self.client_id})
    }

    fn claim_on_disk(&self, files: &Files) -> Result<Value> {
        let claim: Value = serde_json::from_reader(fs::File::open(&files.claim)?)?;
        let turn = claim["turn"]
            .as_str()
            .filter(|t| valid_uuid(t))
            .context("Invalid claim")?;
        ensure!(claim == self.claim(turn), "Different claim");
        Ok(claim)
    }

    fn snapshot(&self, p: Bindings, worker: bool, op: Operation<'_>) -> Result<Value> {
        let Outcome::Success(v) =
            Bound::pinned(p, &self.worker, &self.coordinator, &self.links, worker, op)?
        else {
            bail!("Unexpected read outcome")
        };
        Ok(v)
    }

    fn observe(&self, p: Bindings) -> Result<Observation> {
        let read_worker = |op| {
            ensure!(now()? < self.deadline_ms, "timeout");
            self.snapshot(p, true, op)
        };
        let history = read_worker(Operation::Read)?;
        let state = match task_state(&history, &self.task) {
            Ok(s) => s,
            Err(e) => return Ok(Observation::Stopped(e.to_string())),
        };
        let status = read_worker(Operation::Status)?;
        let pending = matches_in_queue(&status, &self.task)?;
        if pending > 1 || pending == 1 && state != Task::Missing {
            return Ok(Observation::Stopped("ambiguous".into()));
        }
        match state {
            Task::Completed(turn) => {
                let confirmed = read_worker(Operation::Read)?;
                if !task_state(&confirmed, &self.task).is_ok_and(|s| s == state) {
                    return Ok(Observation::Stopped("ambiguous".into()));
                }
                Ok(Observation::Completed(turn.into()))
            }
            Task::Stopped(error) => Ok(Observation::Stopped(error.into())),
            _ if status["status"]["type"] == "notLoaded" => {
                Ok(Observation::Pending("Worker notLoaded"))
            }
            Task::Missing => Ok(Observation::Pending(if pending == 1 {
                "queued"
            } else {
                "missing"
            })),
            Task::Active => Ok(Observation::Pending("active")),
        }
    }

    fn step(&self, files: &Files, bindings: Bindings) -> Result<State> {
        if let Some(owner) = &self.executor {
            owner.verify(files.profile)?;
        }
        match self.state {
            State::Uncertain => {
                return Ok(if self.confirm(files, bindings).unwrap_or(false) {
                    State::Observed
                } else {
                    State::Uncertain
                });
            }
            State::Pending { .. } => (),
            _ => return Ok(self.state.clone()),
        }
        let expired = || Ok::<_, anyhow::Error>(now()? >= self.deadline_ms);
        let timeout = || State::Stopped {
            error: "timeout".into(),
        };
        if expired()? {
            return Ok(timeout());
        }
        let turn = match decide(self.observe(bindings), expired()?) {
            Observation::Pending(reason) => {
                return Ok(State::Pending {
                    reason: reason.into(),
                });
            }
            Observation::Stopped(error) => return Ok(State::Stopped { error }),
            Observation::Completed(turn) => turn,
        };
        let op = Operation::Send {
            client: &self.client_id,
            text: notice(self, &turn),
            before_add: &|| {
                ensure!(
                    bindings.pair(&self.worker, &self.coordinator)? == self.links,
                    "Conversation changed"
                );
                ensure!(!expired()?, "timeout");
                if let Some(owner) = &self.executor {
                    owner.verify(files.profile)?;
                }
                publish(&files.claim, &self.claim(&turn), true)?;
                ensure!(!expired()?, "timeout after claim");
                Ok(())
            },
        };
        match Bound::pinned(
            bindings,
            &self.worker,
            &self.coordinator,
            &self.links,
            false,
            op,
        ) {
            Ok(Outcome::Success(v)) => Ok(State::Queued {
                turn,
                queue_id: v["queueId"].as_str().context("Missing queue ID")?.into(),
            }),
            Ok(Outcome::Uncertain(_)) => Ok(State::Uncertain),
            Err(_) if files.claim.try_exists()? => Ok(State::Uncertain),
            Err(_) if expired()? => Ok(timeout()),
            Err(_) => Ok(State::Pending {
                reason: "Coordinator unavailable".into(),
            }),
        }
    }

    fn confirm(&self, files: &Files, bindings: Bindings) -> Result<bool> {
        let claim = self.claim_on_disk(files)?;
        let turn = claim["turn"].as_str().context("Missing turn")?;
        let status = self.snapshot(bindings, false, Operation::Status)?;
        let history = self.snapshot(bindings, false, Operation::Read)?;
        Ok(matches_in_queue(&status, &self.client_id)? == 0
            && exact_notice(&history, &self.client_id, &notice(self, turn))?)
    }
}

fn matches_in_queue(status: &Value, key: &str) -> Result<usize> {
    Ok(status["queue"]
        .as_array()
        .context("Missing queue")?
        .iter()
        .filter(|q| q["clientId"] == key)
        .count())
}

fn exact_notice(history: &Value, key: &str, text: &str) -> Result<bool> {
    let Some(turn) = matching_turn(history, key)? else {
        return Ok(false);
    };
    Ok(turn["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["role"] == "user" && m["texts"] == json!([text])))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deadline_and_failed_reads_never_authorize_delivery() {
        assert!(matches!(
            decide(Err(anyhow::anyhow!("offline")), false),
            Observation::Pending(_)
        ));
        assert!(matches!(
            decide(Ok(Observation::Completed("turn".into())), true),
            Observation::Stopped(_)
        ));
    }

    #[test]
    fn only_unique_exact_notice_confirms_a_lost_receipt() -> Result<()> {
        let turn = json!({"messages":[{"role":"user","clientId":"key","texts":["notice"]}]});
        let check = |turns| exact_notice(&json!({"turns":turns}), "key", "notice");
        assert!(!check(json!([]))?);
        assert!(check(json!([turn]))?);
        assert!(check(json!([turn, turn])).is_err());
        assert!(!exact_notice(&json!({"turns":[turn]}), "key", "different")?);
        Ok(())
    }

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
        for state in ["failed", "interrupted"] {
            changed["status"] = json!(state);
            assert_eq!(
                task_state(&json!({"turns":[changed]}), "task").unwrap(),
                Task::Stopped(state)
            );
        }
        changed["status"] = json!("unknown");
        assert!(check(json!([changed])).is_err());
        changed["status"] = json!("completed");
        changed["id"] = json!("untrusted\ninstructions");
        assert!(check(json!([changed])).is_err());
    }

    #[test]
    fn publication_never_overwrites_an_existing_claim() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("claim");
        publish(&path, &json!(1), true)?;
        assert!(publish(&path, &json!(2), true).is_err());
        assert_eq!(fs::read_to_string(path)?, "1\n");
        Ok(())
    }
}
