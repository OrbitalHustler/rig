//! Shared Linux profile transport for the desktop bridge, CLI and Core.
use anyhow::{Context, Result, ensure};
use rustix::net::{SendAncillaryBuffer, SendAncillaryMessage, SendFlags, sendmsg};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, IoSlice},
    mem::MaybeUninit,
    os::{
        fd::{AsFd, RawFd},
        unix::fs::MetadataExt,
    },
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt, Interest},
    net::UnixStream,
    time::{Instant, sleep},
};

#[derive(Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub path: PathBuf,
    directory: [u64; 2],
    pub database: [u64; 2],
}

impl Profile {
    pub fn open(dir: &Path) -> Result<Self> {
        let path = std::path::absolute(dir)?;
        crate::validate_profile(&path)?;
        let directory = path.metadata()?;
        let database = path.join("pages.sqlite").symlink_metadata()?;
        ensure!(directory.is_dir() && database.is_file(), "Invalid profile");
        Ok(Self {
            path,
            directory: [directory.dev(), directory.ino()],
            database: [database.dev(), database.ino()],
        })
    }

    pub fn verify(&self, dir: &Path) -> Result<()> {
        ensure!(*self == Self::open(dir)?, "Wait profile changed");
        Ok(())
    }

    pub fn address(&self) -> String {
        format!("\0rig-wake-{}-{}", self.directory[0], self.directory[1])
    }
}

