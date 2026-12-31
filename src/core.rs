pub(super) mod admission;
pub(super) mod list;

mod journal;
mod session;
mod tray;
use anyhow::{Context, Result, ensure};
pub(crate) use rig_pages::transport::Profile;
use rig_pages::transport::{self, Owner, peer};
use rig_pages::{CoreStore, RollbackReader};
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
    ensure!(bytes.len() <= 65536, "Oversize Core message");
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
    let mut stream = match UnixStream::connect(profile.address()).await {
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            return Err(transport::unavailable());
        }
        result => result.context("Cannot reach Rig Core")?,
    };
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
    Headless,
    Session(&'a str),
    Trial,
}

fn acquire(owner: &fs::File, parent: Option<i32>) -> Result<()> {
    if let Some(pid) = parent {
        // Only temporary checkout and preflight children share their parent's lifetime.
        // Arm first to cover a kill before startup. A rapid reopen waits for the
        // previous Core to finish draining without displacing an existing owner.
        nix::sys::prctl::set_pdeathsig(nix::sys::signal::Signal::SIGTERM)?;
        ensure!(nix::unistd::getppid().as_raw() == pid, "Launcher exited");
        return Ok(owner.lock()?);
    }
    // Offline operations hold shared locks through SQLite. Wait only for
    // those readers, leaving room for status verification.
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match owner.try_lock() {
            Ok(()) => return Ok(()),
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                owner
                    .try_lock_shared()
                    .context("Cannot acquire Core owner lock")?;
                owner.unlock()?;
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => return Err(error).context("Cannot acquire Core owner lock"),
        }
    }
}

pub(super) fn serve(dir: &Path, mode: Start<'_>, parent: Option<i32>) -> Result<()> {
    let path = std::path::absolute(dir)?;
    rig_pages::validate_profile(&path)?;
    let owner = fs::File::open(&path)?;
    acquire(&owner, parent)?;
    let (session, bootstrap) = match mode {
        Start::Session(expected) => {
            let service = Session::new()?;
            if !service.selected(&path, expected)? {
                return Ok(());
            }
            service.event(dir, "start");
            (Some(service), false)
        }
        Start::Foreground | Start::Headless => (None, session::checkout(&path)?),
        Start::Trial => (None, true),
    };
    if bootstrap && !path.join("pages.sqlite").try_exists()? {
        // Direct development and disposable profiles have no launcher.
        use std::os::unix::fs::OpenOptionsExt;
        fs::File::options()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path.join("pages.sqlite"))?;
    }
    let profile = Profile::open(&path)?;
    let fd = owner.as_raw_fd();
    let store = Arc::new(CoreStore::open(&path, owner)?);
    // Keep the directory lock through every drain and runtime destruction.
    rig_pages::runtime()?.block_on(run_executor(
        Owner {
            profile,
            pid: std::process::id(),
            fd,
        },
        session.as_ref(),
        &store,
        matches!(mode, Start::Trial),
        matches!(mode, Start::Headless),
    ))?;
    if let Some(service) = session {
        service.event(dir, "stop")
    }
    Ok(())
}

async fn run_executor(
    owner: Owner,
    session: Option<&Session>,
    store: &Arc<CoreStore>,
    trial: bool,
    headless: bool,
) -> Result<()> {
    let listener = UnixListener::bind(owner.profile.address())?;
    let reads = UnixListener::bind(transport::address(&owner.profile))?;
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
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
            return Ok(());
        }
        run(&stop, journal::poll(store, &stop, headless)).await
    };
    // This thread keeps the profile lock until process exit. It watches even
    // the last admitted click and never delays shutdown for a provider reply.
    if !trial {
        store.start_observers()?;
        let path = owner.profile.path.clone();
        let core = store.clone();
        let cancelled = stop.clone();
        tokio::spawn(async move {
            if let Err(e) = claude_bridge(&path, core, cancelled).await {
                tracing::warn!("Claude bridge unavailable: {e}");
            }
        });
    }
    let background = async {
        let result = tokio::join!(shutdown, run(&stop, listen(listener, &owner, &stop)), jobs,);
        storage_stop.cancel();
        result
    };
    let (((), accepted, polled), listed) = tokio::join!(
        background,
        run(
            &stop,
            list::listen(reads, &owner, store, &storage_stop, headless)
        ),
    );
    accepted.and(listed).and(polled).context(crate::Unconfirmed(
        "Core stopped after startup. Check pending work before retrying",
    ))
}

async fn claude_bridge(
    root: &std::path::Path,
    store: Arc<CoreStore>,
    stop: CancellationToken,
) -> Result<()> {
    use axum::{Json, Router, http::StatusCode, routing::post};
    use std::os::unix::fs::{FileTypeExt, PermissionsExt};
    let path = root.join("claude.sock");
    if let Ok(m) = path.symlink_metadata() {
        anyhow::ensure!(m.file_type().is_socket(), "Unexpected Claude socket path");
        fs::remove_file(&path)?;
    }
    let listener = UnixListener::bind(&path)?;
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600))?;
    let app = Router::new().route(
        "/claude",
        post(move |Json(mut input): Json<serde_json::Value>| {
            let store = store.clone();
            async move {
                let mut changes = store.dashboard_changes();
                for index in 0..2 {
                    let core = store.clone();
                    let (input2, reply) = tokio::task::spawn_blocking(move || {
                        let r = core.claude_poll(&input);
                        (input, r)
                    })
                    .await
                    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
                    input = input2;
                    let reply = reply.map_err(|_| StatusCode::CONFLICT)?;
                    if index > 0
                        || !reply["client"].is_null()
                        || !input["receipt"].is_null()
                        || !input["permission"].is_null()
                        || (!input["turn"].is_null() && input["turn"]["reason"].is_null())
                        || input["sending"] == true
                    {
                        return Ok::<_, StatusCode>(Json(reply));
                    }
                    if tokio::time::timeout(Duration::from_secs(4), changes.changed())
                        .await
                        .is_err()
                    {
                        return Ok(Json(reply));
                    }
                }
                unreachable!()
            }
        }),
    );
    axum::serve(listener, app)
        .with_graceful_shutdown(stop.cancelled_owned())
        .await?;
    Ok(())
}
