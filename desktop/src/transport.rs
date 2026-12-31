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
}

// Path equality normalizes separators and trailing dots. Authentication
// requires the physical spelling as well as the same underlying objects.
impl PartialEq for Profile {
    fn eq(&self, other: &Self) -> bool {
        self.path.as_os_str() == other.path.as_os_str()
            && self.directory == other.directory
            && self.database == other.database
    }
}

impl Profile {
    pub fn open(dir: &Path) -> Result<Self> {
        let path = std::path::absolute(dir)?;
        let directory = crate::profile::validate_root(&path)?;
        Self::from_root(path, directory)
    }

    pub(crate) fn from_root(path: PathBuf, directory: fs::Metadata) -> Result<Self> {
        let database = crate::profile::database_metadata(&path.join("pages.sqlite"))?
            .context("Missing database")?;
        Ok(Self {
            path,
            directory: [directory.dev(), directory.ino()],
            database: [database.dev(), database.ino()],
        })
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
    #[serde(rename = "window")]
    Window(Profile),
    #[serde(rename = "relay_v1")]
    Relay(Profile),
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

pub async fn frame<T: serde::de::DeserializeOwned>(stream: &mut UnixStream) -> Result<T> {
    let mut bytes = vec![0; stream.read_u16().await? as usize];
    stream.read_exact(&mut bytes).await?;
    Ok(serde_json::from_slice(&bytes)?)
}

fn send_proof(
    stream: &UnixStream,
    file: &fs::File,
    grant: Option<&fs::File>,
    deadline: Instant,
    phase: &mut Failure,
) -> io::Result<usize> {
    let mut space = [MaybeUninit::uninit(); rustix::cmsg_space!(ScmRights(2))];
    let mut control = SendAncillaryBuffer::new(&mut space);
    let files = [file.as_fd(), grant.unwrap_or(file).as_fd()];
    let count = if grant.is_some() { 2 } else { 1 };
    if !control.push(SendAncillaryMessage::ScmRights(&files[..count])) {
        return Err(io::Error::other("Cannot attach database"));
    }
    if Instant::now() >= deadline {
        return Err(io::ErrorKind::TimedOut.into());
    }
    // Waiting for writable readiness cannot dispatch. Once attempted,
    // even an error or a subsequent failed half-close stays unknown.
    *phase = Failure::Unknown;
    sendmsg(
        stream,
        &[IoSlice::new(b"R")],
        &mut control,
        SendFlags::NOSIGNAL,
    )
    .map_err(Into::into)
}

async fn prove(
    stream: &mut UnixStream,
    file: &fs::File,
    grant: Option<&fs::File>,
    deadline: Instant,
    phase: &mut Failure,
) -> Result<()> {
    // A large page can fill the send buffer immediately before the proof.
    let sent = stream
        .async_io(Interest::WRITABLE, || {
            send_proof(stream, file, grant, deadline, phase)
        })
        .await?;
    ensure!(sent == 1);

    Ok(())
}

pub const PAGE_LIMIT: usize = 64 * 1024 * 1024;

impl Header {
    pub fn profile(&self) -> &Profile {
        match self {
            Self::Window(profile)
            | Self::Relay(profile)
            | Self::ListV1(profile)
            | Self::Pages(profile)
            | Self::Read(profile) => profile,
        }
    }
}

fn sibling(pid: i32, name: &str) -> Result<()> {
    same_executable(pid, &std::env::current_exe()?.with_file_name(name))
}

fn same_executable(pid: i32, path: &Path) -> Result<()> {
    let expected = path.metadata()?;
    let actual = fs::metadata(format!("/proc/{pid}/exe"))?;
    ensure!(
        (actual.dev(), actual.ino()) == (expected.dev(), expected.ino()),
        "{}",
        if crate::installed_release(path)?.is_some() {
            "Rig releases differ. After the update, run ~/.local/bin/rig whoami in the original folder. Check the original request before retrying."
        } else {
            "Rig builds differ. Start Core and run rig whoami from the same build in the original folder."
        }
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

pub fn unavailable() -> anyhow::Error {
    Refusal("Rig Core is unavailable, so open Rig and try again.".into()).into()
}

async fn route(profile: &Profile) -> Result<Route> {
    // Retry only before dispatch, across the brief gap between the
    // directory lock changing hands and the listener binding or closing.
    let deadline = Instant::now() + Duration::from_millis(250);
    loop {
        match UnixStream::connect(address(profile)).await {
            Err(e) if e.kind() == io::ErrorKind::ConnectionRefused => (),
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                return Err(e).context("Rig Core socket access is restricted");
            }
            other => return Ok(Route::Online(other?)),
        }
        let lock = fs::File::open(&profile.path)?;
        match lock.try_lock_shared() {
            Ok(()) => {
                return Ok(Route::Offline(lock));
            }
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                sleep(Duration::from_millis(10)).await;
            }
            Err(fs::TryLockError::WouldBlock) => return Err(unavailable()),
            Err(error) => return Err(error).context("Cannot lock profile"),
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
pub(crate) fn pin(socket: &UnixStream) -> Result<OwnedFd> {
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

pub(crate) async fn wait_exit(process: OwnedFd) -> Result<()> {
    // SAFETY: AsyncFd owns this unique pidfd until drop.
    let exit = unsafe { tokio::io::unix::AsyncFd::register(process) }?;
    let _ready = exit.readable().await?;
    Ok(())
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
    Window,
}

pub async fn storage_peer(socket: &UnixStream, header: &Header) -> Result<StoragePeer> {
    let process = pin(socket)?;
    let pid = peer(socket)?.context("Missing peer")?;
    let role = if matches!(header, Header::Relay(_)) {
        sibling(pid, "rig")?;
        StoragePeer::Window
    } else if let Header::Window(profile) = header {
        let exe = std::env::current_exe()?;
        let electron = exe
            .ancestors()
            .nth(3)
            .context("Missing release")?
            .join("node_modules/electron/dist/electron");
        same_executable(pid, &electron)?;
        let singleton = fs::read_link(profile.path.join("SingletonLock"))?;
        ensure!(
            singleton
                .as_os_str()
                .as_encoded_bytes()
                .ends_with(format!("-{pid}").as_bytes()),
            "Wrong desktop singleton"
        );
        let control = fs::File::open(profile.path.join(".control"))?;
        let listener = UnixStream::connect(format!(
            "/proc/self/fd/{}/desktop.sock",
            control.as_raw_fd()
        ))
        .await?;
        ensure!(peer(&listener)? == Some(pid), "Wrong desktop listener");
        StoragePeer::Window
    } else if sibling(pid, "rig-core").is_ok() {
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
    let profile = header.profile();
    let mut retried = false;
    loop {
        let mut socket = match route(profile).await? {
            Route::Online(socket) => socket,
            Route::Offline(lock) => return Ok(Connection::Offline(lock)),
        };
        let pid = peer(&socket)?;
        // Linux returns zero when the client's PID namespace hides Core.
        // There is no /proc/0/exe to verify. Never fall back to offline access.
        if pid == Some(0) {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Rig Core process is not visible",
            )
            .into());
        }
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
                    tokio::time::timeout(Duration::from_millis(250), wait_exit(process)).await??;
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
pub const TREE_LIMIT: usize = 256 * 1024 * 1024;

pub const READ_LIMIT: usize = 8 * 1024 * 1024;
impl Header {
    pub fn payload_limit(&self) -> Option<usize> {
        match self {
            Self::Window(_) | Self::Relay(_) | Self::ListV1(_) => None,
            Self::Read(_) => Some(64 * 1024),
            Self::Pages(_) => Some(PAGE_LIMIT),
        }
    }

    fn limit(&self) -> usize {
        match self {
            Self::ListV1(_) => LIST_LIMIT,
            Self::Window(_) | Self::Relay(_) | Self::Pages(_) => TREE_LIMIT,
            Self::Read(_) => READ_LIMIT,
        }
    }
}

// Only explicit, user-facing refusals may cross the storage boundary. Never
// send arbitrary errors or turn a lost write receipt into a definite refusal.
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct Refusal(pub String);

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for Refusal {}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt<T> {
    id: String,
    owner: Owner,
    kind: String,
    result: Result<T, Refusal>,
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
        result: Result<T>,
    ) -> Result<Vec<u8>> {
        let result = match result {
            Ok(value) => Ok(value),
            Err(error) => Err(error.downcast::<Refusal>()?),
        };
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

fn decode<T: serde::de::DeserializeOwned>(
    bytes: &[u8],
    limit: usize,
    id: &str,
    owner: &Owner,
    kind: &str,
) -> Result<T> {
    ensure!(!bytes.is_empty(), "Core closed without a storage reply");
    ensure!(bytes.len() <= limit, "Oversized reply");
    let receipt: Receipt<T> =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Invalid storage reply"))?;
    ensure!(
        receipt.id == id && receipt.owner == *owner && receipt.kind == kind,
        "Unmatched storage reply"
    );
    receipt.result.map_err(Into::into)
}

// The timeout inherits the phase reached by
// the future, including cancellation during sendmsg or half-close.
pub async fn exchange<P: Serialize, T: serde::de::DeserializeOwned>(
    header: Header,
    kind: &str,
    file: &fs::File,
    payload: P,
    offline: impl FnOnce(P) -> Result<T>,
) -> Outcome<T> {
    let mut phase = Failure::NotDispatched;
    let deadline = Instant::now() + Duration::from_secs(4);
    let attempt = async {
        let request = Request {
            id: crate::uuid()?,
            header,
        };

        match connect(&request).await? {
            Connection::Offline(_lock) => offline(payload),
            Connection::Online(mut socket, owner) => {
                if let Some(limit) = request.header.payload_limit() {
                    let bytes = encode(&payload, limit)?;

                    socket.write_u32(bytes.len().try_into()?).await?;
                    socket.write_all(&bytes).await?;
                }

                let grant = if let Header::Pages(profile) = &request.header {
                    Some(write_grant(profile)?)
                } else {
                    None
                };
                prove(&mut socket, file, grant.as_ref(), deadline, &mut phase).await?;
                socket.shutdown().await?;
                let limit = request.header.limit();
                let mut bytes = Vec::new();
                let mut input = socket.take(limit as u64 + 1);
                let read = input.read_to_end(&mut bytes);
                if matches!(request.header, Header::ListV1(_)) {
                    tokio::time::timeout(Duration::from_secs(2), read).await??;
                } else {
                    read.await?;
                }
                let result = decode(&bytes, limit, &request.id, &owner, kind);

                ensure!(Instant::now() < deadline, "Receipt deadline");
                result
            }
        }
    };
    tokio::time::timeout_at(deadline, attempt)
        .await
        .unwrap_or_else(|e| Err(e.into()))
        .map_err(|e| (phase, e))
}

fn write_grant(profile: &Profile) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    fs::File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(profile.path.join(".control/write"))
        .context("Cannot access the Rig write grant")
}

// Electron owns the connection. Its paused socket is this short-lived
// helper's stdin. Never buffer input or half-close the shared description.
pub(crate) fn greet_window(dir: &Path) -> Result<()> {
    let profile = Profile::open(dir)?;
    let socket = std::os::unix::net::UnixStream::from(io::stdin().as_fd().try_clone_to_owned()?);
    socket.set_nonblocking(true)?;
    crate::runtime()?.block_on(async {
        let mut socket = UnixStream::from_std(socket)?;
        greet(&mut socket, Header::Window(profile), crate::uuid()?).await
    })
}

async fn greet(socket: &mut UnixStream, header: Header, id: String) -> Result<()> {
    let profile = header.profile().clone();
    let dir = &profile.path;
    let deadline = Instant::now() + Duration::from_secs(4);
    let process = pin(socket)?;
    let pid = peer(socket)?;
    tokio::time::timeout_at(deadline, async {
        send(socket, &Request { id, header }).await?;
        let owner: Owner = frame(socket).await?;
        verify_owner(&owner, pid, &profile)?;
        live(&process)?;
        let reader = crate::RollbackReader::open(dir)?;
        let grant = write_grant(&profile)?;
        let mut phase = Failure::NotDispatched;
        prove(socket, reader.file(), Some(&grant), deadline, &mut phase).await?;
        ensure!(socket.read_u8().await? == b'W', "Window greeting refused");
        Ok(())
    })
    .await?
}

// SSH transports only the framed stream. All descriptor proofs stay on the host.
pub fn relay(dir: &Path) -> Result<()> {
    use std::io::Write;
    let profile = Profile::open(dir)?;
    let mut socket = crate::runtime()?.block_on(async {
        let mut socket = UnixStream::connect(address(&profile)).await?;
        let client = std::env::var("RIG_RELAY_CLIENT").unwrap_or(crate::uuid()?);
        ensure!(crate::valid_uuid(&client));
        greet(&mut socket, Header::Relay(profile), client).await?;
        Ok::<_, anyhow::Error>(socket.into_std()?)
    })?;
    socket.set_nonblocking(false)?;
    // Concurrent first connections must observe the same durable identity.
    let control = dir.join(".control");
    let path = control.join("relay-id");
    if !path.try_exists()? {
        let mut tmp = tempfile::NamedTempFile::new_in(&control)?;
        tmp.write_all(crate::uuid()?.as_bytes())?;
        tmp.as_file().sync_all()?;
        if let Err(e) = tmp.persist_noclobber(&path)
            && e.error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(e.into());
        }
        fs::File::open(&control)?.sync_all()?;
    }
    let identity = fs::read_to_string(path)?;
    ensure!(crate::valid_uuid(&identity));
    let mut output = fs::File::from(io::stdout().as_fd().try_clone_to_owned()?);
    output.write_all(b"RIG1")?;
    output.write_all(identity.as_bytes())?;
    let mut upstream = socket.try_clone()?;
    std::thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut upstream);
        let _ = upstream.shutdown(std::net::Shutdown::Write);
    });
    // io::copy may buffer small replies until EOF when writing to a File.
    // A live window waits for each reply before sending its next request.
    let mut buffer = [0; 32768];
    loop {
        let n = std::io::Read::read(&mut socket, &mut buffer)?;
        if n == 0 {
            break;
        }
        output.write_all(&buffer[..n])?;
    }
    Ok(())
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

#[cfg(test)]
fn receipt_owner(dir: &Path) -> Result<Owner> {
    fs::write(dir.join("pages.sqlite"), [])?;
    Ok(Owner {
        profile: Profile::open(dir)?,
        pid: 10,
        fd: 5,
    })
}

#[test]
fn limits_include_envelope_and_exact_eof() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let owner = receipt_owner(dir.path())?;
    let profile = owner.profile.clone();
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
fn only_a_matching_receipt_can_report_a_refusal() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let owner = receipt_owner(dir.path())?;
    let request = || Request {
        id: "request".into(),
        header: Header::Read(owner.profile.clone()),
    };
    let reply = |error| request().reply::<()>(owner.clone(), "binding", Err(error));
    let read =
        |bytes: &[u8]| decode::<()>(bytes, READ_LIMIT, "request", &owner, "binding").unwrap_err();
    assert!(reply(anyhow::anyhow!("private diagnostic")).is_err());
    let bytes = reply(Refusal("No active conversation".into()).into())?;
    assert!(read(&bytes).is::<Refusal>());
    assert!(
        !decode::<()>(&bytes, READ_LIMIT, "another", &owner, "binding")
            .unwrap_err()
            .is::<Refusal>()
    );
    assert_eq!(read(&[]).to_string(), "Core closed without a storage reply");
    assert_eq!(read(b"{").to_string(), "Invalid storage reply");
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
        let mut proof = std::pin::pin!(prove(&mut sender, &file, None, deadline, &mut phase));
        assert!(futures_util::poll!(&mut proof).is_pending());
    }
    assert!(matches!(phase, Failure::NotDispatched));
    drop(reader);
    assert!(
        tokio::time::timeout_at(
            deadline,
            prove(&mut sender, &file, None, deadline, &mut phase)
        )
        .await?
        .is_err()
    );
    assert!(matches!(phase, Failure::Unknown));
    Ok(())
}
