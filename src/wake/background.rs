use super::*;
use crate::core;
use rig_pages::RollbackReader;
use rig_pages::transport::{Owner, verify_owner};
use std::sync::Arc;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    pub(crate) profile: Profile,
    worker: String,
    task: String,
    start: Option<Start>,
}

pub(super) fn request(
    dir: &Path,
    worker: &str,
    task: &str,
    start: Option<Start>,
) -> Result<(i32, Value)> {
    let profile = Profile::open(dir)?;
    let request = Request {
        profile,
        worker: worker.into(),
        task: task.into(),
        start,
    };
    let (pid, (owner, reply)): (_, (Owner, Wait)) = core::call(&request.profile, &request)?;
    verify_owner(&owner, pid, &request.profile)?;
    let files = Files::new(&request.profile.path, worker, task)?;
    let saved = request.saved(&files)?;
    // A sweep can advance state or publish a claim while the reply is in flight.
    ensure!(
        reply.worker == saved.worker
            && reply.task == saved.task
            && reply.coordinator == saved.coordinator
            && reply.executor == saved.executor
            && reply.links == saved.links
            && reply.deadline_ms == saved.deadline_ms
            && reply.client_id == saved.client_id,
        "Wrong executor reply"
    );
    request.profile.verify(dir)?;
    Ok((0, json!(saved)))
}

impl Request {
    pub(crate) fn handle(&self, owner: &Owner, reader: &RollbackReader) -> Result<Value> {
        let files = Files::new(&owner.profile.path, &self.worker, &self.task)?;
        if let Some(start) = &self.start {
            register(
                &files,
                &self.worker,
                &self.task,
                start,
                Bindings::Core(&owner.profile, reader),
            )?;
        }
        Ok(json!((owner, self.saved(&files)?)))
    }

    fn saved(&self, files: &Files<'_>) -> Result<Wait> {
        ensure!(files.wait.try_exists()?, "Unknown wait");
        let w = load(&files.wait)?;
        ensure!(
            w.executor.as_ref() == Some(&self.profile),
            "Not registered with this executor"
        );
        if let Some(start) = &self.start {
            ensure!(w.coordinator == start.coordinator, "Coordinator changed");
        }
        Ok(w)
    }
}

pub(crate) async fn poll(
    profile: &Profile,
    reader: &Arc<RollbackReader>,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    while !stop.is_cancelled() {
        let p = profile.clone();
        let reader = Arc::clone(reader);
        tokio::task::spawn_blocking(move || sweep(&p, &reader)).await??;
        tokio::select! {
            _ = stop.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(1)) => (),
        }
    }
    Ok(())
}

fn sweep(profile: &Profile, reader: &RollbackReader) -> Result<()> {
    profile.verify(&profile.path)?;
    for entry in fs::read_dir(&profile.path)? {
        let path = entry?.path();
        if wait_record(&path) && check(profile, reader, &path).is_err() {
            eprintln!("Could not reconcile a wait");
        }
    }
    Ok(())
}

fn check(profile: &Profile, reader: &RollbackReader, path: &Path) -> Result<()> {
    let pending =
        |w: &Wait| w.executor.as_ref() == Some(profile) && matches!(w.state, State::Pending { .. });
    let w = load(path)?;
    if !pending(&w) {
        return Ok(());
    }
    let files = Files::new(&profile.path, &w.worker, &w.task)?;
    let lock = key_lock(&files)?;
    match lock.try_lock() {
        Ok(()) => (),
        Err(fs::TryLockError::WouldBlock) => return Ok(()),
        Err(e) => return Err(e.into()),
    }
    let mut current = load(path)?;
    if pending(&current) {
        let next = current.step(&files, Bindings::Core(profile, reader))?;
        current.record(&files, next)?;
    }
    Ok(())
}
