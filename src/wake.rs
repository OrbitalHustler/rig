pub(crate) mod background;
use crate::{Reply, Unconfirmed, core::Profile};
use anyhow::{Context, Result, bail, ensure};
use rig_pages::{
    Bindings, Bound, CoreStore, MessageOperation as Operation, Outcome, Wake, transport::Failure,
    uuid, valid_uuid,
};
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

pub(super) const USAGE: &str = "rig wake serve --profile DIR | rig wake inspect WORKER --client-id TASK --profile DIR | rig wake [submit] WORKER --client-id TASK --coordinator ID --profile DIR --timeout SECONDS (1..86400) | rig wake list --profile DIR | rig wake reconcile WORKER --client-id TASK --profile DIR";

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
    // Core can already see a new registration even if directory sync fails.
    fs::File::open(dir)
        .and_then(|dir| dir.sync_all())
        .context(Unconfirmed(
            "Could not confirm publication. Inspect the saved wait",
        ))
}

struct Files {
    wait: PathBuf,
    claim: PathBuf,
}
impl Files {
    fn new(profile: &Path, worker: &str, task: &str) -> Self {
        Self {
            wait: profile.join(format!(".wait-{worker}-{task}.json")),
            claim: profile.join(format!(".wake-{worker}-{task}.json")),
        }
    }
}

fn wait_record(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with(".wait-") && name.ends_with(".json"))
}

fn load(path: &Path) -> Result<Wait> {
    let mut w: Wait = serde_json::from_reader(fs::File::open(path)?)?;
    let files = Files::new(
        path.parent().context("Missing profile")?,
        &w.worker,
        &w.task,
    );
    // A crash can leave the wait pending after permanent publication.
    if files.claim.try_exists()? && matches!(w.state, State::Pending { .. } | State::Stopped { .. })
    {
        w.state = State::Uncertain;
    }
    Ok(w)
}

pub(crate) fn watch(args: &[&str]) -> Result<Reply> {
    match *args {
        ["serve", "--profile", _] => {
            use std::os::unix::process::CommandExt;
            let core = env::current_exe()?.with_file_name("rig-core");
            Err(std::process::Command::new(core).args(args).exec())
                .context("Cannot start sibling rig-core")
        }
        [
            op @ ("inspect" | "reconcile"),
            worker,
            "--client-id",
            task,
            "--profile",
            dir,
        ] => {
            ensure!(
                !dir.is_empty() && valid_uuid(worker) && valid_uuid(task),
                USAGE
            );
            if op == "inspect" {
                background::request(Path::new(dir), worker, task, None)
            } else {
                reconcile(Path::new(dir), worker, task, None)
            }
        }
        ["submit", ref rest @ ..] => {
            let (profile, worker, task, start) = registration(rest)?;
            background::request(profile, worker, task, Some(start))
        }
        ["list", "--profile", dir] => {
            ensure!(!dir.is_empty(), USAGE);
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
            Ok(Reply::Success(json!({"waits":waits})))
        }
        _ => {
            let (profile, worker, task, start) = registration(args)?;
            reconcile(profile, worker, task, Some(start))
        }
    }
}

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
        ] => {
            let seconds = seconds.parse().context(USAGE)?;
            ensure!(
                !dir.is_empty()
                    && valid_uuid(worker)
                    && valid_uuid(task)
                    && valid_uuid(dest)
                    && (1..=86400).contains(&seconds),
                USAGE
            );
            ensure!(!worker.eq_ignore_ascii_case(dest), "Self wake");
            Ok((
                Path::new(dir),
                worker,
                task,
                Start {
                    coordinator: dest.into(),
                    seconds,
                },
            ))
        }
        _ => bail!(USAGE),
    }
}

fn register(
    files: &Files,
    worker: &str,
    task: &str,
    start: Option<&Start>,
    profile: &Profile,
    background: bool,
) -> Result<()> {
    // Only the first registration reads the pair, always with the caller's
    // permissions. Replay keeps the original recipient and deadline.
    let new = if let Some(start) = start
        && !files.wait.try_exists()?
    {
        ensure!(!files.claim.try_exists()?, "claimed");
        Some(Wait {
            worker: worker.into(),
            task: task.into(),
            coordinator: start.coordinator.clone(),
            deadline_ms: now()? + start.seconds * 1000,
            links: Bindings::Client(profile).pair(worker, &start.coordinator)?,
            executor: background.then(|| profile.clone()),
            client_id: uuid()?,
            state: State::Pending {
                reason: "registered".into(),
            },
        })
    } else {
        None
    };
    // Verify the live owner after any storage wait and before publication.
    if background {
        let (pid, owner) = crate::core::owner_status(profile)?;
        rig_pages::transport::verify_owner(&owner, pid, profile)?;
    }
    if let Some(wait) = new {
        match publish(&files.wait, &wait, true) {
            Ok(()) => return Ok(()),
            Err(e)
                if e.downcast_ref::<io::Error>()
                    .is_some_and(|e| e.kind() == io::ErrorKind::AlreadyExists) => {}
            Err(e) => return Err(e),
        }
    }
    // Another writer can exit between publishing the name and syncing it.
    ensure!(files.wait.try_exists()?, "Unknown wait");
    fs::File::open(&profile.path)
        .and_then(|dir| dir.sync_all())
        .context("Cannot sync the saved wait")
}

