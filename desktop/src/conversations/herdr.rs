pub(super) mod resume;
use super::command::{Budget, command};
use anyhow::{Context, Result, bail, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    env, fs,
    os::unix::{fs::MetadataExt, process::CommandExt},
    process::{self, Stdio},
    thread,
    time::Duration,
};

fn call(b: &Budget, exe: &str, args: &[&str]) -> Result<Value> {
    let mut cmd = command(exe)?;
    cmd.args(args);
    response(&b.run(cmd)?)
}

fn response(output: &str) -> Result<Value> {
    let result: Value = serde_json::from_str(output)?;
    ensure!(result.get("error").is_none(), "Terminal command failed");
    Ok(result)
}
fn app(b: &Budget, args: &[&str]) -> Result<Value> {
    call(b, "herdr-app", args)
}

pub fn wait<T>(b: &Budget, mut check: impl FnMut() -> Result<T>) -> Result<T> {
    for _ in 0..25 {
        if let Ok(result) = check() {
            return Ok(result);
        }
        if b.remaining().is_zero() {
            break;
        }
        thread::sleep(Duration::from_millis(100));
    }
    bail!("Terminal not ready")
}
pub fn show(b: &Budget, database: &std::path::Path) -> Result<()> {
    // Only a new App inherits this profile. Never change the shared command filter.
    let mut child = command("herdr-app")?
        .env(
            "RIG_PROFILE_DIR",
            database.parent().context("Missing profile")?,
        )
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .process_group(0)
        .spawn()?;
    thread::spawn(move || {
        let _ = child.wait();
    });
    wait(b, || app(b, &["ls"]))?;
    Ok(())
}

pub fn argv(db: &str, key: &str, nonce: &str) -> Result<Vec<String>> {
    Ok(vec![
        env::current_exe()?
            .to_str()
            .context("Executable path")?
            .into(),
        "--attach".into(),
        db.into(),
        key.into(),
        nonce.into(),
    ])
}
// Priority rows may show only 112 px of the space name before native detail.
pub(super) fn page_label(title: &str) -> String {
    let mut clean = Vec::new();
    let mut gap = false;
    for c in title.chars() {
        if c.is_whitespace() {
            gap = !clean.is_empty();
        } else if !super::label_control(c) {
            if gap {
                clean.push(' ');
                gap = false;
            }
            clean.push(c);
            if clean.len() >= 96 {
                break;
            }
        }
    }
    let label: String = clean.into_iter().take(96).collect();
    let label = if label.is_empty() {
        "Untitled"
    } else {
        label.trim_end()
    };
    label.to_owned()
}

fn space_name(number: i64, title: &str) -> String {
    format!("Rig #{number} · {}", page_label(title))
}

// Err proves the client never started. Once dispatched, even an error
// response can mean the space exists. The helper may still claim the attempt.
pub fn create(
    b: &Budget,
    cwd: &str,
    number: i64,
    title: &str,
    args: &[String],
) -> Result<Option<String>> {
    let spec = json!({"machine":"","focus":false,"folder":cwd,"name":space_name(number, title),"argv":args});
    let mut cmd = command("herdr-app")?;
    cmd.args(["do", "space.new", &spec.to_string()]);
    let receipt = b.dispatch(cmd)?;
    Ok(receipt
        .and_then(|text| response(&text))
        .ok()
        .and_then(|reply| reply["terminal"].as_str().map(str::to_owned)))
}

#[derive(PartialEq, Serialize, Deserialize)]
pub struct Pin {
    terminal: String,
    created: u64,
    pid: u32,
    start: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) selector: Option<super::Selector>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) ticket: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(super) restored: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    binding: Option<LaunchBinding>,
}

// Comparison only. Core owns replay of the retained helper.
#[derive(PartialEq, Serialize, Deserialize)]
struct LaunchBinding {
    database: String,
    db_dev: String,
    db_ino: String,
    key: String,
    nonce: String,
    launch_exe: Option<String>,
}

pub(super) struct Identity {
    pub start: String,
    pub parent: u32,
    foreground: bool,
    tty: i64,
}
pub(super) fn identity(pid: u32) -> Result<Identity> {
    let stat = fs::read_to_string(format!("/proc/{pid}/stat"))?;
    // Linux stat fields 5 (pgrp), 8 (tpgid), 22 (starttime). comm can contain ')'.
    let fields: Vec<_> = stat
        .rsplit_once(") ")
        .context("Invalid stat")?
        .1
        .split_whitespace()
        .collect();
    let ticks = fields.get(19).context("Missing start")?;
    let boot = fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
    ensure!(fields[0] != "Z", "Exited process");
    Ok(Identity {
        start: format!("{}:{ticks}", boot.trim()),
        parent: fields[1].parse()?,
        tty: fields[4].parse()?,
        foreground: fields[2] == fields[5] && fields[4] != "0",
    })
}
fn local_terminal(terminal: &str) -> bool {
    terminal.starts_with('t')
        && terminal.len() > 1
        && terminal[1..].bytes().all(|c| c.is_ascii_alphanumeric())
}

