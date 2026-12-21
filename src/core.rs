pub(super) mod admission;
pub(super) mod list;

mod journal;
mod tray;
use crate::wake::background;
use anyhow::{Context, Result, ensure};
use rig_pages::RollbackReader;
pub(crate) use rig_pages::transport::Profile;
use rig_pages::transport::{self, Owner, peer};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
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
    Journal { profile: Profile, rig: String },
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Request {
    Control(Control),
    Wait(background::Request),
}

#[tokio::main(flavor = "current_thread")]
pub(crate) async fn call<T: serde::de::DeserializeOwned>(
    profile: &Profile,
    request: &impl Serialize,
) -> Result<(Option<i32>, T)> {
    timeout(Duration::from_secs(4), async {
        let mut stream = UnixStream::connect(profile.address())
            .await
            .context("Cannot reach wait executor")?;
        let pid = peer(&stream)?;
        stream.write_all(&serde_json::to_vec(request)?).await?;
        stream.shutdown().await?;
        let reply: Result<T, String> = read(&mut stream).await?;
        Ok((pid, reply.map_err(anyhow::Error::msg)?))
    })
    .await?
}

pub(crate) fn status(dir: &Path, journal: Option<&str>) -> Result<(i32, Value)> {
    let profile = Profile::open(dir)?;
    let (pid, owner, failed) = if let Some(rig) = journal {
        ensure!(rig_pages::valid_uuid(rig));
        let (pid, (owner, failed)): (_, (Owner, Option<String>)) = call(
            &profile,
            &Control::Journal {
                profile: profile.clone(),
                rig: rig.into(),
            },
        )?;
        (pid, owner, failed)
    } else {
        let (pid, owner) = call(
            &profile,
            &Control::Status {
                profile: profile.clone(),
            },
        )?;
        (pid, owner, None)
    };
    owner.verify(pid, &profile)?;
    Ok((
        0,
        match journal {
            Some(rig) => json!({"rig":rig,"failed":failed}),
            None => json!({"pid":owner.pid,"profile":profile}),
        },
    ))
}

fn handle(
    owner: &Owner,
    reader: &RollbackReader,
    request: Request,
    checks: &journal::Checks,
) -> Result<Value> {
    let profile = match &request {
        Request::Control(Control::Status { profile } | Control::Journal { profile, .. }) => profile,
        Request::Wait(wait) => &wait.profile,
    };
    ensure!(*profile == owner.profile, "Wrong executor profile");
    owner.profile.verify(&owner.profile.path)?;
    match request {
        Request::Control(Control::Status { .. }) => Ok(json!(owner)),
        Request::Control(Control::Journal { rig, .. }) => Ok(json!((owner, checks.failure(&rig)))),
        Request::Wait(wait) => wait.handle(owner, reader),
    }
}

async fn exchange(
    owner: &Owner,
    reader: &RollbackReader,
    checks: &journal::Checks,
    mut stream: UnixStream,
) -> Result<()> {
    peer(&stream)?;
    let request: Request = read(&mut stream).await?;
    let reply = handle(owner, reader, request, checks).map_err(|e| e.to_string());
    stream.write_all(&serde_json::to_vec(&reply)?).await?;
    Ok(())
}

async fn listen(
    listener: UnixListener,
    owner: &Owner,
    reader: &RollbackReader,
    checks: &journal::Checks,
    stop: &CancellationToken,
) -> Result<()> {
    loop {
        let (stream, _) = tokio::select! {
            biased;
            _ = stop.cancelled() => return Ok(()),
            result = listener.accept() => result?,
        };
        let _ = timeout(
            Duration::from_secs(2),
            exchange(owner, reader, checks, stream),
        )
        .await;
    }
}

pub(super) enum Exit {
    Stopped,
    TrayQuit,
}

