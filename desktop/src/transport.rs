//! Shared Linux profile transport for the desktop bridge, CLI and Core.
use anyhow::{Context, Result, ensure};
use rustix::net::{SendAncillaryBuffer, SendAncillaryMessage, SendFlags, sendmsg};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, IoSlice},
    mem::MaybeUninit,
    os::{
        fd::{AsFd, AsRawFd, FromRawFd, OwnedFd, RawFd},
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

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub path: PathBuf,
    directory: [u64; 2],
    pub database: [u64; 2],
    #[serde(skip_serializing_if = "Option::is_none")]
    marker: Option<String>,
}

// Path equality normalizes separators and trailing dots. Authentication
// requires the physical spelling as well as the same underlying objects.
impl PartialEq for Profile {
    fn eq(&self, other: &Self) -> bool {
        self.path.as_os_str() == other.path.as_os_str()
            && self.directory == other.directory
            && self.database == other.database
            && self.marker == other.marker
    }
}

impl Profile {
    pub(crate) fn verify_database(&self, file: &fs::File) -> Result<()> {
        let meta = file.metadata()?;
        ensure!(
            meta.is_file() && meta.nlink() == 1 && [meta.dev(), meta.ino()] == self.database,
            "Wrong database"
        );
        Ok(())
    }

    pub(crate) fn verify_directory(&self, file: &fs::File) -> Result<()> {
        let meta = file.metadata()?;
        ensure!(
            [meta.dev(), meta.ino()] == self.directory,
            "Profile directory changed"
        );
        Ok(())
    }

