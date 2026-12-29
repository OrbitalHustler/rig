mod trust;
use super::Launch;
use super::command::{Budget, binary, command};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fs,
    path::Path,
    process::{Command, Output},
};

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
pub struct Profile {
    pub name: String,
    pub root: String,
}

fn ccam(b: &Budget, cwd: &str, args: &[&str]) -> Result<String> {
    let mut cmd = command("ccam")?;
    cmd.current_dir(cwd).args(args);
    b.run(cmd)
}
fn canonical(path: &str) -> Result<String> {
    ensure!(
        Path::new(path).is_absolute() && Path::new(path).is_dir(),
        "Missing directory"
    );
    fs::canonicalize(path)?
        .into_os_string()
        .into_string()
        .map_err(|_| anyhow::anyhow!("Invalid path"))
}
pub fn resolve(b: &Budget, cwd: &str, explicit: Option<&str>) -> Result<Profile> {
    ensure!(canonical(cwd)? == cwd, "Directory changed");
    let mut args = vec!["run", "--dry-run"];
    args.extend(explicit);
    args.push("--bg");
    let dry = ccam(b, cwd, &args)?;
    let accounts: Vec<Value> = serde_json::from_str(&ccam(b, cwd, &["list", "--json"])?)?;
    let mut matches = Vec::new();
    for account in accounts {
        let name = account["name"].as_str().context("Missing account")?;
        let dir = account["dir"].as_str().context("Missing directory")?;
        if explicit.is_some_and(|n| n != name)
            || !name.starts_with(|c: char| c.is_ascii_alphabetic())
            || !name
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        {
            continue;
        }
        if dry.trim_end()
            == format!(
                "CLAUDE_CONFIG_DIR={dir} CCAM_PROFILE={name} {} --bg",
                binary("claude")?.display()
            )
        {
            matches.push(Profile {
                name: name.into(),
                root: canonical(dir)?,
            });
        }
    }
    ensure!(matches.len() == 1, "Ambiguous CCAM account");
    Ok(matches.remove(0))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Agent {
    id: Option<String>,
    session_id: Option<String>,
    name: Option<String>,
    kind: String,
    cwd: Option<String>,
    state: Option<String>,
    pid: Option<u32>,
}
fn inventory(b: &Budget, cwd: &str, profile: &Profile) -> Result<Vec<Agent>> {
    ensure!(
        resolve(b, cwd, Some(&profile.name))? == *profile,
        "Account changed"
    );
    Ok(serde_json::from_str(&ccam(
        b,
        cwd,
        &["run", &profile.name, "agents", "--json", "--all"],
    )?)?)
}
fn launch_name(key: &str) -> String {
    format!("rig-{key}")
}

pub fn prepare(b: &Budget, cwd: &str, profile: &Profile, key: &str) -> Result<Command> {
    ensure!(
        resolve(b, cwd, Some(&profile.name))? == *profile,
        "Account changed"
    );
    let mut cmd = command("ccam")?;
    cmd.current_dir(cwd)
        .args(["run", &profile.name, "--bg", "--name", &launch_name(key)]);
    Ok(cmd)
}

pub fn start(b: &Budget, cwd: &str, key: &str, profile: &Profile, command: Command) -> Launch {
    let Some(trust_root) = Path::new(cwd).parent().and_then(Path::to_str) else {
        return Launch::Refused("Missing conversation directory.".into());
    };
    if trust::ensure_trust(profile, trust_root).is_err() {
        return Launch::Refused(format!(
            "Could not set Claude workspace trust for CCAM {}. Check for a busy lock, invalid JSON or permissions in {}. Nothing was launched. Retry after resolving the issue.",
            profile.name, profile.root
        ));
    }
    if resolve(b, cwd, Some(&profile.name)).as_ref().ok() != Some(profile) {
        return Launch::Refused(
            "Could not recheck the CCAM account. Nothing was launched. Review the launch again."
                .into(),
        );
    }
    let Ok(receipt) = b.dispatch_with_diagnostics(command) else {
        return Launch::Refused("Could not start CCAM. Nothing was launched.".into());
    };
    let uncertain = "Launch uncertain. Check Claude’s native list and workspace trust, then choose Check. No automatic retry.";
    receipt
        .and_then(|out| reconcile_launch(b, cwd, profile, key, trust_root, out))
        .unwrap_or(Launch::Uncertain(uncertain))
}

fn reconcile_launch(
    b: &Budget,
    cwd: &str,
    profile: &Profile,
    key: &str,
    trust_root: &str,
    output: Output,
) -> Result<Launch> {
    if output.status.success() {
        return discover(
            b,
            cwd,
            profile,
            key,
            Some(std::str::from_utf8(&output.stdout)?),
        )
        .map(Launch::Bound);
    }
    // Only the observed native refusal qualifies. Never log or display stderr.
    let refusal = format!(
        "Workspace not trusted. Run `claude` in {cwd} once and accept the trust prompt, then retry.\n"
    );
    ensure!(
        output.status.code() == Some(1)
            && output.stdout.is_empty()
            && output.stderr == refusal.as_bytes(),
        "Unconfirmed launch"
    );
    let name = launch_name(key);
    ensure!(
        !inventory(b, cwd, profile)?
            .iter()
            .any(|agent| agent.name.as_ref() == Some(&name)),
        "Conflicting launch"
    );
    Ok(Launch::Refused(format!(
        "Claude rejected workspace trust for {} with CCAM {}. Check Claude’s configuration and version before retrying.",
        trust_root, profile.name
    )))
}

pub fn discover(
    b: &Budget,
    cwd: &str,
    profile: &Profile,
    key: &str,
    reply: Option<&str>,
) -> Result<String> {
    let agents = inventory(b, cwd, profile)?;
    let name = launch_name(key);
    let mut candidates = agents.iter().filter(|a| a.name.as_ref() == Some(&name));
    let a = candidates.next().context("Not discovered")?;
    ensure!(
        candidates.next().is_none() && a.kind == "background" && a.cwd.as_deref() == Some(cwd),
        "Ambiguous launch"
    );
    let full = a
        .session_id
        .as_ref()
        .filter(|s| super::valid_uuid(s))
        .context("Missing session")?;
    if let Some(output) = reply {
        let id = a.id.as_deref().context("Missing selector")?;
        ensure!(
            output
                .lines()
                .any(|line| line.split_whitespace().take(3).eq(["claude", "attach", id])),
            "Unexpected launch reply"
        );
    }
    Ok(full.clone())
}

#[derive(PartialEq, Serialize, Deserialize)]
pub struct Selector(String);
pub fn live(b: &Budget, cwd: &str, profile: &Profile, full: &str) -> Result<Selector> {
    let mut agents = inventory(b, cwd, profile)?;
    // The background inventory may publish an ID before its worker PID.
    for _ in 0..4 {
        if !agents.iter().any(|a| {
            a.session_id.as_deref() == Some(full)
                && a.pid.is_none()
                && !matches!(a.state.as_deref(), Some("failed" | "stopped" | "completed"))
        }) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
        agents = inventory(b, cwd, profile)?;
    }
    select(&agents, full, cwd)
}
// --bg --resume can fork even a stopped job. Only respawn a unique,
// confirmed stopped background job, then recheck its full native identity.
pub(super) fn restart(
    b: &Budget,
    cwd: &str,
    profile: &Profile,
    session: &str,
) -> Result<&'static str> {
    let agents = inventory(b, cwd, profile)?;
    let mut matching = agents
        .iter()
        .filter(|a| a.session_id.as_deref() == Some(session));
    let job = matching.next().context("Missing original session")?;
    let id = job.id.as_deref().context("Missing selector")?;
    ensure!(
        matching.next().is_none()
            && job.cwd.as_deref() == Some(cwd)
            && job.kind == "background"
            && Selector::valid_id(id)
            && agents
                .iter()
                .filter(|a| a.id.as_deref() == Some(id))
                .count()
                == 1
            && !agents.iter().any(|a| a
                .name
                .as_ref()
                .is_some_and(|n| n.to_ascii_lowercase().contains(id))),
        "Ambiguous Claude job"
    );
    if job.state.as_deref() != Some("stopped") || job.pid.is_some_and(|p| p > 0) {
        return Ok("Claude is not confirmed stopped. The session was left alone.");
    }
    ccam(b, cwd, &["run", &profile.name, "respawn", id])?;
    live(b, cwd, profile, session)?;
    Ok("Claude restarted. Waiting for it to connect.")
}
fn select(agents: &[Agent], full: &str, cwd: &str) -> Result<Selector> {
    let mut found = agents
        .iter()
        .filter(|a| a.session_id.as_deref() == Some(full));
    let a = found.next().context("Missing session")?;
    ensure!(
        found.next().is_none()
            && a.cwd.as_deref() == Some(cwd)
            && a.kind == "background"
            && a.pid.is_some_and(|p| p > 0)
            && matches!(
                a.state.as_deref(),
                Some("idle" | "working" | "blocked" | "running" | "waiting")
            ),
        "Not a live session"
    );
    let id = a.id.as_deref().context("Missing selector")?;
    ensure!(
        Selector::valid_id(id)
            && agents
                .iter()
                .filter(|other| other.id.as_deref() == Some(id))
                .count()
                == 1
            && !agents.iter().any(|other| other
                .name
                .as_ref()
                .is_some_and(|n| n.to_ascii_lowercase().contains(id))),
        "Ambiguous selector"
    );
    Ok(Selector(id.into()))
}
impl Selector {
    fn valid_id(id: &str) -> bool {
        id.len() == 8 && id.bytes().all(|c| c.is_ascii_hexdigit())
    }

