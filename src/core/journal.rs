mod reader;
use super::{Arc, CoreStore, Value};
use anyhow::{Context, Result, ensure};
use nix::{
    sys::signal::{Signal, kill, killpg},
    unistd::Pid,
};

use std::{env, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    time::{Instant, sleep, timeout_at},
};
use tokio_util::sync::CancellationToken;

// Admission and publication are short SQLite transactions owned by Core.
// A killed worker cannot write to the profile or retry a charged call.
pub(super) async fn poll(
    store: &Arc<CoreStore>,
    stop: &CancellationToken,
    headless: bool,
) -> Result<()> {
    let mut changes = store.dashboard_changes();
    loop {
        if stop.is_cancelled() {
            return Ok(());
        }
        let db = store.clone();
        match tokio::task::spawn_blocking(move || db.next_summary()).await? {
            Ok(Some(job)) => {
                let reply = review(serde_json::to_vec(&job.input)?, headless)
                    .await
                    .unwrap_or(Value::Null);
                let db = store.clone();
                if tokio::task::spawn_blocking(move || db.finish_summary(job, reply))
                    .await?
                    .is_err()
                {
                    eprintln!("Could not save summary")
                }
                continue;
            }
            Err(_) => eprintln!("Could not read summary source"),
            Ok(None) => (),
        }
        tokio::select! {
            _=stop.cancelled()=>return Ok(()),
            _=sleep(Duration::from_secs(10))=>(),
            _=changes.changed()=>()
        }
    }
}

async fn review(input: Vec<u8>, headless: bool) -> Result<Value> {
    if headless {
        return reader::read(input, true).await;
    }
    reader(input, "desktop/summary.cjs").await
}

pub(super) async fn suggest(input: Vec<u8>, headless: bool) -> Result<Value> {
    ensure!(input.len() <= 132 * 1024);
    if headless {
        return reader::read(input, false).await;
    }
    Ok(reader(input, "desktop/title-reader.cjs").await?["result"].take())
}

async fn reader(input: Vec<u8>, script: &str) -> Result<Value> {
    let exe = env::current_exe()?;
    let release = exe.ancestors().nth(3).context("Missing release")?;
    let home = PathBuf::from(env::var_os("HOME").context("Missing home")?);
    ensure!(home.is_absolute());
    let mut command = Command::new(release.join("node_modules/electron/dist/electron"));
    command
        .current_dir(release)
        .env_clear()
        .env("HOME", home)
        .env("ELECTRON_RUN_AS_NODE", "1")
        .arg(release.join(script));
    run(
        &mut command,
        input,
        Duration::from_secs(75),
        Duration::from_secs(3),
    )
    .await
}

async fn run(
    command: &mut Command,
    input: Vec<u8>,
    budget: Duration,
    grace: Duration,
) -> Result<Value> {
    let deadline = Instant::now() + budget;
    let mut child = command
        .process_group(0)
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let pid = Pid::from_raw(child.id().context("Missing worker")? as i32);
    let mut stdout = child
        .stdout
        .take()
        .context("Missing receipt pipe")?
        .take(8193);
    let mut bytes = Vec::new();
    // Drain the pipe before reaping so the group ID cannot be reused on timeout.
    {
        let completion = async {
            if !input.is_empty() {
                child
                    .stdin
                    .take()
                    .context("Missing input")?
                    .write_all(&input)
                    .await?;
            }
            let read = stdout.read_to_end(&mut bytes).await;
            let exit = child.wait().await?;
            ensure!(exit.success() && read? <= 8192);
            let receipt: Value = serde_json::from_slice(&bytes)?;
            ensure!(receipt.is_object());
            Ok(receipt)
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
                vec![],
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
            run(
                &mut cmd,
                vec![],
                Duration::from_secs(1),
                Duration::from_millis(100),
            ),
        )
        .await?;
        assert!(result.is_err());
        let pid = std::fs::read_to_string(dir.path().join("pid"))?;
        assert!(!PathBuf::from("/proc").join(pid.trim()).exists());
        Ok(())
    }
}
