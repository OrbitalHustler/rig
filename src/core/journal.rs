use super::{Arc, Profile, RollbackReader};
use anyhow::{Context, Result, ensure};
use nix::{
    sys::signal::{Signal, kill, killpg},
    unistd::Pid,
};
use serde::Deserialize;
use std::{
    cell::RefCell, collections::HashMap, env, path::PathBuf, process::Stdio, time::Duration,
};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{Instant, sleep, timeout_at},
};
use tokio_util::sync::CancellationToken;

// Only a hint for the open panel. SQLite owns eligibility and recovery.
#[derive(Default)]
pub(super) struct Checks(RefCell<HashMap<String, String>>);

impl Checks {
    pub(super) fn failure(&self, rig: &str) -> Option<String> {
        self.0.borrow().get(rig).cloned()
    }

    pub(super) async fn poll(
        &self,
        profile: &Profile,
        reader: &Arc<RollbackReader>,
        stop: &CancellationToken,
    ) -> Result<()> {
        let mut after = String::new();
        loop {
            let p = profile.clone();
            let cursor = after.clone();
            let reader = Arc::clone(reader);
            let candidate = tokio::task::spawn_blocking(move || {
                p.verify(&p.path)?;
                reader.next(&cursor)
            })
            .await?;
            if stop.is_cancelled() {
                return Ok(());
            }
            let delay = match candidate {
                Ok(Some((rig, version))) => {
                    after.clone_from(&rig);
                    // Once launched, drain even on supervisor disconnect.
                    if review(profile, &rig, &version).await.is_err() {
                        eprintln!("Journal check failed");
                        self.0.borrow_mut().insert(rig, version);
                    } else {
                        self.0.borrow_mut().remove(&rig);
                    }
                    1
                }
                end => {
                    if end.is_err() {
                        eprintln!("Cannot discover journals");
                    }
                    after.clear();
                    30
                }
            };
            tokio::select! {
                _ = stop.cancelled() => return Ok(()),
                _ = sleep(Duration::from_secs(delay)) => (),
            }
        }
    }
}

async fn review(profile: &Profile, rig: &str, version: &str) -> Result<()> {
    let exe = env::current_exe()?;
    let release = exe.ancestors().nth(3).context("Missing release")?;
    let home = PathBuf::from(env::var_os("HOME").context("Missing home")?);
    ensure!(home.is_absolute() && rig_pages::valid_uuid(rig) && rig_pages::valid_uuid(version));
    profile.verify(&profile.path)?;
    let mut command = Command::new(release.join("node_modules/electron/dist/electron"));
    command
        .current_dir(release)
        .env_clear()
        .env("HOME", home)
        .env("ELECTRON_RUN_AS_NODE", "1")
        .arg(release.join("desktop/journal-review.cjs"))
        .arg(&profile.path)
        .arg(rig)
        .arg(version);
    run(
        &mut command,
        Duration::from_secs(140),
        Duration::from_secs(10),
    )
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    outcome: String,
}

async fn run(command: &mut Command, budget: Duration, grace: Duration) -> Result<()> {
    let deadline = Instant::now() + budget;
    let mut child = command
        .process_group(0)
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let pid = Pid::from_raw(child.id().context("Missing worker")? as i32);
    let mut stdout = child
        .stdout
        .take()
        .context("Missing receipt pipe")?
        .take(1025);
    let mut bytes = Vec::new();
    // Drain the pipe before reaping so the group ID cannot be reused on timeout.
    {
        let completion = async {
            let read = stdout.read_to_end(&mut bytes).await;
            let exit = child.wait().await?;
            ensure!(exit.success() && read? <= 1024);
            let receipt: Receipt = serde_json::from_slice(&bytes)?;
            ensure!(matches!(
                receipt.outcome.as_str(),
                "published" | "quiet" | "current" | "held" | "refused" | "deferred"
            ));
            Ok(())
        };
        tokio::pin!(completion);
        if let Ok(result) = timeout_at(deadline, &mut completion).await {
            return result;
        }
        let _ = kill(pid, Signal::SIGTERM);
        if timeout_at(deadline + grace, &mut completion).await.is_ok() {
            anyhow::bail!("Journal worker exceeded budget");
        }
    }
    let _ = killpg(pid, Signal::SIGKILL);
    child.wait().await?;
    anyhow::bail!("Journal worker timed out")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn worker_receipt_requires_success_and_exit() {
        for (script, ok) in [
            (r#"echo '{"outcome":"deferred"}'"#, true),
            (r#"echo '{"outcome":"published"}'; exit 1"#, false),
            ("exit 0", false),
            ("head -c 1025 /dev/zero", false),
        ] {
            let result = run(
                Command::new("/bin/sh").env_clear().args(["-c", script]),
                Duration::from_secs(2),
                Duration::from_secs(1),
            )
            .await;
            assert_eq!(result.is_ok(), ok);
        }
    }

    #[tokio::test]
    async fn forced_shutdown_reaps_a_worker_even_after_a_receipt() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let script =
            r#"trap '' TERM; echo $$ > pid; echo '{"outcome":"quiet"}'; exec /bin/sleep 60"#;
        let mut cmd = Command::new("/bin/sh");
        cmd.env_clear().current_dir(dir.path()).args(["-c", script]);
        let result = tokio::time::timeout(
            Duration::from_secs(5),
            run(&mut cmd, Duration::from_secs(1), Duration::from_millis(100)),
        )
        .await?;
        assert!(result.is_err());
        let pid = std::fs::read_to_string(dir.path().join("pid"))?;
        assert!(!PathBuf::from("/proc").join(pid.trim()).exists());
        Ok(())
    }
}
