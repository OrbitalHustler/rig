//! Activation runs in a host-owned user service, independently of SSH.
use anyhow::{Context, Result, bail, ensure};
use serde_json::json;
use std::{
    env,
    fs::{self, File},
    io::Write,
    os::unix::fs::symlink,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::Duration,
};

const UNIT: &str = "rig-headless.service";
const SERVICE: &str = include_str!("../deploy/rig-headless.service");
fn binary(tree: &Path, name: &str) -> PathBuf {
    tree.join("target/debug").join(name)
}
fn systemctl(verb: &str) -> Command {
    let mut cmd = Command::new("systemctl");
    cmd.args(["--user", verb]);
    cmd
}
fn active() -> Result<bool> {
    Ok(systemctl("is-active")
        .args(["--quiet", UNIT])
        .status()?
        .success())
}
fn control(verb: &str) -> Result<()> {
    ensure!(
        systemctl(verb)
            .arg(UNIT)
            .stdout(Stdio::null())
            .status()?
            .success(),
        "Cannot {verb} Rig service"
    );
    Ok(())
}
fn install(home: &Path) -> Result<()> {
    // Keep a stable entry point for interactive shells. Existing launchers
    // belong to the user and must never be replaced.
    let bin = home.join(".local/bin");
    fs::create_dir_all(&bin)?;
    match symlink(
        home.join(".local/share/rig-server/current/target/debug/rig"),
        bin.join("rig"),
    ) {
        Ok(()) => File::open(&bin)?.sync_all()?,
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(error) => return Err(error.into()),
    }
    let units = home.join(".config/systemd/user");
    fs::create_dir_all(&units)?;
    let path = units.join(UNIT);
    if path.try_exists()? {
        ensure!(
            fs::read_to_string(&path)? == SERVICE,
            "Existing Rig unit differs"
        );
    } else {
        let mut tmp = tempfile::NamedTempFile::new_in(&units)?;
        tmp.write_all(SERVICE.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(path)?;
        File::open(&units)?.sync_all()?;
    }
    ensure!(
        systemctl("daemon-reload").status()?.success(),
        "Cannot reload user manager"
    );
    control("enable")
}

fn health(tree: &Path, profile: &Path) -> Result<()> {
    for _ in 0..100 {
        if Command::new(binary(tree, "rig"))
            .args(["core", "status", "--profile"])
            .arg(profile)
            .output()?
            .status
            .success()
        {
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    bail!("Rig Core failed its readiness check")
}
fn start(root: &Path) -> Result<()> {
    if !active()? {
        control("start")?
    }
    health(&root.join("current"), &root.join("profile"))
}

fn select(root: &Path, tree: &Path) -> Result<()> {
    let tmp = tempfile::tempdir_in(root)?;
    let link = tmp.path().join("current");
    symlink(tree, &link)?;
    fs::rename(link, root.join("current"))?;
    File::open(root)?.sync_all()?;
    Ok(())
}
fn schema(tree: &Path) -> Result<u64> {
    let out = Command::new(binary(tree, "rig-core"))
        .arg("schema")
        .output()?;
    ensure!(out.status.success());
    Ok(std::str::from_utf8(&out.stdout)?.trim().parse()?)
}
fn verify(path: &Path) -> Result<()> {
    let db =
        rusqlite::Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    ensure!(
        db.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok",
        "Profile integrity check failed"
    );
    Ok(())
}

fn stage(root: &Path, tree: &Path, old: Option<&Path>) -> Result<()> {
    let trial = tempfile::tempdir_in(root)?;
    let profile = root.join("profile");
    let lock = File::open(&profile)?;
    lock.try_lock()?;
    if let Some(old) = old {
        let backup = tempfile::NamedTempFile::new_in(root)?;
        ensure!(
            Command::new(binary(old, "rig-core"))
                .arg("backup")
                .stdin(lock.try_clone()?)
                .stdout(backup.as_file().try_clone()?)
                .status()?
                .success(),
            "Profile backup failed"
        );
        backup.as_file().sync_all()?;
        verify(backup.path())?;
        fs::copy(backup.path(), trial.path().join("pages.sqlite"))?;
        backup.persist(root.join("previous.sqlite"))?;
        File::open(root)?.sync_all()?;
    }
    let mut child = Command::new(binary(tree, "rig-core"))
        .args(["serve", "--profile"])
        .arg(trial.path())
        .arg("--trial")
        .env("HOME", trial.path())
        .stdout(Stdio::null())
        .spawn()?;
    let result = health(tree, trial.path());
    nix::sys::signal::kill(
        nix::unistd::Pid::from_raw(child.id() as i32),
        nix::sys::signal::Signal::SIGTERM,
    )
    .ok();
    let exit = child.wait()?;
    result?;
    ensure!(exit.success(), "Trial shutdown failed");
    verify(&trial.path().join("pages.sqlite"))?;
    select(root, tree)
}

// The atomic selector determines which database owner to restart after
// an interrupted activation. No recovery path copies over live user writes.
fn finish(root: &Path, old: Option<&Path>, selected: &Path) -> Result<()> {
    if let Some(old) = old
        && old != selected
    {
        let name = old
            .file_name()
            .context("Missing old release")?
            .to_str()
            .context("Invalid release")?;
        File::create(root.join(format!("retired-{name}")))?.sync_all()?;
    }
    fs::remove_file(root.join("activating"))?;
    File::open(root)?.sync_all()?;
    Ok(())
}

pub fn run(status: bool, args: Vec<String>) -> Result<()> {
    let [expected, build] = args.as_slice() else {
        bail!("Missing server identity")
    };
    ensure!(build.len() == 64 && build.bytes().all(|c| c.is_ascii_hexdigit()));
    let home = env::home_dir().context("Missing home")?;
    let root = home.join(".local/share/rig-server").canonicalize()?;
    let profile = root.join("profile");
    let current = root.join("current");
    let tree = root.join(build);
    let activation = File::options()
        .create(true)
        .append(true)
        .open(root.join("activation.lock"))?;
    activation.lock()?;
    if expected != "-" {
        ensure!(
            rig_pages::valid_uuid(expected)
                && fs::read_to_string(profile.join(".control/relay-id"))? == *expected,
            "Rig profile identity changed"
        );
    }
    let pending = root.join("activating");
    if status {
        let installed = current.canonicalize()?;
        println!(
            "{}",
            json!({"identity":expected,"architecture":env::consts::ARCH,"running":active()?,"installed":installed.file_name().and_then(|s|s.to_str()),"desired":build,"recoveryPending":pending.try_exists()?})
        );
        return Ok(());
    }
    ensure!(
        env::current_exe()? == binary(&tree, "rig"),
        "Unexpected activation release"
    );
    fs::create_dir_all(&profile)?;
    let old = if current.is_symlink() {
        Some(current.canonicalize()?)
    } else {
        None
    };
    if pending.try_exists()? {
        let prior: Option<PathBuf> = serde_json::from_slice(&fs::read(&pending)?)?;
        if let Some(selected) = &old {
            ensure!(selected.parent() == Some(root.as_path()));
            let gate = File::open(&root)?;
            gate.lock()?;
            install(&home)?;
            start(&root)?;
            finish(&root, prior.as_deref(), selected)?;
        } else {
            ensure!(prior.is_none(), "Missing previous Rig selection");
            fs::remove_file(&pending)?;
        }
    }
    if let Some(old) = &old {
        ensure!(old.parent() == Some(root.as_path()));
        if old == &tree {
            install(&home)?;
            return start(&root);
        }
        ensure!(
            !root.join(format!("retired-{build}")).try_exists()?,
            "Refusing a retired server release"
        );
        start(&root)?;
        ensure!(
            schema(old)? <= schema(&tree)?,
            "Refusing an automatic schema downgrade"
        );
    }
    let gate = File::open(&root)?;
    gate.lock()?;
    let mut marker = tempfile::NamedTempFile::new_in(&root)?;
    serde_json::to_writer(&mut marker, &old)?;
    marker.as_file().sync_all()?;
    marker.persist_noclobber(&pending)?;
    gate.sync_all()?;
    if old.is_some() {
        control("stop")?;
    }
    let result = stage(&root, &tree, old.as_deref())
        .and_then(|()| install(&home))
        .and_then(|()| start(&root));
    if result.is_ok() {
        return finish(&root, old.as_deref(), &tree);
    }
    if let Some(old) = old {
        if active()? {
            control("stop")?;
        }
        // SQLite migrates the live file transactionally at Core startup.
        // Once committed, a later failed probe cannot prove no writes
        // followed. Never overwrite that file or run an older schema.
        let db = rusqlite::Connection::open_with_flags(
            profile.join("pages.sqlite"),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let version: u64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
        ensure!(
            version <= schema(&old)?,
            "Core startup failed after migration. Keeping the migrated profile and selected release for recovery"
        );
        drop(db);
        select(&root, &old)?;
        start(&root).context("Could not recover previous Rig service")?;
        finish(&root, None, &old)?;
    }
    result
}
