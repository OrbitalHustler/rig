use anyhow::{Context, Result, ensure};
use std::{
    env,
    os::unix::process::CommandExt,
    path::PathBuf,
    process::{Child, Command, Output, Stdio},
    time::{Duration, Instant},
};
use tokio::{io::AsyncReadExt, runtime::Runtime, time::timeout};

pub fn home() -> Result<PathBuf> {
    let home = PathBuf::from(env::var_os("HOME").ok_or_else(|| anyhow::anyhow!("Missing home"))?);
    ensure!(home.is_absolute(), "Invalid home");
    Ok(home)
}
pub fn binary(name: &str) -> Result<PathBuf> {
    Ok(home()?.join(".local/bin").join(name))
}

// A saved command can outlive the release. Keep the launcher alias intact:
// its basename selects the operation. Development stays in its own build.
pub(super) fn lasting(local: PathBuf) -> Result<PathBuf> {
    if crate::installed_release(&local)?.is_some() {
        binary("rig")
    } else {
        Ok(local)
    }
}

pub(super) fn rig() -> Result<PathBuf> {
    lasting(env::current_exe()?.with_file_name("rig"))
}

// Used from both Electron's child and an interactive Herdr shell. Never forward
// shell-specific CCAM selection, API keys or the parent terminal address.
pub fn command(name: &str) -> Result<Command> {
    let mut cmd = Command::new(binary(name)?);
    // Electron can leave profile files and IPC pipes inheritable. Even a
    // detached server would keep those open long after the window closes.
    // SAFETY: only a Linux syscall and errno capture run between fork and exec.
    // CLOEXEC preserves Rust's spawn error pipe until exec succeeds.
    unsafe {
        cmd.pre_exec(|| {
            if libc::syscall(
                libc::SYS_close_range,
                3u32,
                u32::MAX,
                libc::CLOSE_RANGE_CLOEXEC,
            ) == -1
            {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    cmd.env_clear()
        .env("PATH", format!("{}:/usr/bin:/bin", binary("")?.display()));
    for key in [
        "HOME",
        "USER",
        "LANG",
        "SHELL",
        "XDG_RUNTIME_DIR",
        "XDG_CONFIG_HOME",
        "XDG_STATE_HOME",
        "XDG_DATA_HOME",
        "DISPLAY",
        "WAYLAND_DISPLAY",
        "XAUTHORITY",
        "DBUS_SESSION_BUS_ADDRESS",
        "TERM",
        "COLORTERM",
        "HC_TERMINAL_ID",
        "HC_TERMINAL_SOCKET",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    Ok(cmd)
}

pub struct Budget {
    pub(crate) runtime: Runtime,
    pub(crate) selection: Option<tokio::sync::watch::Receiver<u64>>,
    end: Instant,
    per_call: Duration,
}
impl Budget {
    pub fn new() -> Result<Self> {
        Self::with_limits(Duration::from_secs(12), Duration::from_secs(5))
    }
    pub fn with_limits(total: Duration, per_call: Duration) -> Result<Self> {
        Ok(Self {
            runtime: crate::runtime()?,
            selection: None,
            end: Instant::now() + total,
            per_call,
        })
    }
    pub fn remaining(&self) -> Duration {
        self.end.saturating_duration_since(Instant::now())
    }
    pub fn wait<T>(&self, task: impl Future<Output = Result<T>>) -> Result<T> {
        let wait = self.remaining().min(self.per_call);
        ensure!(!wait.is_zero(), "Timed out");
        self.runtime.block_on(async {
            let work = timeout(wait, task);
            if let Some(mut selected) = self.selection.clone() {
                tokio::select! {
                    biased;
                    _=selected.changed()=>anyhow::bail!("Closed"),
                    result=work=>result.context("Timed out")?,
                }
            } else {
                work.await.context("Timed out")?
            }
        })
    }

    pub fn run(&self, command: Command) -> Result<String> {
        self.dispatch(command)?
    }

    // The outer error proves no process started. Once spawn succeeds, every
    // subsequent error is inside the receipt, including a timeout or pipe loss.
    pub fn dispatch(&self, command: Command) -> Result<Result<String>> {
        Ok(self.spawn(command, Stdio::null())?.and_then(|output| {
            ensure!(output.status.success(), "Command failed");
            Ok(String::from_utf8(output.stdout)?)
        }))
    }

    pub fn dispatch_with_diagnostics(&self, command: Command) -> Result<Result<Output>> {
        self.spawn(command, Stdio::piped())
    }

    fn spawn(&self, mut command: Command, stderr: Stdio) -> Result<Result<Output>> {
        let wait = self.remaining().min(self.per_call);
        ensure!(!wait.is_zero(), "Timed out");
        // Tokio Command::spawn can fail while registering pipes after exec.
        // Use the OS spawn boundary and keep all async setup inside the receipt.
        let child = command
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(stderr)
            .spawn()?;
        Ok(self.receipt(child, wait))
    }

    pub(super) fn initialize(&self, mut cmd: Command) -> Result<String> {
        use std::io::Write;
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let sent = child.stdin.take().context("Missing input")?.write_all(
            br#"{"type":"control_request","request_id":"catalog","request":{"subtype":"initialize"}}
"#,
        );
        let out = self.receipt(child, self.remaining().min(self.per_call))?;
        sent?;
        Ok(String::from_utf8(out.stdout)?)
    }

    fn receipt(&self, mut child: Child, wait: Duration) -> Result<Output> {
        async fn capture(pipe: impl tokio::io::AsyncRead + Unpin) -> Result<Vec<u8>> {
            const LIMIT: u64 = 4 * 1024 * 1024;
            let mut bytes = Vec::new();
            pipe.take(LIMIT + 1).read_to_end(&mut bytes).await?;
            ensure!(bytes.len() <= LIMIT as usize, "Output too large");
            Ok(bytes)
        }
        let result = self.runtime.block_on(async {
            timeout(wait, async {
                let stdout = child.stdout.take().context("Missing output pipe")?;
                let out = capture(tokio::process::ChildStdout::from_std(stdout)?);
                let err = async {
                    match child.stderr.take() {
                        Some(pipe) => capture(tokio::process::ChildStderr::from_std(pipe)?).await,
                        None => Ok(Vec::new()),
                    }
                };
                let (stdout, stderr) = tokio::try_join!(out, err)?;
                // A client may close stdout while still running.
                loop {
                    if let Some(status) = child.try_wait()? {
                        return Ok(Output {
                            status,
                            stdout,
                            stderr,
                        });
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .context("Timed out")?
        });
        if result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        result
    }
}

#[test]
fn distinguish_spawn_refusal_from_lost_receipt() -> Result<()> {
    let budget = Budget::new()?;
    assert!(budget.dispatch(Command::new("/dev/null/ccam")).is_err());
    assert!(budget.dispatch(Command::new("/usr/bin/false"))?.is_err());
    // A child can already have produced its effect when pipe setup fails.
    let mut child = Command::new("/usr/bin/printf")
        .arg("started")
        .stdout(Stdio::piped())
        .spawn()?;
    let mut marker = String::new();
    std::io::Read::read_to_string(&mut child.stdout.take().unwrap(), &mut marker)?;
    assert_eq!(marker, "started");
    assert!(budget.receipt(child, Duration::from_secs(1)).is_err());
    Ok(())
}