pub(super) fn serve(dir: &Path, supervised: bool) -> Result<Exit> {
    let profile = Profile::open(dir)?;
    let owner = fs::File::open(&profile.path)?;
    // Offline operations hold shared locks through SQLite. Wait only for
    // those readers, within the supervisor's five-second admission budget.
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match owner.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if supervised && Instant::now() < deadline => {
                owner
                    .try_lock_shared()
                    .context("Cannot acquire wait executor lock")?;
                owner.unlock()?;
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => return Err(error).context("Cannot acquire wait executor lock"),
        }
    }
    profile.verify(dir)?;
    let reader = Arc::new(RollbackReader::open(&profile.path)?);
    // Keep the directory lock through every drain and runtime destruction.
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(run_executor(
            Owner {
                profile,
                pid: std::process::id(),
                fd: owner.as_raw_fd(),
            },
            supervised,
            &reader,
        ))
}

async fn run_executor(
    owner: Owner,
    supervised: bool,
    reader: &Arc<RollbackReader>,
) -> Result<Exit> {
    let listener = UnixListener::bind(owner.profile.address())?;
    let reads = UnixListener::bind(transport::address(&owner.profile))?;
    let mut control = if supervised {
        use std::os::fd::AsFd;
        let fd = io::stdin().as_fd().try_clone_to_owned()?;
        let socket = std::os::unix::net::UnixStream::from(fd);
        socket.peer_addr()?;
        socket.set_nonblocking(true)?;
        let mut stream = UnixStream::from_std(socket)?;
        // No sweep or client admission until the parent accepts this startup.
        stream.write_all(b"1").await?;
        ensure!(stream.read_u8().await? == b'G', "Startup declined");
        Some(stream)
    } else {
        None
    };
    use tokio::signal::unix::{SignalKind, signal};
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let checks = journal::Checks::default();
    let stop = CancellationToken::new();
    let quit = CancellationToken::new();
    if supervised {
        tray::start(&owner, &stop, &quit);
    }
    let shutdown = async {
        let disconnect = async {
            if let Some(stream) = &mut control {
                let _ = stream.read_u8().await;
            } else {
                std::future::pending().await
            }
        };
        tokio::select! {
            _ = term.recv() => (),
            _ = interrupt.recv() => (),
            _ = disconnect => (),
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
    let background = async {
        let result = tokio::join!(
            shutdown,
            run(&stop, listen(listener, &owner, reader, &checks, &stop)),
            run(&stop, background::poll(&owner.profile, reader, &stop)),
            run(&stop, checks.poll(&owner.profile, reader, &stop)),
        );
        storage_stop.cancel();
        result
    };
    let (((), accepted, swept, polled), listed) = tokio::join!(
        background,
        run(&stop, list::listen(reads, &owner, reader, &storage_stop)),
    );
    accepted?;
    listed?;
    swept?;
    polled?;
    Ok(if quit.is_cancelled() {
        Exit::TrayQuit
    } else {
        Exit::Stopped
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wait_owner_requires_original_path_directory_and_database() -> Result<()> {
        let home = tempfile::tempdir()?;
        let root = home.path().canonicalize()?.join("profile");
        let moved = home.path().join("moved");
        fs::create_dir(&root)?;
        let db = root.join("pages.sqlite");
        fs::write(&db, [])?;
        let owner = Profile::open(&root)?;
        let link = home.path().join("alias");
        std::os::unix::fs::symlink(&root, &link)?;
        assert!(Profile::open(&link).is_err());
        owner.verify(&root)?;
        fs::rename(&root, &moved)?;
        assert!(owner.verify(&moved).is_err());
        fs::create_dir(&root)?;
        fs::copy(moved.join("pages.sqlite"), &db)?;
        assert!(owner.verify(&root).is_err());
        let saved = Profile::open(&root)?;
        fs::rename(&db, root.join("backup"))?;
        fs::write(&db, [])?;
        assert!(saved.verify(&root).is_err());
        Ok(())
    }
}
