use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    env, fs,
    io::{ErrorKind, Write},
    os::unix::fs::{DirBuilderExt, FileExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Clone)]
pub(super) struct Session {
    pub tree: PathBuf,
    run: String,
}

impl Session {
    pub fn new() -> Result<Self> {
        let exe = env::current_exe()?;
        let tree = exe
            .ancestors()
            .nth(3)
            .context("Missing release tree")?
            .to_owned();
        ensure!(tree.ancestors().nth(2).is_some(), "Missing release root");
        Ok(Self {
            tree,
            run: match env::var("INVOCATION_ID") {
                Ok(id) => id,
                Err(_) => rig_pages::uuid()?,
            },
        })
    }

    pub fn root(&self) -> &Path {
        self.tree.parent().unwrap().parent().unwrap()
    }

    // A restart can outlive the launcher that requested it. Check only
    // after excluding deployment under the physical profile lock.
    pub fn selected(&self, profile: &Path, generation: &str) -> Result<bool> {
        let active = fs::read_to_string(self.root().join("active"))?;
        let name = self.tree.file_name().unwrap().to_str().unwrap();
        if !active.ends_with('\n') {
            return Ok(false);
        }
        if active.starts_with('{') {
            let state: Value = serde_json::from_str(&active)?;
            if state["active"] != name
                || !state["pending"].is_null()
                || state["profile"] != profile.to_str().unwrap()
            {
                return Ok(false);
            }
        } else if active.trim_end() != name {
            return Ok(false);
        }
        let current = match fs::read_to_string(profile.join(".core-quit")) {
            Err(e) if e.kind() == ErrorKind::NotFound => String::new(),
            other => other?,
        };
        Ok(current == generation)
    }

    pub fn event(&self, profile: &Path, event: &str) {
        if self.append(profile, event).is_err() {
            eprintln!("Cannot record Core lifecycle event");
        }
    }

    fn append(&self, profile: &Path, event: &str) -> Result<()> {
        let logs = profile.join("logs");
        if let Err(error) = fs::DirBuilder::new().mode(0o700).create(&logs) {
            ensure!(
                error.kind() == ErrorKind::AlreadyExists,
                "Cannot create log directory"
            );
        }
        let mut file = fs::OpenOptions::new()
            .read(true)
            .append(true)
            .create(true)
            .mode(0o600)
            .open(logs.join("core.log"))?;
        let row = json!({
            "time": SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),
            "component": "core", "event": event, "run": self.run,
            "release": self.tree.file_name().unwrap().to_str(),
        });
        // Separate a final partial record left by an interrupted write.
        let size = file.metadata()?.len();
        let mut last = [b'\n'];
        if size > 0 {
            file.read_exact_at(&mut last, size - 1)?;
        }
        let prefix = if last == [b'\n'] { "" } else { "\n" };
        file.write_all(format!("{prefix}{row}\n").as_bytes())?;
        Ok(())
    }
}
