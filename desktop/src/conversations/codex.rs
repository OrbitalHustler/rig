// Only the default local shared daemon. Never fall back to an embedded server.
use super::{
    command::{Budget, binary, command},
    herdr::identity,
    valid_uuid,
};
use anyhow::{Context, Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};
use tokio::net::UnixStream;
use tokio_tungstenite::{
    WebSocketStream, client_async_with_config,
    tungstenite::{Message, protocol::WebSocketConfig},
};

pub(super) fn executable(path: &Path) -> Result<String> {
    let path = which::which(path)?;
    let path = path.to_str().context("Invalid Rig path")?;
    ensure!(!path.chars().any(char::is_control), "Invalid Rig path");
    Ok(path.to_owned())
}

// Codex issues UUIDv7 turn IDs. Its startedAt field has only second precision.
pub(super) fn turn_millis(turn: rig_rules::TurnId) -> u64 {
    (turn.as_u128() >> 80) as u64
}

pub fn home() -> Result<String> {
    let root = super::command::home()?.join(".codex");
    ensure!(root.is_dir(), "Missing Codex home");
    Ok(root
        .canonicalize()?
        .to_str()
        .context("Invalid home")?
        .to_owned())
}

#[derive(PartialEq, Serialize, Deserialize, Clone)]
struct Daemon {
    pid: u32,
    start: String,
}

pub struct Client {
    socket: WebSocketStream<UnixStream>,
    daemon: Daemon,
    next: u32,
}

pub(super) mod audit;
mod daemon;
pub(crate) mod listener;
pub(crate) use daemon::drain;

pub(super) mod existing;
mod messaging;
pub(crate) use messaging::act;
pub(crate) use messaging::act::screenshots::caption;
pub(super) use messaging::execute;
pub use messaging::{Operation, Outcome};

pub(crate) fn message<'a>(error: &anyhow::Error, fallback: &'a str) -> &'a str {
    error
        .downcast_ref::<daemon::Failure>()
        .map_or(fallback, |e| e.0)
}

#[derive(Clone, Copy)]
enum Purpose {
    Interactive,
    Verify,
    Messaging,
}

#[derive(Debug)]
struct MissingAnchor;
impl std::fmt::Display for MissingAnchor {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Missing history anchor")
    }
}
impl std::error::Error for MissingAnchor {}
fn deferred_output() -> Value {
    json!({"commandExecution":true,"mcpToolCall":true})
}

fn result(mut reply: Value) -> Result<Value> {
    if reply["error"]["code"] == -32602
        && reply["error"]["message"]
            .as_str()
            .is_some_and(|s| s.starts_with("cursor.itemId does not identify"))
    {
        return Err(MissingAnchor.into());
    }
    ensure!(
        reply.get("method").is_none()
            && reply.get("error").is_none()
            && reply["result"].is_object(),
        "Unexpected daemon response"
    );
    Ok(reply["result"].take())
}

impl Client {
    pub fn connect(b: &Budget, root: &str) -> Result<Self> {
        Self::open(b, root, Purpose::Verify)
    }

    pub fn interactive(b: &Budget, root: &str) -> Result<Self> {
        Self::open(b, root, Purpose::Interactive)
    }