    pub fn open(dir: &Path) -> Result<Self> {
        let path = std::path::absolute(dir)?;
        let marker = crate::profile::validate_root(&path)?;
        let directory = path.metadata()?;
        let database = crate::profile::database_metadata(&path.join("pages.sqlite"))?
            .context("Missing database")?;
        ensure!(directory.is_dir() && database.is_file(), "Invalid profile");
        Ok(Self {
            path,
            marker,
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

#[derive(Clone, Serialize, Deserialize, PartialEq)]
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
    #[serde(rename = "read")]
    Read(Profile),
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
    canonical(&bytes, u16::MAX as usize)
}

async fn prove(
    stream: &mut UnixStream,
    file: &fs::File,
    deadline: Instant,
    phase: &mut Failure,
) -> Result<()> {
    // A large page can fill the send buffer immediately before the proof.
    let sent = stream
        .async_io(Interest::WRITABLE, || {
            let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(1))];
            let mut control = SendAncillaryBuffer::new(&mut space);
            let files = [file.as_fd()];
            if !control.push(SendAncillaryMessage::ScmRights(&files)) {
                return Err(io::Error::other("Cannot attach database"));
            }
            if Instant::now() >= deadline {
                return Err(io::ErrorKind::TimedOut.into());
            }
            // Waiting for writable readiness cannot dispatch. Once attempted,
            // even an error or a subsequent failed half-close stays unknown.
            *phase = Failure::Unknown;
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
            Self::ListV1(profile) | Self::Pages(profile) | Self::Read(profile) => profile,
        }
    }
}

fn sibling(pid: i32, name: &str) -> Result<()> {
    let expected = std::env::current_exe()?.with_file_name(name).metadata()?;
    let actual = fs::metadata(format!("/proc/{pid}/exe"))?;
    ensure!(
        (actual.dev(), actual.ino()) == (expected.dev(), expected.ino()),
        "Wrong peer executable"
    );
    Ok(())
}

pub fn verify_owner(owner: &Owner, pid: Option<i32>, profile: &Profile) -> Result<()> {
    owner.verify(pid, profile)?;
    sibling(owner.pid.try_into()?, "rig-core")
}

enum Route {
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

enum Connection {
    Offline(fs::File),
    Online(UnixStream, Owner),
}

// SO_PEERPIDFD binds the incarnation to the socket even if the numeric PID
// is recycled before the first procfs lookup.
fn pin(socket: &UnixStream) -> Result<OwnedFd> {
    let mut fd: RawFd = -1;
    let mut len = size_of_val(&fd) as libc::socklen_t;
    // SAFETY: getsockopt writes one fresh descriptor into fd on success.
    unsafe {
        if libc::getsockopt(
            socket.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERPIDFD,
            (&raw mut fd).cast(),
            &mut len,
        ) < 0
        {
            return Err(io::Error::last_os_error().into());
        }
        Ok(OwnedFd::from_raw_fd(fd))
    }
}

fn live(process: &OwnedFd) -> Result<()> {
    let mut poll = libc::pollfd {
        fd: process.as_raw_fd(),
        events: libc::POLLIN,
        revents: 0,
    };
    // SAFETY: poll receives a single initialized entry.
    ensure!(unsafe { libc::poll(&mut poll, 1, 0) } == 0, "Peer exited");
    Ok(())
}

#[derive(Clone, Copy, PartialEq)]
pub enum StoragePeer {
    Bridge,
    Cli,
}

pub fn storage_peer(socket: &UnixStream) -> Result<StoragePeer> {
    let process = pin(socket)?;
    let pid = peer(socket)?.context("Missing peer")?;
    let role = if sibling(pid, "rig-pages").is_ok() {
        StoragePeer::Bridge
    } else {
        sibling(pid, "rig")?;
        StoragePeer::Cli
    };
    live(&process)?;
    Ok(role)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub id: String,
    pub header: Header,
}

async fn connect(request: &Request) -> Result<Connection> {
    let header = &request.header;
    use tokio::io::unix::AsyncFd;
    let profile = header.profile();
    let mut retried = false;
    loop {
        profile.verify(&profile.path)?;
        let mut socket = match route(profile).await? {
            Route::Online(socket) => socket,
            Route::Offline(lock) => return Ok(Connection::Offline(lock)),
        };
        let pid = peer(&socket)?;
        let process = pin(&socket)?;
        if header.payload_limit().is_some() {
            // Only the routing header can be repeated. The caller sends
            // operation bytes and descriptor proof after we return.
            let raw = pid.context("Missing peer")?;
            sibling(raw, "rig-core")?;
            live(&process)?;
            let started = match send(&mut socket, request).await {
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
            send(&mut socket, request).await?;
        }
        let owner: Owner = frame(&mut socket).await?;
        verify_owner(&owner, pid, profile)?;
        live(&process)?;
        return Ok(Connection::Online(socket, owner));
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Failure {
    NotDispatched,
    Rejected,
    Unknown,
}

pub type Outcome<T> = Result<T, (Failure, anyhow::Error)>;

pub const LIST_LIMIT: usize = 1024 * 1024;
const TREE_LIMIT: usize = 256 * 1024 * 1024;

pub const READ_LIMIT: usize = 8 * 1024 * 1024;
impl Header {
    pub fn payload_limit(&self) -> Option<usize> {
        match self {
            Self::ListV1(_) => None,
            Self::Read(_) => Some(64 * 1024),
            Self::Pages(_) => Some(PAGE_LIMIT),
        }
    }

    fn limit(&self) -> usize {
        match self {
            Self::ListV1(_) => LIST_LIMIT,
            Self::Pages(_) => TREE_LIMIT,
            Self::Read(_) => READ_LIMIT,
        }
    }
}

#[derive(Serialize, Deserialize)]
pub enum Rejection {
    InvalidTitle,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt<T> {
    id: String,
    owner: Owner,
    kind: String,
    result: Result<T, Rejection>,
}

struct Bounded(Vec<u8>, usize);
impl io::Write for Bounded {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > self.1 - self.0.len() {
            return Err(io::Error::other("Storage message too large"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode(value: &impl Serialize, limit: usize) -> Result<Vec<u8>> {
    let mut out = Bounded(Vec::new(), limit);
    serde_json::to_writer(&mut out, value)?;
    Ok(out.0)
}

impl Request {
    pub fn reply<T: Serialize>(
        self,
        owner: Owner,
        kind: &str,
        result: Result<T, Rejection>,
    ) -> Result<Vec<u8>> {
        encode(
            &Receipt {
                id: self.id,
                owner,
                kind: kind.into(),
                result,
            },
            self.header.limit(),
        )
    }
}

pub fn canonical<T: serde::de::DeserializeOwned + Serialize>(
    bytes: &[u8],
    limit: usize,
) -> Result<T> {
    ensure!(bytes.len() <= limit, "Oversized reply");
    let value: T =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Invalid storage reply"))?;
    ensure!(
        encode(&value, limit)? == bytes,
        "Noncanonical storage reply"
    );
    Ok(value)
}

fn decode<T: serde::de::DeserializeOwned + Serialize>(
    bytes: &[u8],
    limit: usize,
    id: &str,
    owner: &Owner,
    kind: &str,
) -> Result<Result<T, Rejection>> {
    let receipt: Receipt<T> = canonical(bytes, limit)?;
    ensure!(
        receipt.id == id && receipt.owner == *owner && receipt.kind == kind,
        "Unmatched storage reply"
    );
    Ok(receipt.result)
}

// Only this path can send proof. The timeout inherits the phase reached by
// the future, including cancellation during sendmsg or half-close.
pub async fn exchange<P: Serialize, T: serde::de::DeserializeOwned + Serialize>(
    header: Header,
    kind: &str,
    file: &fs::File,
    payload: P,
    offline: impl FnOnce(P) -> Result<Result<T, Rejection>>,
    validate: impl FnOnce(&Result<T, Rejection>) -> Result<()>,
) -> Outcome<T> {
    let mut phase = Failure::NotDispatched;
    let deadline = Instant::now() + Duration::from_secs(4);
    let attempt = async {
        let request = Request {
            id: crate::uuid()?,
            header,
        };
        let profile = request.header.profile();
        profile.verify_database(file)?;
        profile.verify(&profile.path)?;
        match connect(&request).await? {
            Connection::Offline(_lock) => {
                phase = Failure::Unknown;
                let value = offline(payload)?;
                validate(&value)?;
                profile.verify(&profile.path)?;
                Ok(value)
            }
            Connection::Online(mut socket, owner) => {
                if let Some(limit) = request.header.payload_limit() {
                    let bytes = encode(&payload, limit)?;
                    profile.verify(&profile.path)?;
                    socket.write_u32(bytes.len().try_into()?).await?;
                    socket.write_all(&bytes).await?;
                }
                profile.verify(&profile.path)?;
                prove(&mut socket, file, deadline, &mut phase).await?;
                let limit = request.header.limit();
                let mut bytes = Vec::new();
                let mut input = socket.take(limit as u64 + 1);
                let read = input.read_to_end(&mut bytes);
                if matches!(request.header, Header::ListV1(_)) {
                    tokio::time::timeout(Duration::from_secs(2), read).await??;
                } else {
                    read.await?;
                }
                let result = decode(&bytes, limit, &request.id, &owner, kind)?;
                validate(&result)?;
                profile.verify(&profile.path)?;
                ensure!(Instant::now() < deadline, "Receipt deadline");
                Ok(result)
            }
        }
    };
    match tokio::time::timeout_at(deadline, attempt)
        .await
        .unwrap_or_else(|e| Err(e.into()))
    {
        Ok(Ok(value)) => Ok(value),
        Ok(Err(Rejection::InvalidTitle)) => {
            Err((Failure::Rejected, anyhow::anyhow!("invalid title")))
        }
        Err(e) => Err((phase, e)),
    }
}

#[tokio::test]
async fn refusal_waits_for_lock_handoff_before_offline_access() -> Result<()> {
    let dir = tempfile::tempdir()?;
    fs::write(dir.path().join("pages.sqlite"), [])?;
    let header = Header::Pages(Profile::open(dir.path())?);
    let owner = fs::File::open(dir.path())?;
    owner.try_lock()?;
    let request = Request {
        id: crate::uuid()?,
        header,
    };
    let mut route = std::pin::pin!(connect(&request));
    assert!(futures_util::poll!(&mut route).is_pending());
    owner.unlock()?;
    let route = route.await?;
    assert!(matches!(route, Connection::Offline(_)));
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

#[test]
fn limits_include_envelope_and_exact_eof() -> Result<()> {
    let dir = tempfile::tempdir()?;
    fs::write(dir.path().join("pages.sqlite"), [])?;
    let profile = Profile::open(dir.path())?;
    let owner = Owner {
        profile: profile.clone(),
        pid: 10,
        fd: 5,
    };
    let request = Request {
        id: crate::uuid()?,
        header: Header::Pages(profile.clone()),
    };
    let id = request.id.clone();
    let bytes = request.reply(owner.clone(), "save", Ok(()))?;
    for limit in [bytes.len() - 1, bytes.len(), bytes.len() + 1] {
        assert_eq!(
            decode::<()>(&bytes, limit, &id, &owner, "save").is_ok(),
            limit >= bytes.len()
        );
        assert_eq!(
            encode(&"x".repeat(bytes.len() - 2), limit).is_ok(),
            limit >= bytes.len()
        );
    }
    for end in 0..bytes.len() {
        assert!(decode::<()>(&bytes[..end], TREE_LIMIT, &id, &owner, "save").is_err());
    }
    assert_eq!(Header::Pages(profile.clone()).limit(), 256 * 1024 * 1024);
    assert_eq!(Header::ListV1(profile).limit(), 1024 * 1024);
    assert_eq!(PAGE_LIMIT, 64 * 1024 * 1024);
    Ok(())
}

#[test]
fn profile_includes_optional_marker_identity() -> Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    fs::write(root.join("pages.sqlite"), [])?;
    let unmarked = Profile::open(root)?;
    let marker = root.join(".rig-profile.json");
    let mark = || -> Result<()> {
        fs::write(&marker,serde_json::json!({"version":1,"id":crate::uuid()?,"inode":root.metadata()?.ino().to_string()}).to_string())?;
        fs::set_permissions(&marker, fs::Permissions::from_mode(0o600))?;
        Ok(())
    };
    mark()?;
    assert!(unmarked.verify(root).is_err());
    let marked = Profile::open(root)?;
    mark()?;
    assert!(marked.verify(root).is_err());
    Ok(())
}

#[tokio::test]
async fn proof_wait_is_distinct_from_a_failed_attempt() -> Result<()> {
    let file = tempfile::tempfile()?;
    let (mut sender, reader) = UnixStream::pair()?;
    sender.writable().await?;
    // Fill and clear writable readiness before polling the proof.
    while sender.try_write(&[0; 8192]).is_ok() {}
    let mut phase = Failure::NotDispatched;
    let deadline = Instant::now() + Duration::from_secs(1);
    {
        let mut proof = std::pin::pin!(prove(&mut sender, &file, deadline, &mut phase));
        assert!(futures_util::poll!(&mut proof).is_pending());
    }
    assert!(matches!(phase, Failure::NotDispatched));
    drop(reader);
    assert!(
        tokio::time::timeout_at(deadline, prove(&mut sender, &file, deadline, &mut phase))
            .await?
            .is_err()
    );
    assert!(matches!(phase, Failure::Unknown));
    Ok(())
}