    pub fn attach(&self, p: &Profile) -> Result<Command> {
        let mut cmd = command("ccam")?;
        cmd.args(["run", &p.name, "attach", &self.0]);
        Ok(cmd)
    }
    pub(super) fn display_argv(&self, pid: u32) -> Result<Value> {
        let proc = format!("/proc/{pid}");
        let expected = ["claude", "attach", &self.0];
        ensure!(
            fs::read_link(format!("{proc}/exe"))? == binary("claude")?.canonicalize()?
                && fs::read(format!("{proc}/cmdline"))?
                    == format!("{}\0", expected.join("\0")).as_bytes(),
            "Not the original Claude attachment"
        );
        Ok(serde_json::json!(expected))
    }
    pub fn verify(&self, pid: u32, argv: &Value) -> Result<()> {
        ensure!(
            argv == &self.display_argv(pid)?,
            "Not the original Claude attachment"
        );
        Ok(())
    }
}

pub(super) fn catalog(b: &Budget, root: &Path) -> Result<Value> {
    let cwd = root.join("conversations");
    let cwd = if cwd.is_dir() { cwd.as_path() } else { root };
    let profile = resolve(b, cwd.to_str().context("Invalid profile")?, None)?;
    let mut cmd = command("claude")?;
    cmd.current_dir(cwd)
        .env("CLAUDE_CONFIG_DIR", &profile.root)
        .env("CCAM_PROFILE", &profile.name)
        .args([
            "--print",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
            "--no-session-persistence",
            "--tools",
            "",
            "--strict-mcp-config",
            "--settings",
            r#"{"disableAllHooks":true}"#,
        ]);
    let output = b.initialize(cmd)?;
    let reply = output
        .lines()
        .filter_map(|line| serde_json::from_str::<Value>(line).ok())
        .find(|v| v["response"]["request_id"] == "catalog")
        .context("No Claude handshake")?;
    let mut models = vec![];
    let mut default = Value::Null;
    for m in reply["response"]["response"]["models"]
        .as_array()
        .context("Missing models")?
    {
        if m["value"] == "default" {
            default = m["resolvedModel"].clone();
            continue;
        }
        let levels = m["supportedEffortLevels"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let id = m["resolvedModel"]
            .as_str()
            .or_else(|| m["value"].as_str())
            .context("Missing model")?;
        if models.iter().any(|item: &Value| item["id"] == id) {
            continue;
        }
        models.push(serde_json::json!({"id":id,"alias":m["value"],"name":m["displayName"],"efforts":levels,"preferred":m["resolvedModel"]==default}));
    }
    let settings = fs::read(Path::new(&profile.root).join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_slice::<Value>(&s).ok())
        .unwrap_or_default();
    Ok(
        serde_json::json!({"models":models,"model":settings["model"],"effort":settings["effortLevel"]}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn live_selector_is_listed_not_derived_and_must_be_unique() {
        let full = "12345678-0000-4000-8000-000000000000";
        let job = serde_json::json!({"sessionId":full,"id":"aabbccdd","kind":"background","state":"blocked","pid":42,"cwd":"/test"});
        let find = |values: Vec<Value>| {
            select(
                &serde_json::from_value::<Vec<Agent>>(Value::Array(values)).unwrap(),
                full,
                "/test",
            )
        };
        assert_eq!(find(vec![job.clone()]).unwrap().0, "aabbccdd");
        for (field, value) in [
            ("state", "stopped"),
            ("cwd", "/other"),
            ("kind", "interactive"),
            ("id", "aabb"),
            ("sessionId", "unknown"),
        ] {
            let mut changed = job.clone();
            changed[field] = value.into();
            assert!(find(vec![changed]).is_err());
        }
        let mut other = job.clone();
        other["sessionId"] = "another".into();
        assert!(find(vec![job.clone(), other.clone()]).is_err());
        other["id"] = "deadbeef".into();
        other["name"] = "prefix-aabbccdd".into();
        assert!(find(vec![job, other]).is_err());
    }
}