fn key_lock(files: &Files) -> Result<fs::File> {
    // Replacement changes the wait's inode. Lock a stable sibling per key.
    Ok(fs::File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(files.wait.with_extension("lock"))?)
}

fn reconcile(profile: &Path, worker: &str, task: &str, start: Option<Start>) -> Result<Reply> {
    let store = Profile::open(profile)?;
    let files = Files::new(profile, worker, task);
    register(&files, worker, task, start.as_ref(), &store, false)?;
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
        let next = w.step(&files, &store, None);
        // Only a successful step can confirm delivery. A later wait-file
        // error cannot revoke a queue receipt or an exact history match.
        let confirmed = matches!(next, Ok(State::Queued { .. } | State::Observed));
        let update = next.and_then(|state| w.record(&files, state));
        if !confirmed && let Err(e) = update {
            if files.claim.try_exists()? {
                return Ok(Reply::Failed(
                    Failure::Unknown,
                    json!({"delivery":"uncertain","error":e.to_string()}),
                ));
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
            State::Pending { .. } => return Ok(Reply::Success(json!(w))),
            State::Stopped { .. } => return Ok(Reply::Failed(Failure::NotDispatched, json!(w))),
            State::Uncertain => {
                let mut output = w.claim_on_disk(&files).unwrap_or_else(|_| json!({}));
                if let Some(turn) = output["turn"].as_str() {
                    output["text"] = json!(w.wake(turn).text());
                }
                output["delivery"] = json!("uncertain");
                output["error"] =
                    json!("Could not confirm wake delivery. Check coordinator history.");
                output["wait"] = json!(w);
                return Ok(Reply::Failed(Failure::Unknown, output));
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
        return Ok(Reply::Success(receipt));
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
        self.wake(turn).claim()
    }
    fn wake(&self, turn: &str) -> Wake {
        Wake {
            worker: self.worker.clone(),
            task: self.task.clone(),
            coordinator: self.coordinator.clone(),
            turn: turn.into(),
            client: self.client_id.clone(),
            deadline: self.deadline_ms,
            links: self.links.clone(),
        }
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
        let Outcome::Success(v) = p.execute(&self.worker, &self.coordinator, worker, op)? else {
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

    fn step(&self, files: &Files, profile: &Profile, core: Option<&CoreStore>) -> Result<State> {
        let bindings = match core {
            Some(store) => Bindings::Core(profile, &store.reader),
            None => Bindings::Client(profile),
        };
        let submit = |turn: &str, recover: bool| {
            ensure!(
                bindings.pair(&self.worker, &self.coordinator)? == self.links,
                "Conversation changed"
            );
            self.wake(turn).submit(profile, core, recover)
        };
        match self.state {
            State::Uncertain => {
                let claim = self.claim_on_disk(files)?;
                let turn = claim["turn"].as_str().context("Missing turn")?;
                if let Ok(v) = submit(turn, true) {
                    if v["delivery"] == "expired" {
                        return Ok(State::Stopped {
                            error: "timeout".into(),
                        });
                    }
                    if let Some(queue_id) = v["queueId"].as_str() {
                        return Ok(State::Queued {
                            turn: turn.into(),
                            queue_id: queue_id.into(),
                        });
                    }
                }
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
        match submit(&turn, false) {
            Ok(v) if v["delivery"] == "queued" => Ok(State::Queued {
                turn,
                queue_id: v["queueId"].as_str().context("Missing queue ID")?.into(),
            }),
            Ok(_) => Ok(State::Uncertain),
            Err(e)
                if e.to_string()
                    .contains("Could not save the local wake claim") =>
            {
                Err(e)
            }
            Err(e) if e.to_string().contains("Wake expired") => Ok(timeout()),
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
            && exact_notice(&history, &self.client_id, &self.wake(turn).text())?)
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
