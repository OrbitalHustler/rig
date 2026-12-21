use super::*;
use rig_pages::RollbackReader;
use std::sync::Arc;

pub(super) fn request(dir: &Path, worker: &str, task: &str, start: Option<Start>) -> Result<Reply> {
    let files = Files::new(dir, worker, task);
    let profile = Profile::open(dir)?;
    register(&files, worker, task, start.as_ref(), &profile, true)?;
    let saved = load(&files.wait);
    let saved = if start.is_some() {
        saved.context(Unconfirmed(
            "Could not confirm registration. Inspect the saved wait",
        ))?
    } else {
        saved?
    };
    ensure!(
        saved.executor.is_some(),
        "Not registered with this executor"
    );
    if let Some(start) = start {
        ensure!(
            saved.coordinator == start.coordinator,
            "Coordinator changed"
        );
    }
    Ok(Reply::Success(json!(saved)))
}

pub(crate) async fn poll(
    profile: &Profile,
    reader: &Arc<RollbackReader>,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    while !stop.is_cancelled() {
        let p = profile.clone();
        let reader = Arc::clone(reader);
        let cancelled = stop.clone();
        tokio::task::spawn_blocking(move || sweep(&p, &reader, &cancelled)).await??;
        tokio::select! {
            _ = stop.cancelled() => break,
            _ = tokio::time::sleep(Duration::from_secs(1)) => (),
        }
    }
    Ok(())
}

fn sweep(
    profile: &Profile,
    reader: &RollbackReader,
    stop: &tokio_util::sync::CancellationToken,
) -> Result<()> {
    for entry in fs::read_dir(&profile.path)? {
        // Drain an admitted delivery and its receipt, never the entire backlog.
        if stop.is_cancelled() {
            break;
        }
        let path = entry?.path();
        if wait_record(&path) && check(profile, reader, &path).is_err() {
            eprintln!("Could not reconcile a wait");
        }
    }
    Ok(())
}

fn check(profile: &Profile, reader: &RollbackReader, path: &Path) -> Result<()> {
    let pending = |w: &Wait| w.executor.is_some() && matches!(w.state, State::Pending { .. });
    let w = load(path)?;
    if !pending(&w) {
        return Ok(());
    }
    let files = Files::new(&profile.path, &w.worker, &w.task);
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