    fn open(b: &Budget, root: &str, purpose: Purpose) -> Result<Self> {
        ensure!(
            home()? == root,
            daemon::Failure("Codex home changed. Review the original home before retrying.")
        );
        let stream = daemon::connect(b, root, purpose)?;
        b.wait(async {
            let pid = stream
                .peer_cred()?
                .pid()
                .context("Unknown daemon")?
                .try_into()?;
            let daemon = Daemon {
                pid,
                start: identity(pid)?.start,
            };
            // A queued message may include four 8 MiB PNGs encoded as base64.
            let limit = Some(
                if matches!(purpose, Purpose::Messaging) {
                    64
                } else {
                    4
                } * 1024
                    * 1024,
            );
            let config = WebSocketConfig::default()
                .max_message_size(limit)
                .max_frame_size(limit);
            let (socket, _) =
                client_async_with_config("ws://localhost/", stream, Some(config)).await?;
            let mut client = Self {
                socket,
                daemon,
                next: 0,
            };
            let mut params =
                json!({"clientInfo":{"name":"rig","version":env!("CARGO_PKG_VERSION")}});
            if matches!(purpose, Purpose::Messaging | Purpose::Interactive) {
                params["capabilities"] = json!({"experimentalApi":true});
            }
            let init = client.call("initialize", params).await?;
            ensure!(init["codexHome"] == root, "Unexpected Codex home");
            client
                .socket
                .send(Message::text(r#"{"method":"initialized"}"#))
                .await?;
            Ok(client)
        })
        .context(daemon::Failure(
            "Could not verify the shared Codex server. Check its version and home.",
        ))
    }

    async fn call(&mut self, method: &str, params: Value) -> Result<Value> {
        result(self.exchange(method, params).await?)
    }

    async fn exchange(&mut self, method: &str, params: Value) -> Result<Value> {
        self.next += 1;
        let request = json!({"id":self.next,"method":method,"params":params});
        self.socket.send(Message::text(request.to_string())).await?;
        while let Some(frame) = self.socket.next().await {
            if let Message::Text(text) = frame? {
                let msg: Value = serde_json::from_str(&text)?;
                if msg.get("id").is_none() && msg["method"].is_string() {
                    continue;
                }
                ensure!(
                    msg["id"] == self.next && msg.get("method").is_none(),
                    "Unexpected daemon response"
                );
                return Ok(msg);
            }
        }
        bail!("Daemon disconnected")
    }

    pub(super) fn guidance(&mut self, b: &Budget, cwd: &str) -> Result<String> {
        let exe = executable(&super::command::rig()?)?;
        let rig = shlex::try_quote(&exe)?;
        // A thread override replaces the configured directive. Preserve it.
        let settings = b.wait(self.call("config/read", json!({"cwd":cwd})))?;
        let existing = match settings["config"].get("developer_instructions") {
            Some(Value::Null) => "",
            Some(Value::String(text)) => text,
            _ => bail!("Cannot verify Codex instructions"),
        };
        Ok(format!(
            "{existing}\n\n{}",
            concat!(
                include_str!("codex/guidance.md"),
                "\n",
                include_str!("coordination.md")
            )
            .replace("{rig}", &rig)
        ))
    }

    // Confirm identity first. Even a named thread can still be memory-only.
    // The caller commits the ID before attempting to materialize history.
    pub async fn start(
        mut self,
        cwd: &str,
        key: &str,
        guidance: String,
        folder: Option<String>,
        choice: &super::bridge::Choice,
    ) -> Result<String> {
        let mut args = json!({"cwd":cwd,"developerInstructions":guidance});
        if let Some(folder) = folder {
            args["runtimeWorkspaceRoots"] = json!([cwd, folder]);
        }
        choice.codex(&mut args);
        let result = self.call("thread/start", args).await?;
        let id = ThreadKind::Managed.validate(&result["thread"], cwd)?;
        ensure!(id != key, "Unexpected thread");
        let name = format!("rig-{key}");
        self.call("thread/name/set", json!({"threadId":id,"name":name}))
            .await?;
        let saved = self.read(ThreadKind::Managed, cwd, id, false).await?;
        ensure!(saved["name"] == name, "Name unconfirmed");
        Ok(id.into())
    }

    async fn read(&mut self, kind: ThreadKind, cwd: &str, id: &str, turns: bool) -> Result<Value> {
        let mut result = self
            .call("thread/read", json!({"threadId":id,"includeTurns":turns}))
            .await?;
        ensure!(
            kind.validate(&result["thread"], cwd)? == id,
            "Unexpected thread"
        );
        Ok(result["thread"].take())
    }

    pub(super) fn latest_turn(
        &mut self,
        b: &Budget,
        thread: &str,
    ) -> Result<Option<rig_rules::Turn>> {
        let page = b.wait(self.call(
            "thread/turns/list",
            json!({"threadId":thread,"sortDirection":"desc","itemsView":"notLoaded","limit":1}),
        ))?;
        page["data"]
            .as_array()
            .context("Missing turns")?
            .first()
            .map(|t| listener::facts::turn(t, None))
            .transpose()
    }

    // Observation must never bootstrap history or load turns.
    pub(super) fn metadata(
        &mut self,
        b: &Budget,
        root: &str,
        cwd: &str,
        thread: &str,
        kind: ThreadKind,
    ) -> Result<Value> {
        let metadata = b
            .wait(self.read(kind, cwd, thread, false))
            .context("Cannot verify Codex thread")?;
        verify_history(root, thread, &metadata)?;
        Ok(metadata)
    }

    async fn require_rollout(
        &mut self,
        root: &str,
        cwd: &str,
        managed_key: Option<&str>,
        id: &str,
        t: &Value,
    ) -> Result<()> {
        let path = rollout_path(root, id, t)?;
        // 0.157.1 advertises a path before writing it. Reading the empty
        // history flushes the still-loaded thread without submitting a turn.
        // Never hydrate a saved transcript or try to reconstruct cold history.
        if !path.try_exists()? {
            let key = managed_key.context("Missing imported history")?;
            ensure!(
                t["status"]["type"] == "idle"
                    && t["preview"] == ""
                    && t["name"] == format!("rig-{key}"),
                "Missing saved history"
            );
            let saved = self.read(ThreadKind::Managed, cwd, id, true).await?;
            ensure!(
                saved["path"] == t["path"]
                    && saved["name"] == t["name"]
                    && saved["turns"].as_array().is_some_and(Vec::is_empty),
                "History changed"
            );
        }
        verify_file(path)
    }
}

// Codex thread/revert keeps the thread ID and appends a new rollout ID.
// Only the first UUID owns the history. The timestamp just delimits the IDs.
fn rollout_owner(name: &str) -> Option<&str> {
    let core = name.strip_prefix("rollout-")?.strip_suffix(".jsonl")?;
    let pattern = "YYYY-MM-DDTHH-MM-SS-";
    let (stamp, ids) = core.split_at_checked(pattern.len())?;
    if !stamp
        .bytes()
        .zip(pattern.bytes())
        .all(|(c, mark)| match mark {
            b'-' | b'T' => c == mark,
            _ => c.is_ascii_digit(),
        })
    {
        return None;
    }
    let owner = match ids.split_once('_') {
        Some((owner, rollout)) if valid_uuid(rollout) && !owner.eq_ignore_ascii_case(rollout) => {
            owner
        }
        Some(_) => return None,
        None => ids,
    };
    valid_uuid(owner).then_some(owner)
}

fn rollout_path<'a>(root: &str, id: &str, t: &'a Value) -> Result<&'a Path> {
    let path = Path::new(t["path"].as_str().context("Missing rollout path")?);
    let relative = path.strip_prefix(Path::new(root).join("sessions"))?;
    ensure!(
        relative
            .components()
            .all(|part| matches!(part, std::path::Component::Normal(_)))
            && path
                .file_name()
                .and_then(|n| n.to_str())
                .and_then(rollout_owner)
                == Some(id),
        "Unexpected rollout path"
    );