// ended() compares the exact spelling emitted by identity().
fn decimal(value: &str) -> bool {
    value.parse::<u64>().is_ok_and(|n| n.to_string() == value)
}

pub(super) fn valid_process(pid: u32, start: &str) -> bool {
    (1..=i32::MAX as u32).contains(&pid)
        && start
            .split_once(':')
            .is_some_and(|(boot, ticks)| super::lowercase_uuid(boot) && decimal(ticks))
}

fn inspect(b: &Budget, terminal: &str, codex: bool) -> Result<Value> {
    ensure!(local_terminal(terminal), "Not a local terminal");
    // A copied terminal environment must not choose the evidence source.
    let mut hc = command("hc")?;
    if codex {
        hc.env_remove("HC_TERMINAL_SOCKET")
            .env_remove("HC_TERMINAL_ID");
    }
    hc.args(["get", terminal]);
    let info = response(&b.run(hc)?)?;
    ensure!(
        info["address"] == terminal && (!codex || info["state"] == "live"),
        "Terminal changed"
    );
    Ok(info)
}

fn check_command(info: &Value, args: &[String]) -> Result<()> {
    let argv = info["argv"].as_array().context("Missing command")?;
    ensure!(
        argv.ends_with(json!(args).as_array().unwrap()),
        "Terminal changed"
    );
    Ok(())
}

impl LaunchBinding {
    fn capture(args: &[String], restored: bool) -> Result<Self> {
        let db =
            crate::profile::database_metadata(args[2].as_ref())?.context("Missing database")?;
        Ok(Self {
            database: args[2].clone(),
            db_dev: db.dev().to_string(),
            db_ino: db.ino().to_string(),
            key: args[3].clone(),
            nonce: args[4].clone(),
            launch_exe: (!restored).then(|| args[0].clone()),
        })
    }
}

impl Pin {
    // Storage checks evidence shape. Only the helper observes live processes.
    fn validate_identity(&self, key: &str, nonce: &str) -> Result<&LaunchBinding> {
        let binding = self.binding.as_ref().context("Missing launch binding")?;
        ensure!(
            local_terminal(&self.terminal)
                && self.created > 0
                && valid_process(self.pid, &self.start),
            "Invalid terminal identity"
        );
        ensure!(
            super::valid_uuid(key)
                && super::valid_uuid(nonce)
                && binding.key == key
                && binding.nonce == nonce
                && std::path::Path::new(&binding.database).is_absolute()
                && decimal(&binding.db_dev)
                && decimal(&binding.db_ino)
                && match &binding.launch_exe {
                    Some(exe) => !self.restored && std::path::Path::new(exe).is_absolute(),
                    None => self.restored,
                },
            "Invalid launch binding"
        );
        Ok(binding)
    }

    pub(super) fn bare(data: &str, key: &str, nonce: &str) -> Result<Self> {
        let pin: Self = serde_json::from_str(data)?;
        pin.validate_identity(key, nonce)?;
        ensure!(
            pin.selector.is_none() && pin.ticket.is_none(),
            "Already enriched"
        );
        Ok(pin)
    }

    pub(super) fn validate_evidence(&self) -> Result<Option<&str>> {
        match self.selector.as_ref().context("Missing selector")? {
            super::Selector::Claude(c) => {
                ensure!(
                    !self.restored && self.ticket.is_none() && c.valid(),
                    "Invalid Claude evidence"
                );
                Ok(None)
            }
            super::Selector::Codex(c) => {
                ensure!(
                    self.ticket.as_deref().is_none_or(super::lowercase_uuid),
                    "Invalid ticket"
                );
                Ok(Some(c.saved_thread()?))
            }
        }
    }

    pub(super) fn validate_claim(
        data: &str,
        key: &str,
        nonce: &str,
        session: &str,
        previous: Option<&str>,
    ) -> Result<()> {
        let pin = Self::bare(data, key, nonce)?;
        ensure!(pin.restored == previous.is_some(), "Wrong attachment mode");
        if let Some(previous) = previous {
            let old: Self = serde_json::from_str(previous)?;
            let prior = old.validate_identity(key, nonce)?;
            let current = pin.binding.as_ref().context("Missing launch binding")?;
            ensure!(
                old.ticket.is_some()
                    && old.validate_evidence()? == Some(session)
                    && old.terminal == pin.terminal
                    && old.created == pin.created
                    && (old.pid != pin.pid || old.start != pin.start)
                    && prior.db_dev == current.db_dev
                    && prior.db_ino == current.db_ino,
                "Wrong recovery claim"
            );
        }
        Ok(())
    }

