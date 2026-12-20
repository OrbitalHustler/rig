// Only recover a missing transport. A connected peer, even an incompatible
// one, ends discovery. Never retry a handshake or a conversation operation.
use super::{Budget, Purpose, command, identity};
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File},
    io::ErrorKind,
    os::unix::fs::FileTypeExt,
    path::Path,
    time::Duration,
};
use tokio::net::UnixStream;

#[derive(Debug)]
pub(super) struct Failure(pub &'static str);
impl std::fmt::Display for Failure {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

const ACCESS: Failure = Failure(
    "Cannot reach the shared Codex socket. Check ~/.codex permissions and the running server.",
);
const CLI: Failure =
    Failure("Cannot run Codex. Check that ~/.local/bin/codex exists and is executable.");
const START: Failure = Failure(
    "Could not confirm Codex startup. Run `codex app-server daemon start` in a terminal for details.",
);
const READY: Failure =
    Failure("The shared Codex server did not become ready. Check its configuration and try again.");
const BUSY: Failure = Failure(
    "Codex may still be running. Check the shared daemon and its control socket before trying again.",
);

async fn probe(socket: &Path) -> Result<Option<UnixStream>> {
    match UnixStream::connect(socket).await {
        Ok(s) => Ok(Some(s)),
        Err(e) if matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused) => {
            Ok(None)
        }
        Err(e) => Err(e).context(ACCESS),
    }
}

// A managed server may have lost its socket. A stale PID from a previous
// boot or a reused process number must not veto recovery forever.
fn stopped(root: &Path) -> Result<bool> {
    let path = root.join("app-server-daemon/daemon.pid");
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(true),
        Ok(m) if m.is_file() && m.len() <= 16384 => (),
        _ => return Ok(false),
    }
    let record: serde_json::Value = serde_json::from_reader(File::open(path)?)?;
    let pid = u32::try_from(record["pid"].as_u64().context("Missing PID")?)?;
    if !Path::new(&format!("/proc/{pid}")).try_exists()? {
        return Ok(true);
    }
    let saved = &record["processIdentity"];
    let boot = saved["bootId"].as_str().context("Missing boot")?;
    let ticks = saved["startTicks"].as_u64().context("Missing start")?;
    Ok(identity(pid)?.start != format!("{boot}:{ticks}"))
}

pub(super) fn connect(b: &Budget, root: &str, purpose: Purpose) -> Result<UnixStream> {
    let root = Path::new(root);
    let socket = root.join("app-server-control/app-server-control.sock");
    if !matches!(purpose, Purpose::Interactive) {
        return b.wait(async { Ok(UnixStream::connect(socket).await?) });
    }
    if let Some(stream) = b.wait(probe(&socket)).context(ACCESS)? {
        return Ok(stream);
    }
    match fs::metadata(&socket) {
        Ok(m) => ensure!(m.file_type().is_socket(), ACCESS),
        Err(e) if e.kind() == ErrorKind::NotFound => (),
        Err(_) => anyhow::bail!(ACCESS),
    }

    // A competing start can publish its PID before its listener is ready.
    // Leave process lifetime, concurrent starts and updates to Codex.
    let timeout = if stopped(root).context(BUSY)? {
        if let Some(stream) = b.wait(probe(&socket)).context(ACCESS)? {
            return Ok(stream);
        }
        let mut cmd = command("codex").context(CLI)?;
        cmd.args(["app-server", "daemon", "start"])
            .current_dir(root)
            .env("CODEX_HOME", root)
            .env_remove("HC_TERMINAL_ID")
            .env_remove("HC_TERMINAL_SOCKET");
        b.dispatch(cmd).context(CLI)?.context(START)?;
        READY
    } else {
        BUSY
    };
    b.wait(async {
        loop {
            if let Some(stream) = probe(&socket).await? {
                return Ok(stream);
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    })
    .map_err(|e| {
        if e.is::<Failure>() {
            e
        } else {
            e.context(timeout)
        }
    })
}
