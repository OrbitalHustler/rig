use super::*;
use crate::core;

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
    let (_, wait): (_, Wait) = core::call(&request.profile, &request)?;
    ensure!(
        wait.executor.as_ref() == Some(&request.profile)
            && wait.worker == worker
            && wait.task == task,
        "Wrong executor reply"
    );
    Ok((0, json!(wait)))
}

impl Request {
    pub(crate) fn handle(self, owner: &Profile) -> Result<Value> {
        let Request {
            worker,
            task,
            start,
            ..
        } = self;
        let files = Files::new(&owner.path, &worker, &task)?;
        if let Some(start) = &start {
            register(&files, &worker, &task, start, Some(owner.clone()))?;
        }
        ensure!(files.wait.try_exists()?, "Unknown wait");
        let w = load(&files.wait)?;
        ensure!(
            w.executor.as_ref() == Some(owner),
            "Not registered with this executor"
        );
        if let Some(start) = start {
            ensure!(w.coordinator == start.coordinator, "Coordinator changed");
        }
        Ok(json!(w))
    }
}

pub(crate) async fn poll(
    profile: &Profile,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    while !stop.is_cancelled() {
        let p = profile.clone();
        tokio::task::spawn_blocking(move || sweep(&p)).await??;
        tokio::select! {
            _ = stop.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(1)) => (),
        }
    }
    Ok(())
}

fn sweep(profile: &Profile) -> Result<()> {
    profile.verify(&profile.path)?;
    for entry in fs::read_dir(&profile.path)? {
        let path = entry?.path();
        if wait_record(&path) && check(profile, &path).is_err() {
            eprintln!("Could not reconcile a wait");
        }
    }
    Ok(())
}

fn check(profile: &Profile, path: &Path) -> Result<()> {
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
        current.advance(&files)?;
    }
    Ok(())
}