    Ok(path)
}

fn verify_history(root: &str, thread: &str, metadata: &Value) -> Result<()> {
    verify_file(rollout_path(root, thread, metadata)?).context("Missing saved history")
}

fn verify_file(path: &Path) -> Result<()> {
    let file = path.symlink_metadata()?;
    ensure!(
        file.is_file() && file.len() > 0 && path.canonicalize()? == path,
        "Unavailable rollout"
    );
    Ok(())
}

// Only an imported conversation can have fork ancestry. Its own ID is
// always the routing target, even if the listing omitted the source ID.
#[derive(Clone, Copy)]
pub(super) enum ThreadKind {
    Managed,
    Existing,
}

impl ThreadKind {
    pub(super) fn for_link(imported: bool) -> Self {
        if imported {
            Self::Existing
        } else {
            Self::Managed
        }
    }

    fn validate<'a>(self, t: &'a Value, cwd: &str) -> Result<&'a str> {
        let id = t["id"].as_str().context("Missing thread ID")?;
        ensure!(
            valid_uuid(id)
                && t["sessionId"] == id
                && t["ephemeral"] == false
                && t["cwd"].as_str() == Some(cwd)
                && t["parentThreadId"].is_null()
                && t["source"].get("subAgent").is_none()
                && t["attachedToThreadId"].is_null(),
            "Unexpected thread"
        );
        if !t["forkedFromId"].is_null() {
            ensure!(
                matches!(self, Self::Existing)
                    && t["forkedFromId"].as_str().is_some_and(
                        |source| valid_uuid(source) && !source.eq_ignore_ascii_case(id)
                    ),
                "Unexpected fork"
            );
        }
        Ok(id)
    }
}

#[derive(PartialEq, Serialize, Deserialize)]
pub struct Selector {
    thread: String,
    daemon: Daemon,
}

#[derive(Debug)]
pub struct HistoryUnavailable;
impl std::fmt::Display for HistoryUnavailable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Could not verify the Codex rollout")
    }
}

#[derive(Clone, Copy)]
pub enum Lookup {
    Resume,
    Verify,
    Attached,
}

pub(super) fn lookup(
    b: &Budget,
    root: &str,
    link: &super::Link,
    id: &str,
    reason: Lookup,
) -> Result<Selector> {
    let mut client = match reason {
        Lookup::Resume => Client::interactive(b, root)?,
        Lookup::Verify | Lookup::Attached => Client::connect(b, root)?,
    };
    let kind = ThreadKind::for_link(link.imported);
    let t = b.wait(client.read(kind, &link.cwd, id, false))?;
    match t["status"]["type"].as_str() {
        Some("idle" | "active") => (),
        Some("notLoaded") if !matches!(reason, Lookup::Attached) => (),
        _ => bail!("Thread unavailable"),
    }
    let managed_key = (!link.imported).then_some(link.key.as_str());
    b.wait(client.require_rollout(root, &link.cwd, managed_key, id, &t))
        .context(HistoryUnavailable)?;
    Ok(Selector {
        thread: id.into(),
        daemon: client.daemon,
    })
}

#[derive(Serialize)]
pub struct Evidence {
    shell: u32,
    titles: [String; 2],
}

