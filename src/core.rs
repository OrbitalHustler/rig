pub(super) mod admission;
pub(super) mod list;

mod journal;
mod tray;
use crate::wake::background;
use anyhow::{Context, Result, ensure};
use nix::unistd::Uid;
use rig_pages::RollbackReader;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::os::unix::fs::MetadataExt;
use std::sync::Arc;
use std::{
    fs, io,
    os::fd::{AsRawFd, RawFd},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{UnixListener, UnixStream},
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Profile {
    pub(crate) path: PathBuf,
    directory: [u64; 2],
    database: [u64; 2],
}

impl Profile {
    pub(crate) fn open(dir: &Path) -> Result<Self> {
        let path = std::path::absolute(dir)?;
        rig_pages::validate_profile(&path)?;
        let directory = path.metadata()?;
        let database = path.join("pages.sqlite").symlink_metadata()?;
        ensure!(directory.is_dir() && database.is_file(), "Invalid profile");
        Ok(Self {
            path,
            directory: [directory.dev(), directory.ino()],
            database: [database.dev(), database.ino()],
        })
    }

    pub(super) fn verify(&self, dir: &Path) -> Result<()> {
        ensure!(*self == Self::open(dir)?, "Wait profile changed");
        Ok(())
    }

    fn address(&self) -> String {
        format!("\0rig-wake-{}-{}", self.directory[0], self.directory[1])
    }
}

fn peer(stream: &UnixStream) -> Result<Option<i32>> {
    let cred = stream.peer_cred()?;
    ensure!(
        cred.uid() == Uid::effective().as_raw(),
        "Wrong executor user"
    );
    Ok(cred.pid())
}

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

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Owner {
    pid: u32,
    profile: Profile,
    fd: RawFd,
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

impl Owner {
    fn verify(&self, pid: Option<i32>, profile: &Profile) -> Result<()> {
        ensure!(
            pid.is_some_and(|p| p > 0 && p as u32 == self.pid) && *profile == self.profile,
            "Wrong core owner"
        );
        profile.verify(&profile.path)?;
        let proc = PathBuf::from(format!("/proc/{}", self.pid));
        let dir = proc.join(format!("fd/{}", self.fd)).metadata()?;
        ensure!(
            dir.is_dir() && [dir.dev(), dir.ino()] == self.profile.directory,
            "Wrong core directory"
        );
        let info = fs::read_to_string(proc.join(format!("fdinfo/{}", self.fd)))?;
        // fdinfo lists granted locks for this open file description. Reject blocked (->) entries.
        let held = info.lines().any(|line| {
            let fields: Vec<_> = line.split_whitespace().collect();
            matches!(fields.as_slice(),
                ["lock:", _, "FLOCK", "ADVISORY", "WRITE", pid, _, "0", "EOF"]
                if pid.parse::<u32>() == Ok(self.pid))
        });
        ensure!(held, "Unverified core lock");
        Ok(())
    }

    fn handle(&self, request: Request, checks: &journal::Checks) -> Result<Value> {
        let profile = match &request {
            Request::Control(Control::Status { profile } | Control::Journal { profile, .. }) => {
                profile
            }
            Request::Wait(wait) => &wait.profile,
        };
        ensure!(*profile == self.profile, "Wrong executor profile");
        self.profile.verify(&self.profile.path)?;
        match request {
            Request::Control(Control::Status { .. }) => Ok(json!(self)),
            Request::Control(Control::Journal { rig, .. }) => {
                Ok(json!((self, checks.failure(&rig))))
            }
            Request::Wait(wait) => wait.handle(&self.profile),
        }
    }
}

async fn exchange(owner: &Owner, checks: &journal::Checks, mut stream: UnixStream) -> Result<()> {
    peer(&stream)?;
    let request: Request = read(&mut stream).await?;
    let reply = owner.handle(request, checks).map_err(|e| e.to_string());
    stream.write_all(&serde_json::to_vec(&reply)?).await?;
    Ok(())
}

async fn listen(
    listener: UnixListener,
    owner: &Owner,
    checks: &journal::Checks,
    stop: &CancellationToken,
) -> Result<()> {
    loop {
        let (stream, _) = tokio::select! {
            biased;
            _ = stop.cancelled() => return Ok(()),
            result = listener.accept() => result?,
        };
        let _ = timeout(Duration::from_secs(2), exchange(owner, checks, stream)).await;
    }
}

pub(super) enum Exit {
    Stopped,
    TrayQuit,
}

pub(super) fn serve(dir: &Path, supervised: bool) -> Result<Exit> {
    let profile = Profile::open(dir)?;
    let owner = fs::File::open(&profile.path)?;
    owner
        .try_lock()
        .context("Cannot acquire wait executor lock")?;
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
    let reads = UnixListener::bind(list::address(&owner.profile))?;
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

    // End admission on the first exit, including errors. Keep polling every
    // admitted operation (and the tray) until all work has finished.
    async fn run(stop: &CancellationToken, work: impl Future<Output = Result<()>>) -> Result<()> {
        let result = work.await;
        stop.cancel();
        result
    }
    let ((), accepted, listed, swept, polled) = tokio::join!(
        shutdown,
        run(&stop, listen(listener, &owner, &checks, &stop)),
        run(&stop, list::listen(reads, &owner, reader, &stop)),
        run(&stop, background::poll(&owner.profile, &stop)),
        run(&stop, checks.poll(&owner.profile, reader, &stop)),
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
