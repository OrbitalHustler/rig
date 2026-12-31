//! Admission for installed CLI operations. The installer holds the exclusive
//! directory lock from before shutdown through activation or recovery.
use anyhow::{Result, bail, ensure};
use std::{
    env, fs,
    os::unix::process::CommandExt,
    process::Command,
    time::{Duration, Instant},
};

pub fn admit() -> Result<Option<fs::File>> {
    // The activation trial runs the candidate on a disposable profile
    // before the selection changes, while the installer owns the gate.
    if env::var_os("RIG_INSTALL_TRIAL").as_deref() == Some(std::ffi::OsStr::new("1")) {
        return Ok(None);
    }
    let exe = env::current_exe()?;
    let Some(root) = exe.ancestors().nth(4) else {
        return Ok(None);
    };
    let server = root.ends_with(".local/share/rig-server");
    if !server && !root.ends_with(".local/opt/rig/releases") {
        return Ok(None);
    }
    let gate = if server {
        fs::File::open(root)?
    } else {
        fs::File::open(root.join("../.handoff"))?
    };
    let deadline = Instant::now() + Duration::from_secs(60);
    loop {
        match gate.try_lock_shared() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if Instant::now() < deadline => {
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(fs::TryLockError::WouldBlock) => {
                bail!("Rig upgrade still in progress after 60 seconds. Command was not dispatched.")
            }
            Err(fs::TryLockError::Error(e)) => return Err(e.into()),
        }
    }
    let selected = if server {
        let tree = root.join("current").canonicalize()?;
        ensure!(tree.parent() == Some(root), "Invalid server selection");
        tree
    } else {
        let active = fs::read_to_string(root.join("../active"))?;
        let name = if active.starts_with('{') {
            let record: serde_json::Value = serde_json::from_str(&active)?;
            ensure!(record["pending"].is_null(), "Incomplete Rig restore");
            record["active"].as_str().unwrap_or_default().to_owned()
        } else {
            active.trim_end().to_owned()
        };
        ensure!(
            name.as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphanumeric)
                && name.len() <= 128
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c)),
            "Invalid Rig selection"
        );
        root.join(name)
    };
    let target = selected.join("target/debug/rig");
    if target != exe {
        // No arguments or stdin have been consumed. exec releases the lock
        // and the selected binary repeats admission before any side effect.
        ensure!(target.canonicalize()? == target, "Invalid Rig executable");
        return Err(Command::new(target)
            .args(env::args_os().skip(1))
            .exec()
            .into());
    }
    Ok(Some(gate))
}