    // Core exposes only shell arguments after recovery. A ticket alone
    // cannot distinguish the original database from an imported link copy.
    fn check_binding(&self, args: &[String]) -> Result<&LaunchBinding> {
        let binding = self.binding.as_ref().context("Missing launch binding")?;
        let db =
            crate::profile::database_metadata(args[2].as_ref())?.context("Missing database")?;
        ensure!(
            binding.db_dev == db.dev().to_string()
                && binding.db_ino == db.ino().to_string()
                && args[3] == binding.key
                && args[4] == binding.nonce,
            "Changed attachment"
        );
        Ok(binding)
    }

    pub fn current(
        b: &Budget,
        args: &[String],
        codex: bool,
        previous: Option<&Self>,
    ) -> Result<Self> {
        let terminal = env::var("HC_TERMINAL_ID")?;
        let restored = previous.is_some();
        let info = inspect(b, &terminal, codex)?;
        if !restored {
            check_command(&info, args)?;
        }
        let created = info["created_ms"].as_u64().context("Missing creation")?;
        let pid = process::id();
        let proc = identity(pid)?;
        ensure!(proc.foreground, "Not foreground");
        if codex {
            ensure!(
                info["pid"] == proc.parent && identity(proc.parent)?.tty == proc.tty,
                "Wrong terminal shell"
            );
        }
        if let Some(old) = previous {
            old.check_binding(args)?;
            ensure!(
                codex
                    && info["keep"] == true
                    && old.terminal == terminal
                    && old.created == created
                    && old.ended(),
                "Wrong recovery terminal"
            );
        }
        Ok(Self {
            terminal,
            created,
            pid,
            start: proc.start,
            selector: None,
            ticket: None,
            restored,
            // attach already matched this helper's argv[0] to current_exe.
            binding: Some(LaunchBinding::capture(args, restored)?),
        })
    }
    pub(super) fn sidebar(&self, provider: &str, session: &str, root: &str) -> Result<Value> {
        let Identity {
            start, foreground, ..
        } = identity(self.pid)?;
        ensure!(
            start == self.start && foreground,
            "Not the original process"
        );
        let mut row = json!({"terminal":self.terminal,"created":self.created,"pid":self.pid});
        match self.selector.as_ref().context("Legacy pin")? {
            super::Selector::Claude(selector) if provider == "claude" => {
                row["foreground"] = selector.display_argv(self.pid)?
            }
            super::Selector::Codex(selector)
                if provider == "codex" && selector.matches(session, root) =>
            {
                row["codex"] = serde_json::to_value(selector.evidence(self.pid)?)?
            }
            _ => bail!("Wrong provider or thread"),
        }
        Ok(row)
    }
    pub fn ended(&self) -> bool {
        match identity(self.pid) {
            Ok(proc) => proc.start != self.start,
            Err(e) => e.downcast_ref::<std::io::Error>().is_some_and(|e| {
                e.kind() == std::io::ErrorKind::NotFound
                    && std::path::Path::new("/proc/self/stat").exists()
                    && matches!(
                        std::path::Path::new(&format!("/proc/{}", self.pid)).try_exists(),
                        Ok(false)
                    )
            }),
        }
    }
    fn pane(&self, b: &Budget) -> Result<String> {
        let listing = app(b, &["ls"])?;
        let mut panes = listing["spaces"]
            .as_array()
            .context("Invalid listing")?
            .iter()
            .filter(|space| space["machine"].is_null())
            .flat_map(|space| space["tabs"].as_array().into_iter().flatten())
            .flat_map(|tab| tab["terminals"].as_array().into_iter().flatten())
            .filter(|term| term["terminal"] == self.terminal);
        let pane = panes
            .next()
            .and_then(|term| term["pane"].as_str())
            .context("Missing pane")?;
        ensure!(panes.next().is_none(), "Multiple panes");
        Ok(pane.into())
    }
    pub(super) fn launch_args(&self, args: &[String], codex: bool) -> Result<Option<Vec<String>>> {
        ensure!(codex || !self.restored, "Only Codex can be restored");
        let binding = self.check_binding(args)?;
        if self.restored {
            return Ok(None);
        }
        let mut expected = args.to_vec();
        expected[2].clone_from(&binding.database);
        expected[0].clone_from(
            binding
                .launch_exe
                .as_ref()
                .context("Missing launch executable")?,
        );
        Ok(Some(expected))
    }