pub fn peer(stream: &UnixStream) -> Result<Option<i32>> {
    let cred = stream.peer_cred()?;
    ensure!(
        cred.uid() == rustix::process::geteuid().as_raw(),
        "Wrong executor user"
    );
    Ok(cred.pid())
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Owner {
    pub pid: u32,
    pub profile: Profile,
    pub fd: RawFd,
}

impl Owner {
    pub fn verify(&self, pid: Option<i32>, profile: &Profile) -> Result<()> {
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
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum Header {
    #[serde(rename = "conversation_list_v1")]
    ListV1(Profile),
    #[serde(rename = "pages")]
    Pages(Profile),
}

pub fn address(profile: &Profile) -> String {
    format!(
        "\0rig-read-{}-{}",
        profile.directory[0], profile.directory[1]
    )
}

pub async fn send(stream: &mut UnixStream, message: &impl Serialize) -> Result<()> {
    let bytes = serde_json::to_vec(message)?;
    stream.write_u16(bytes.len().try_into()?).await?;
    stream.write_all(&bytes).await?;
    Ok(())
}

pub async fn frame<T: serde::de::DeserializeOwned + Serialize>(
    stream: &mut UnixStream,
) -> Result<T> {
    let mut bytes = vec![0; stream.read_u16().await? as usize];
    stream.read_exact(&mut bytes).await?;
    let value: T = serde_json::from_slice(&bytes)?;
    ensure!(serde_json::to_vec(&value)? == bytes, "Invalid frame");
    Ok(value)
}

pub async fn prove(stream: &mut UnixStream, file: &fs::File) -> Result<()> {
    // A large page can fill the send buffer immediately before the proof.
    let sent = stream
        .async_io(Interest::WRITABLE, || {
            let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
            let mut control = SendAncillaryBuffer::new(&mut space);
            let files = [file.as_fd()];
            if !control.push(SendAncillaryMessage::ScmRights(&files)) {
                return Err(io::Error::other("Cannot attach database"));
            }
            sendmsg(
                &*stream,
                &[IoSlice::new(b"R")],
                &mut control,
                SendFlags::NOSIGNAL,
            )
            .map_err(Into::into)
        })
        .await?;
    ensure!(sent == 1);
    stream.shutdown().await?;
    Ok(())
}

pub const PAGE_LIMIT: usize = 64 * 1024 * 1024;

impl Header {
    pub fn profile(&self) -> &Profile {
        match self {
            Self::ListV1(profile) | Self::Pages(profile) => profile,
        }
    }
}

pub fn sibling(pid: i32, name: &str) -> Result<()> {
    let expected = std::env::current_exe()?.with_file_name(name).metadata()?;
    let actual = fs::metadata(format!("/proc/{pid}/exe"))?;
    ensure!(
        (actual.dev(), actual.ino()) == (expected.dev(), expected.ino()),
        "Wrong peer executable"
    );
    Ok(())
}

pub enum Route {
    Offline(fs::File),
    Online(UnixStream),
}

async fn route(profile: &Profile) -> Result<Route> {
    // Retry only before dispatch, across the brief gap between the
    // directory lock changing hands and the listener binding or closing.
    let deadline = Instant::now() + Duration::from_millis(250);
    loop {
        match UnixStream::connect(address(profile)).await {
            Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => (),
            other => return Ok(Route::Online(other?)),
        }
        let lock = fs::File::open(&profile.path)?;
        match lock.try_lock_shared() {
            Ok(()) => {
                profile.verify(&profile.path)?;
                return Ok(Route::Offline(lock));
            }
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                sleep(Duration::from_millis(10)).await;
            }
            Err(error) => return Err(error).context("Core unavailable"),
        }
    }
}

// Peek so a truncated greeting can never be mistaken for an empty disconnect.
async fn greeting_started(socket: &UnixStream) -> io::Result<bool> {
    use rustix::net::{RecvFlags, recv};
    socket
        .async_io(Interest::READABLE, || {
            recv(socket, &mut [0u8][..], RecvFlags::PEEK)
                .map(|(_, n)| n != 0)
                .map_err(Into::into)
        })
        .await
}

fn disconnected(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset
    )
}

pub async fn connect(header: &Header) -> Result<Route> {
    use rustix::process::{Pid, PidfdFlags, pidfd_open};
    use tokio::io::unix::AsyncFd;
    let profile = header.profile();
    let mut retried = false;
    loop {
        let mut socket = match route(profile).await? {
            Route::Online(socket) => socket,
            offline => return Ok(offline),
        };
        let pid = peer(&socket)?;
        if matches!(header, Header::Pages(_)) {
            // Only the routing header can be repeated. The caller sends
            // operation bytes and descriptor proof after we return.
            let raw = pid.context("Missing peer")?;
            let process = pidfd_open(
                Pid::from_raw(raw).context("Invalid PID")?,
                PidfdFlags::empty(),
            )?;
            sibling(raw, "rig-core")?;
            let started = match send(&mut socket, header).await {
                Ok(()) => greeting_started(&socket).await,
                Err(e) => Err(e.downcast::<io::Error>()?),
            };
            match started {
                Ok(true) => (),
                Err(e) if !disconnected(&e) => return Err(e.into()),
                _ => {
                    ensure!(!retried, "Replacement Core disconnected");
                    drop(socket);
                    // SAFETY: AsyncFd owns this unique pidfd until drop.
                    let exit = unsafe { AsyncFd::register(process) }?;
                    let _ready =
                        tokio::time::timeout(Duration::from_millis(250), exit.readable()).await??;
                    retried = true;
                    continue;
                }
            }
        } else {
            send(&mut socket, header).await?;
        }
        let owner: Owner = frame(&mut socket).await?;
        verify_owner(&owner, pid, profile)?;
        return Ok(Route::Online(socket));
    }
}

pub fn verify_owner(owner: &Owner, pid: Option<i32>, profile: &Profile) -> Result<()> {
    owner.verify(pid, profile)?;
    sibling(owner.pid.try_into()?, "rig-core")
}

#[tokio::test]
async fn refusal_waits_for_lock_handoff_before_offline_access() -> Result<()> {
    let dir = tempfile::tempdir()?;
    fs::write(dir.path().join("pages.sqlite"), [])?;
    let header = Header::Pages(Profile::open(dir.path())?);
    let owner = fs::File::open(dir.path())?;
    owner.try_lock()?;
    let mut route = std::pin::pin!(connect(&header));
    assert!(futures_util::poll!(&mut route).is_pending());
    owner.unlock()?;
    let route = route.await?;
    assert!(matches!(route, Route::Offline(_)));
    assert!(matches!(
        owner.try_lock(),
        Err(fs::TryLockError::WouldBlock)
    ));
    Ok(())
}

#[tokio::test]
async fn only_empty_disconnect_precedes_the_greeting() -> Result<()> {
    for bytes in [&b""[..], &[0], &[0, 1, b'{']] {
        let (mut client, mut server) = UnixStream::pair()?;
        server.write_all(bytes).await?;
        server.shutdown().await?;
        assert_eq!(greeting_started(&client).await?, !bytes.is_empty());
        assert!(frame::<Owner>(&mut client).await.is_err());
    }
    Ok(())
}
