// Only recover a missing transport. A connected peer, even an incompatible
// one, ends discovery. Never retry a handshake or a conversation operation.
use super::{Budget, Purpose, identity};
use crate::conversations::command::filtered;
use anyhow::{Context, Result, ensure};
use std::{
    fs::{self, File},
    io::ErrorKind,
    os::unix::fs::FileTypeExt,
    path::Path,
    process::{Command, Stdio},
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
const PACKAGE: Failure = Failure(
    "No usable Codex daemon installation found. Check ~/.codex/packages/app-server-daemon/current or start the shared server yourself.",
);
const START: Failure = Failure(
    "Could not start the installed Codex server. Check its executable and the util-linux tools flock and setsid.",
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
    b.wait(async {
        if let Some(stream) = probe(&socket).await? {
            return Ok(stream);
        }
        let bin = root.join("packages/app-server-daemon/current/bin/");
        let exe = bin.join("codex");
        ensure!(exe.is_file() && which::which(&exe).is_ok(), PACKAGE);
        match fs::metadata(&socket) {
            Ok(m) => ensure!(m.file_type().is_socket(), ACCESS),
            Err(e) if e.kind() == ErrorKind::NotFound => (),
            Err(_) => anyhow::bail!(ACCESS),
        }
        if let Some(stream) = probe(&socket).await? {
            return Ok(stream);
        }
        ensure!(stopped(root).context(BUSY)?, BUSY);
        launch(root, &bin, &exe).await.context(START)?;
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
            e.context(READY)
        }
    })
}

// "daemon start" can install a release and run an updater. Run only the
// selected server. The detached child inherits the directory lock across
// timeout, CLI exit and terminal helper exec. Codex arbitrates native races.
async fn launch(root: &Path, bin: &Path, exe: &Path) -> Result<()> {
    let mut cmd = filtered(Command::new("/usr/bin/flock"))?;
    cmd.args(["--nonblock", "--conflict-exit-code", "75", "--no-fork"])
        .arg(bin)
        .args(["/usr/bin/setsid", "--fork"])
        .arg(exe)
        .args(["app-server", "--listen", "unix://"])
        .current_dir(root)
        .env("CODEX_HOME", root)
        .env_remove("HC_TERMINAL_ID")
        .env_remove("HC_TERMINAL_SOCKET")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let status = tokio::process::Command::from(cmd).status().await?;
    // A competing launcher may already be waiting for the same socket.
    ensure!(
        status.success() || status.code() == Some(75),
        "Launch failed"
    );
    Ok(())
}