    pub fn verify(
        &self,
        b: &Budget,
        args: &[String],
        expected: Option<&str>,
        selector: &super::Selector,
    ) -> Result<String> {
        ensure!(
            expected.is_none_or(|id| id == self.terminal),
            "Wrong terminal"
        );
        let pane = self.pane(b)?;
        // Core exposes only the shell argv after recovery. The helper has
        // proven continuity against the old pin before claiming this process.
        let codex = matches!(selector, super::Selector::Codex(_));
        let expected_args = self.launch_args(args, codex)?;
        let info = inspect(b, &self.terminal, codex)?;
        if let Some(launch) = expected_args {
            check_command(&info, &launch)?;
        }
        ensure!(
            info["state"] == "live" && info["created_ms"] == self.created,
            "Changed foreground"
        );
        let proc = identity(self.pid)?;
        ensure!(
            proc.start == self.start && proc.foreground,
            "Changed process"
        );
        match selector {
            super::Selector::Claude(c) => {
                ensure!(info["foreground"]["pid"] == self.pid, "Changed foreground");
                c.verify(self.pid, &info["foreground"]["argv"])?;
            }
            super::Selector::Codex(c) => {
                ensure!(
                    self.selector.as_ref() == Some(selector),
                    "Changed daemon or thread"
                );
                c.verify(self.pid, &info)?;
            }
        }
        Ok(pane)
    }
    pub fn focus(&self, b: &Budget) -> Result<()> {
        ensure!(
            app(b, &["do", "pane.focus", "--terminal", &self.terminal])?["ok"] == true,
            "Focus rejected"
        );
        Ok(())
    }
}
pub fn focused(b: &Budget, pane: &str) -> Result<bool> {
    let status = app(b, &["status"])?;
    ensure!(status["focused_pane"] == pane, "Focus not verified");
    Ok(status["overlays"].as_array().is_some_and(Vec::is_empty))
}

#[test]
fn space_labels_keep_the_number_before_untrusted_text() {
    assert_eq!(space_name(12, "  \t\u{202e}\0 "), "Rig #12 · Untitled");
    assert_eq!(
        space_name(23, "  Render\t\n\u{202e}scene \"A\"  "),
        "Rig #23 · Render scene \"A\""
    );
    assert_eq!(
        space_name(123, &"界".repeat(1000)),
        format!("Rig #123 · {}", "界".repeat(96))
    );
}

#[test]
fn only_verified_launch_executables_survive_a_release_change() -> Result<()> {
    let mut pin: Pin = serde_json::from_value(json!({
        "terminal":"t1", "created":1, "pid":2, "start":"boot:3"
    }))?;
    let db = tempfile::NamedTempFile::new()?;
    let current = argv(db.path().to_str().unwrap(), "key", "nonce")?;
    let original =
        json!({"argv":["shell", "/A/rig-pages", "--attach", current[2], "key", "nonce"]});
    // Even the exact command can match a backup at the original pathname.
    for codex in [false, true] {
        assert!(pin.launch_args(&current, codex).is_err());
    }
    pin.restored = true;
    assert!(pin.launch_args(&current, true).is_err());
    pin.restored = false;
    let mut binding = LaunchBinding::capture(&current, false)?;
    binding.launch_exe = Some("/A/rig-pages".into());
    pin.binding = Some(binding);
    assert_eq!(
        pin.launch_args(&current, false)?,
        pin.launch_args(&current, true)?
    );
    let expected = pin.launch_args(&current, true)?.unwrap();
    check_command(&original, &expected)?;
    for index in 1..=5 {
        let mut changed = original.clone();
        changed["argv"][index] = json!("/other/rig-pages");
        assert!(check_command(&changed, &expected).is_err());
    }
    let mut extra = original;
    extra["argv"].as_array_mut().unwrap().push(json!("extra"));
    assert!(check_command(&extra, &expected).is_err());
    pin.restored = true;
    pin.binding.as_mut().unwrap().launch_exe = None;
    assert!(pin.launch_args(&current, true)?.is_none());
    for index in 2..=4 {
        let mut changed = current.clone();
        changed[index].push('x');
        assert!(pin.launch_args(&changed, true).is_err());
    }
    assert!(pin.launch_args(&current, false).is_err());
    Ok(())
}

#[test]
fn launch_evidence_survives_rename_but_never_a_copy() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let old = dir.path().join("old");
    let new = dir.path().join("new");
    fs::write(&old, "db")?;
    let original = argv(old.to_str().unwrap(), "key", "nonce")?;
    let current = argv(new.to_str().unwrap(), "key", "nonce")?;
    let mut pin: Pin =
        serde_json::from_value(json!({"terminal":"t1","created":1,"pid":2,"start":"boot:3"}))?;
    pin.binding = Some(LaunchBinding::capture(&original, false)?);
    fs::rename(&old, &new)?;
    assert_eq!(pin.launch_args(&current, true)?.unwrap(), original);
    fs::copy(&new, &old)?;
    assert!(pin.launch_args(&original, true).is_err());
    pin.restored = true;
    assert!(pin.launch_args(&current, true)?.is_none());
    assert!(pin.launch_args(&original, true).is_err());
    Ok(())
}
