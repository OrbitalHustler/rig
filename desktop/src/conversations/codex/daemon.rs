// Only recover a missing transport. A connected peer, even an incompatible
// one, ends discovery. Never retry a handshake or a conversation operation.
use super::{Budget, Purpose, binary, command, executable, identity};
use crate::transport;
use anyhow::{Context, Result, ensure};
use rustix::process::{Signal, pidfd_send_signal};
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
const START: Failure =
    Failure("Check your systemd user manager or run `codex app-server daemon start`.");
const READY: Failure =
    Failure("The shared Codex server did not become ready. Check its configuration and try again.");
const BUSY: Failure = Failure(
    "Codex may still be running. Check the shared daemon and its control socket before trying again.",
);
const CONTROL: &str = "app-server-control/app-server-control.sock";

// Native startup is short-lived. Its server and updater must outlive the
// caller. Each contender gets a unit so a stale updater cannot block recovery.
fn start(b: &Budget, root: &Path, cli: &str) -> Result<()> {
    let helper = executable(&std::env::current_exe()?.with_file_name("rig-core"))?
        .replace('\\', "\\\\")
        .replace('"', "\\\"");
    let id = crate::uuid()?;
    let mut cmd = command("/usr/bin/systemd-run")?;
    // systemd 252 lacks --expand-environment. Only the executable path
    // varies in ExecStart. Fail closed on older managers if it contains '$'.
    if cli.contains('$') {
        cmd.arg("--expand-environment=no");
    }
    cmd.env("CODEX_HOME", root)
        .args([
            "--user",
            "--quiet",
            "--collect",
            "--service-type=exec",
            "--property=ExitType=cgroup",
            "--property=TimeoutStopSec=180s",
            "--property=UnsetEnvironment=HC_SCOPE HC_TERMINAL_ID HC_TERMINAL_SOCKET HERDR_PANE_ID \
             HERDR_WINDOW_ID HERDR_SESSION_ID HERDR_SOCKET OSC7577_TOKEN TERM TERM_PROGRAM \
             TERM_PROGRAM_VERSION COLORTERM GPG_TTY CODEX_THREAD_ID CODEX_SESSION_ID \
             CODEX_SQLITE_HOME RIG_PROFILE_DIR RIG_PROFILE",
            "--setenv=HOME",
            "--setenv=CODEX_HOME",
            "--working-directory",
        ])
        .arg(root)
        .arg(format!("--unit=rig-codex-{id}.service"))
        .arg(format!(
            "--property=ExecStop=:\"{helper}\" --drain-codex {id}"
        ))
        .args(["--", cli, "app-server", "daemon", "start"]);
    b.run(cmd)?;
    Ok(())
}

// ExecStop runs before systemd signals the whole group, including tools
// still needed by an active turn. Drain only this unit's pinned server.
pub(crate) fn drain(id: &str) -> Result<()> {
    let group = fs::read_to_string("/proc/self/cgroup")?;
    ensure!(
        crate::valid_uuid(id)
            && group
                .trim_end()
                .ends_with(&format!("/rig-codex-{id}.service")),
        "Not running in the Codex service"
    );
    crate::runtime()?.block_on(async {
        let Some(socket) = probe(Path::new(CONTROL)).await? else {
            return Ok(());
        };
        let process = transport::pin(&socket)?;
        let pid = transport::peer(&socket)?.context("Missing Codex process")?;
        drop(socket);
        if group != fs::read_to_string(format!("/proc/{pid}/cgroup"))? {
            return Ok(());
        }
        pidfd_send_signal(&process, Signal::TERM)?;
        transport::wait_exit(process).await
    })
}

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
    let socket = root.join(CONTROL);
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

    // A competing start can still be writing its PID. In doubt, only wait.
    let timeout = if stopped(root).unwrap_or(false) {
        if let Some(stream) = b.wait(probe(&socket)).context(ACCESS)? {
            return Ok(stream);
        }
        let cli = executable(&binary("codex")?).context(CLI)?;
        start(b, root, &cli).context(START)?;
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