impl Selector {
    pub(super) fn saved_thread(&self) -> &str {
        &self.thread
    }

    pub fn matches(&self, session: &str, root: &str) -> bool {
        self.thread == session && home().is_ok_and(|current| current == root)
    }

    fn args(&self) -> [&str; 6] {
        [
            "-c",
            r#"tui.terminal_title=["thread-id"]"#,
            "--remote",
            "unix://",
            "resume",
            &self.thread,
        ]
    }
    pub fn attach(&self, root: &str) -> Result<Command> {
        let mut cmd = command("codex")?;
        cmd.env("CODEX_HOME", root).args(self.args());
        Ok(cmd)
    }

    // Codex denies /proc/pid/exe and hc lacks foreground in this case.
    // Only the pinned helper can exec this command. The title changes on
    // /new even though the process and full resume argv stay the same.
    pub fn evidence(&self, pid: u32) -> Result<Evidence> {
        ensure!(
            identity(self.daemon.pid)?.start == self.daemon.start,
            "Daemon changed"
        );
        let exe = binary("codex")?;
        let expected = format!("{}\0{}\0", exe.display(), self.args().join("\0"));
        ensure!(
            fs::read(format!("/proc/{pid}/cmdline"))? == expected.as_bytes(),
            "Command changed"
        );
        let clipped = self.thread.get(..29).context("Invalid thread")?;
        Ok(Evidence {
            shell: identity(pid)?.parent,
            titles: [self.thread.clone(), format!("{clipped}...")],
        })
    }
    pub fn verify(&self, pid: u32, info: &Value) -> Result<()> {
        let expected = self.evidence(pid)?;
        ensure!(
            info["pid"] == expected.shell
                && info["status"]["app"] == "codex"
                && expected.titles.iter().any(|title| info["title"] == *title),
            "Codex attachment changed"
        );
        Ok(())
    }
}

pub(super) fn catalog(b: &Budget, store: &super::Store, key: Option<&str>) -> Result<Value> {
    let root = home()?;
    let mut client = Client::interactive(b, &root)?;
    let mut models = vec![];
    let mut cursor = Value::Null;
    loop {
        let page = b.wait(client.call("model/list", json!({"cursor":cursor,"limit":100})))?;
        for m in page["data"].as_array().context("Invalid model list")? {
            if m["hidden"] == true {
                continue;
            }
            let levels = m["supportedReasoningEfforts"]
                .as_array()
                .context("Missing levels")?
                .iter()
                .map(|v| &v["reasoningEffort"])
                .collect::<Vec<_>>();
            models.push(json!({"id":m["model"],"name":m["displayName"],"efforts":levels,"recommended":m["defaultReasoningEffort"],"preferred":m["isDefault"]}));
        }
        cursor = page["nextCursor"].clone();
        if cursor.is_null() {
            break;
        }
    }
    let config = b
        .wait(client.call("config/read", json!({})))
        .unwrap_or_default();
    let config = &config["config"];
    let thread = if let Some(id) = key {
        let link = store.link(id)?;
        let super::Profile::Codex { root } = link.profile else {
            bail!("Wrong provider")
        };
        client
            .metadata(
                b,
                &root,
                &link.cwd,
                &link.session.context("Not bound")?,
                ThreadKind::for_link(link.imported),
            )
            .unwrap_or_default()
    } else {
        Value::Null
    };
    Ok(
        json!({"models":models,"model":config["model"],"effort":config["model_reasoning_effort"],"actual":thread["model"],"actualEffort":thread["reasoningEffort"]}),
    )
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollout_belongs_only_to_the_stable_thread() {
        let a = "01234567-89ab-7def-8000-000000000001";
        let b = "01234567-89ab-7def-8000-000000000002";
        let prefix = "rollout-2026-01-02T03-04-05-";
        for (ids, owner) in [
            (a.to_owned(), a),
            (format!("{a}_{b}"), a),
            (format!("{b}_{a}"), b),
        ] {
            let name = format!("{prefix}{ids}.jsonl");
            assert_eq!(rollout_owner(&name), Some(owner));
        }
        for name in [
            format!("{prefix}{a}_zero.jsonl"),
            format!("{prefix}{a}_.jsonl"),
            format!("{prefix}{a}_{}.jsonl", a.to_uppercase()),
            format!("{prefix}{a}_{b}_{a}.jsonl"),
            format!("{prefix}{b}-{a}.jsonl"),
            format!("{prefix}bad_{a}.jsonl"),
            format!("{prefix}{a}_{b}.jsonl.bak"),
            format!("rollout-2026-01-02X03-04-05-{a}.jsonl"),
            format!("rollout-test-{a}.jsonl"),
            format!("other-{prefix}{a}.jsonl"),
        ] {
            assert_eq!(rollout_owner(&name), None, "{name}");
        }
    }
}
