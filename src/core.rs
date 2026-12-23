pub(super) mod admission;
pub(super) mod list;

mod journal;
mod session;
mod tray;
use crate::wake::background;
use anyhow::{Context, Result, ensure};
use rig_pages::RollbackReader;
pub(crate) use rig_pages::transport::Profile;
use rig_pages::transport::{self, Owner, peer};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use session::Session;
use std::sync::Arc;
use std::{
    fs, io,
    os::fd::AsRawFd,
    path::Path,
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

async fn read<T: serde::de::DeserializeOwned>(stream: &mut UnixStream) -> Result<T> {
    let mut bytes = Vec::new();
    stream.take(65537).read_to_end(&mut bytes).await?;
    ensure!(bytes.len() <= 65536, "Oversize wake message");
    Ok(serde_json::from_slice(&bytes)?)
}

// One bounded, half-closed JSON request per connection. No provider operations on the listener.
#[derive(Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Control {
    Status { profile: Profile },
}

pub(crate) fn owner_status(profile: &Profile) -> Result<(Option<i32>, Owner)> {
    rig_pages::runtime()?
        .block_on(async { timeout(Duration::from_secs(4), query_owner(profile)).await? })
}

async fn query_owner(profile: &Profile) -> Result<(Option<i32>, Owner)> {
    let request = Control::Status {
        profile: profile.clone(),
    };
    let mut stream = UnixStream::connect(profile.address())
        .await
        .context("Cannot reach wait executor")?;
    let pid = peer(&stream)?;
    stream.write_all(&serde_json::to_vec(&request)?).await?;
    stream.shutdown().await?;
    let reply: Result<Owner, String> = read(&mut stream).await?;
    Ok((pid, reply.map_err(anyhow::Error::msg)?))
}

pub(crate) fn status(dir: &Path) -> Result<Value> {
    let profile = Profile::open(dir)?;
    let (pid, owner) = owner_status(&profile)?;
    owner.verify(pid, &profile)?;
    Ok(json!({"pid":owner.pid,"profile":profile}))
}

async fn exchange(owner: &Owner, mut stream: UnixStream) -> Result<()> {
    peer(&stream)?;
    let Control::Status { profile } = read(&mut stream).await?;
    let reply = if profile == owner.profile {
        Ok(owner)
    } else {
        Err("Wrong executor profile")
    };
    stream.write_all(&serde_json::to_vec(&reply)?).await?;
    Ok(())
}

async fn listen(listener: UnixListener, owner: &Owner, stop: &CancellationToken) -> Result<()> {
    loop {
        let (stream, _) = tokio::select! {
            biased;
            _ = stop.cancelled() => return Ok(()),
            result = listener.accept() => result?,
        };
        let _ = timeout(Duration::from_secs(2), exchange(owner, stream)).await;
    }
}

pub(super) enum Start<'a> {
    Foreground,
    Session(&'a str),
    Trial,
}

pub(super) fn serve(dir: &Path, mode: Start<'_>) -> Result<()> {
    let profile = Profile::open(dir)?;
    let owner = fs::File::open(&profile.path)?;
    // Offline operations hold shared locks through SQLite. Wait only for
    // those readers, leaving room for status verification.
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match owner.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                owner
                    .try_lock_shared()
                    .context("Cannot acquire wait executor lock")?;
                owner.unlock()?;
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => return Err(error).context("Cannot acquire wait executor lock"),
        }
    }
    let session = match mode {
        Start::Session(expected) => {
            let service = Session::new()?;
            if !service.selected(&profile.path, expected)? {
                return Ok(());
            }
            service.event(dir, "start");
            Some(service)
        }
        Start::Foreground => {
            session::check_foreground(&profile.path)?;
            None
        }
        Start::Trial => None,
    };
    let reader = Arc::new(RollbackReader::open_owner(&profile.path)?);
    // Keep the directory lock through every drain and runtime destruction.
    rig_pages::runtime()?.block_on(run_executor(
        Owner {
            profile,
            pid: std::process::id(),
            fd: owner.as_raw_fd(),
        },
        session.as_ref(),
        &reader,
        matches!(mode, Start::Trial),
    ))?;
    if let Some(service) = session {
        service.event(dir, "stop")
    }
    Ok(())
}

async fn run_executor(
    owner: Owner,
    session: Option<&Session>,
    reader: &Arc<RollbackReader>,
    trial: bool,
) -> Result<()> {
    let listener = UnixListener::bind(owner.profile.address())?;
    let reads = UnixListener::bind(transport::address(&owner.profile))?;
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let checks = Arc::new(journal::Checks::default());
    let stop = CancellationToken::new();
    if let Some(session) = session {
        tray::start(&owner, &stop, session);
        session.event(&owner.profile.path, "ready");
    }
    let shutdown = async {
        tokio::select! {
            _ = term.recv() => (),
            _ = interrupt.recv() => (),
            _ = stop.cancelled() => (),
        }
        stop.cancel();
    };

    // Any listener or job failure starts shutdown, including storage failure.
    async fn run(stop: &CancellationToken, work: impl Future<Output = Result<()>>) -> Result<()> {
        let result = work.await;
        stop.cancel();
        result
    }
    // Keep serving the editor under the same exclusive lock while jobs drain.
    // Then stop accepting storage and finish its last admitted exchange.
    let storage_stop = CancellationToken::new();
    // A disposable installation proof has storage but no automatic work.
    // It exits before selection and can never be promoted to a session.
    let jobs = async {
        if trial {
            return (Ok(()), Ok(()));
        }
        tokio::join!(
            run(&stop, background::poll(&owner.profile, reader, &stop)),
            run(&stop, checks.poll(&owner.profile, reader, &stop)),
        )
    };
    let background = async {
        let result = tokio::join!(shutdown, run(&stop, listen(listener, &owner, &stop)), jobs,);
        storage_stop.cancel();
        result
    };
    let (((), accepted, (swept, polled)), listed) = tokio::join!(
        background,
        run(
            &stop,
            list::listen(reads, &owner, reader, &checks, &stop, &storage_stop)
        ),
    );
    accepted
        .and(listed)
        .and(swept)
        .and(polled)
        .context(crate::Unconfirmed(
            "Core stopped after startup. Check pending work before retrying",
        ))
}
