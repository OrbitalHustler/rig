use super::{
    Budget, Launch, Preview, Profile, Refusal, Store, check_schema,
    codex::{self, Operation, Outcome, ThreadKind},
    load,
    reads::{Access, Query, Snapshot, placement, single},
    start, valid_uuid,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OptionalExtension};
use serde_json::json;
use std::{
    env,
    io::{self, Read},
    path::Path,
};

pub const USAGE: &str =
    "rig conversation add (WHO | --name NAME [--node ID] [--provider codex|claude] [--model MODEL] [--effort LEVEL]) --why TEXT --request-id UUID [--profile DIR]
rig conversation send WHO|up|user [TEXT] --why TEXT --request-id UUID [--profile DIR]
rig conversation wait [WHO...] [--in 20m] [--profile DIR] [--request-id UUID]
rig conversation read [WHO] [--profile DIR] [--request-id UUID]
rig conversation list --profile DIR [--all]
rig conversation status|read|usage|turns WHO --profile DIR
rig conversation send WHO [TEXT] --profile DIR --client-id UUID [--why TEXT] (outside a Rig chat)
rig conversation range WHO --profile DIR --from FIRST --through LAST [--fingerprint SAVED]
rig conversation create --profile DIR [--node ID]... --request-id UUID [--name NAME]

WHO is a Rig UUID, number or rig:conversation/NUMBER.
From your active Rig turn in its original folder, add a new worker by name or take on WHO.
Add assigns future stops to you. Replacing another pilot needs confirmation in Rig.
Send reads stdin if TEXT is omitted. Up reaches your pilot or the user. User reaches the user now.
Accepted means saved in Rig. Agents read without WHO to see delivery. Never repeat with a new ID.
Shell messages appear as Terminal. Check status WHO for terminalMessages by clientId.
Wait for one or more workers or a timer. Waiting alone does not change their pilot.
Imported chat: use --profile DIR. In a Rig-created folder omit --profile for file fallback.
Save the request UUID first. If waiting is true, end your turn. Core wakes you once.
Use read without WHO to check your own wait. With WHO and --profile, give a request ID
to also collect news, or omit that ID to inspect the transcript only.
After a lost reply reuse the same request ID.";
const WAIT_HINT: &str = "From the original folder, run rig conversation wait WHO --profile DIR --request-id UUID and end your turn if waiting is true. See rig conversation --help.";
pub const WHOAMI_USAGE: &str = "rig whoami [--profile DIR]";
pub(super) const MAX_INPUT: usize = 64 * 1024;

pub(super) fn message(inline: Option<&str>) -> Result<String> {
    let mut text = String::new();
    if let Some(words) = inline {
        text.push_str(words);
    } else {
        io::stdin()
            .take(MAX_INPUT as u64 + 1)
            .read_to_string(&mut text)
            .context("Expected UTF-8 on stdin")?;
    }
    ensure!(
        text.len() <= MAX_INPUT && !text.trim().is_empty(),
        "Expected nonblank text up to 64 KiB"
    );
    Ok(text)
}

fn whoami_daemon_error(error: anyhow::Error) -> anyhow::Error {
    // Verify passes socket errors through but wraps peer and handshake failures.
    // Looking through that context could invite approval for an unrelated denial.
    let cause: &(dyn std::error::Error + 'static) = error.as_ref();
    let message = match cause
        .downcast_ref::<io::Error>()
        .and_then(io::Error::raw_os_error)
    {
        Some(libc::EACCES | libc::EPERM) => {
            "Permission denied connecting to the Codex daemon socket"
        }
        _ => "Cannot verify Codex daemon",
    };
    error.context(message)
}

pub(super) fn unique_binding(db: &Connection, root: &str, thread: &str) -> Result<Option<String>> {
    if let Some(root) = root.strip_prefix("claude:") {
        return Ok(db
            .query_one(
                "SELECT rig FROM conversations WHERE provider='claude' AND root=? AND session=?",
                [root, thread],
                |r| r.get(0),
            )
            .optional()?);
    }
    Ok(db.query_one(
        "SELECT rig FROM conversations WHERE provider='codex' AND root=? AND session=? COLLATE NOCASE",
        [root, thread], |r| r.get(0)
    ).optional()?)
}

#[derive(serde::Serialize)]
struct Caller {
    #[serde(skip_serializing_if = "Option::is_none")]
    home: Option<i64>,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<i64>,
    nodes: Vec<i64>,
    profile: std::path::PathBuf,
    executable: String,
}

fn whoami(explicit: Option<&Path>) -> Result<Outcome> {
    let store = Store::open(&caller_profile(explicit)?)?;
    let (caller, link) = origin(&store, Access::AllowOffline)?
        .with_context(|| Refusal("Expected one matching Rig conversation".into()))?;
    if !link.root.starts_with("claude:") {
        verify_caller(&link)?;
    } else {
        ensure!(
            store
                .path
                .join("claude-mods")
                .join(&caller.id)
                .join("token")
                .is_file(),
            "Missing Claude integration"
        );
    }
    Ok(with_wait_hint(Outcome::Success(serde_json::to_value(
        caller,
    )?)))
}

fn with_wait_hint(mut outcome: Outcome) -> Outcome {
    if let Outcome::Success(reply) = &mut outcome {
        reply["hint"] = json!(WAIT_HINT);
    }
    outcome
}

pub(super) fn caller_profile(explicit: Option<&Path>) -> Result<std::path::PathBuf> {
    if let Some(path) = explicit {
        return Ok(path.to_owned());
    }
    Ok(env::current_dir()?
        .parent()
        .filter(|p| p.ends_with("nodes") || p.ends_with("conversations"))
        .and_then(Path::parent)
        .context("Run in the original Rig working directory or specify --profile DIR")?
        .to_owned())
}

pub(crate) fn page_author(store: &Store) -> Result<Option<(String, Bound, Option<String>)>> {
    if env::var_os("CODEX_THREAD_ID").is_none() && env::var_os("CLAUDE_CODE_SESSION_ID").is_none() {
        return Ok(None);
    }
    let Some((caller, link)) = origin(store, Access::CoreRequired)? else {
        return Ok(None);
    };
    if link.root.starts_with("claude:") {
        ensure!(
            store
                .path
                .join("claude-mods")
                .join(&caller.id)
                .join("token")
                .is_file(),
            "Missing Claude integration"
        );
        return Ok(Some((caller.id, link, None)));
    }
    let (mut client, b) = verify_caller(&link)?;
    let turn = client
        .latest_turn(&b, &link.thread)?
        .filter(|t| matches!(t.phase, rig_rules::Phase::Running(_)))
        .map(|t| t.id.to_string());
    Ok(Some((caller.id, link, turn)))
}

pub(super) fn native_caller() -> Result<(String, String)> {
    if let Ok(thread) = env::var("CLAUDE_CODE_SESSION_ID") {
        ensure!(
            valid_uuid(&thread) && env::var_os("CODEX_THREAD_ID").is_none(),
            "Ambiguous Claude identity"
        );
        let path = std::fs::canonicalize(env::var("CLAUDE_CONFIG_DIR")?)?;
        return Ok((
            format!(
                "claude:{}",
                path.to_str().context("Invalid Claude account")?
            ),
            thread,
        ));
    }
    let thread = env::var("CODEX_THREAD_ID").context("Run inside a Rig Codex thread")?;
    ensure!(
        valid_uuid(&thread) && env::var("CODEX_SESSION_ID").as_ref() == Ok(&thread),
        "Missing or conflicting Codex identity"
    );
    Ok((codex::home()?, thread))
}

fn origin(store: &Store, access: Access) -> Result<Option<(Caller, Bound)>> {
    let (root, thread) = native_caller()?;
    let result = (Query::Caller {
        root: root.clone(),
        thread: thread.clone(),
    })
    .read_with(store, access)?;
    if matches!(result, Snapshot::Unbound) {
        return Ok(None);
    }
    let Snapshot::Caller {
        id,
        source: link,
        nodes,
        home,
    } = result
    else {
        bail!("Expected caller")
    };
    link.check(&store.path, &id)?;
    ensure!(
        link.root == root && link.thread == thread && Path::new(&link.cwd) == env::current_dir()?,
        "Invalid conversation link"
    );
    Ok(Some((
        Caller {
            id,
            home,
            page: single(&nodes).copied(),
            nodes,
            profile: store.path.clone(),
            executable: codex::executable(&super::command::rig()?)?,
        },
        link,
    )))
}

fn verify_caller(link: &Bound) -> Result<(codex::Client, Budget)> {
    let root = &link.root;
    let b = Budget::new()?;
    let mut daemon = codex::Client::connect(&b, root).map_err(whoami_daemon_error)?;
    let metadata = daemon.metadata(&b, root, &link.cwd, &link.thread, link.kind())?;
    ensure!(
        metadata["status"]["type"] == "active",
        "Expected an active Codex thread"
    );
    Ok((daemon, b))
}

pub fn conversation_cli(
    args: &[&str],
    list: fn(&Path) -> Result<ConversationList>,
) -> Result<Outcome> {
    let args = match args {
        ["whoami"] => return whoami(None),
        ["whoami", "--profile", dir] if !dir.is_empty() => return whoami(Some(Path::new(dir))),
        ["conversation", "delegate", ..] => bail!(
            "Use rig conversation send, then rig conversation wait from the pilot’s running turn."
        ),
        ["conversation", args @ ..] => args,
        _ => bail!(WHOAMI_USAGE),
    };
    let resolve = |dir: &str, target: &str| -> Result<String> {
        if valid_uuid(target) {
            return Ok(target.to_owned());
        }
        let n = target.strip_prefix("rig:conversation/").unwrap_or(target);
        ensure!(
            !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()),
            USAGE
        );
        let number = n.parse::<i64>().context("Invalid conversation number")?;
        list(Path::new(dir))?
            .conversations
            .into_iter()
            .find(|row| row.number == number)
            .map(|row| row.id)
            .context("No bound conversation with that number")
    };
    if let Some(reply) = super::together::door::command(args, resolve)? {
        return Ok(reply);
    }
    let (profile, id, op) = match args {
        ["create", "--profile", dir, tail @ ..] => {
            let mut rest = tail;
            let mut nodes = Vec::new();
            while let ["--node" | "--page", id, more @ ..] = rest {
                let node = id.parse::<i64>().context("Invalid page ID")?;
                ensure!(node > 0, "Invalid page ID");
                nodes.push(node);
                rest = more;
            }
            nodes.sort_unstable();
            nodes.dedup();
            let ["--request-id", key, tail @ ..] = rest else {
                bail!(USAGE)
            };
            let name = match tail {
                [] => None,
                ["--name", value] => Some(super::SavedName::cli(value)?.0),
                _ => bail!(USAGE),
            };
            ensure!(!dir.is_empty() && super::lowercase_uuid(key), USAGE);
            return create(Path::new(dir), nodes, key, name);
        }
        ["list", "--profile", dir]
        | ["list", "--all", "--profile", dir]
        | ["list", "--profile", dir, "--all"]
            if !dir.is_empty() =>
        {
            let mut list = list(Path::new(dir))?;
            if args.len() == 3 {
                list.conversations.retain(|item| !item.put_away);
            }
            return Ok(Outcome::Success(serde_json::to_value(list)?));
        }
        ["status", id, "--profile", dir] => (dir, id, Operation::Status),
        ["turns", id, "--profile", dir] => (dir, id, Operation::Turns),
        [
            "range",
            id,
            "--profile",
            dir,
            "--from",
            first,
            "--through",
            last,
            tail @ ..,
        ] => {
            let fingerprint = match tail {
                [] => None,
                ["--fingerprint", saved] => Some(*saved),
                _ => bail!(USAGE),
            };
            (
                dir,
                id,
                Operation::Range {
                    first,
                    last,
                    fingerprint,
                },
            )
        }
        ["usage", id, "--profile", dir] => (dir, id, Operation::Usage),
        ["read", id, "--profile", dir] => (dir, id, Operation::Read),
        _ => bail!(USAGE),
    };
    ensure!(!profile.is_empty(), USAGE);
    let id = resolve(profile, id)?;
    let store = Store::open(Path::new(profile))?;
    let (link, messages) = binding(
        &store,
        &id,
        matches!(op, Operation::Status | Operation::Read),
    )?;
    link.check(&store.path, &id)?;
    if link.root.starts_with("claude:") {
        let reader = super::RollbackReader::open(&store.path)?;
        let db = reader.connection()?;
        let mut value = match op {
            Operation::Read => super::bridge::history(super::load(&db, &id)?, None)?,
            Operation::Status => db
                .query_row("SELECT phase FROM see WHERE rig=?", [&id], |r| {
                    r.get::<_, Option<String>>(0)
                })
                .optional()?
                .flatten()
                .map(|v| serde_json::from_str(&v))
                .transpose()?
                .map_or(
                    json!({}),
                    |phase: serde_json::Value| json!({"status":phase}),
                ),
            _ => bail!("This operation requires a Codex conversation"),
        };
        value["id"] = json!(id);
        value["threadId"] = json!(link.thread);
        if !messages.is_empty() {
            value["terminalMessages"] = json!(messages)
        }
        return Ok(Outcome::Success(value));
    }
    let mut outcome = codex::execute(&link.root, &link.cwd, &id, &link.thread, link.kind(), op)?;
    if !messages.is_empty()
        && let Outcome::Success(reply) = &mut outcome
    {
        reply["terminalMessages"] = messages.into();
    }
    Ok(outcome)
}

fn binding(store: &Store, id: &str, receipts: bool) -> Result<(Bound, Vec<serde_json::Value>)> {
    let Snapshot::Binding { link, messages } = (Query::Binding {
        key: id.into(),
        receipts,
    })
    .read(store)?
    else {
        bail!("Expected binding")
    };
    Ok((link, messages))
}

pub(super) fn terminal(
    profile: &Path,
    rig: String,
    client: String,
    why: Option<String>,
    inline: Option<&str>,
    created: u64,
) -> Result<Outcome> {
    use super::together::mail::Terminal;
    use crate::{
        storage::{self, PageOperation},
        transport::Failure,
    };
    let store = Store::open(profile)?;
    if env::var_os("CODEX_THREAD_ID").is_some() || env::var_os("CLAUDE_CODE_SESSION_ID").is_some() {
        ensure!(
            origin(&store, Access::CoreRequired)?.is_none(),
            "From a Rig conversation use send WHO --why TEXT --request-id UUID"
        );
    }
    let text = message(inline)?;
    let (target, _) = binding(&store, &rig, false)?;
    let op = Terminal {
        rig,
        client: client.clone(),
        target,
        why,
        text,
        created,
    };
    match storage::request(&store, PageOperation::Deliver(Box::new(op))) {
        Ok(reply) => Ok(Outcome::Success(reply)),
        Err((_, e)) if e.is::<Refusal>() => Err(e),
        Err((Failure::Unknown, _)) => Ok(Outcome::Uncertain(json!({
            "clientId":client,"delivery":"uncertain",
            "message":"Acceptance unconfirmed. Check status or repeat with the same client ID, recipient, reason and words."
        }))),
        Err((_, e)) => Err(e),
    }
}

#[derive(Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Bound {
    cwd: String,
    root: String,
    pub(super) thread: String,
    imported: bool,
}

impl Bound {
    fn kind(&self) -> ThreadKind {
        ThreadKind::for_link(self.imported)
    }

    pub(super) fn check(&self, profile: &Path, key: &str) -> Result<()> {
        super::check_path(profile, key, &self.cwd, self.imported)
    }
}

pub(crate) fn saved_bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = load(tx, id)?;
    let thread = link.session.context("Expected a bound conversation")?;
    let root = match link.profile {
        Profile::Codex { root } => root,
        Profile::Claude(p) => format!("claude:{}", p.root),
    };
    Ok(Bound {
        cwd: link.cwd,
        root,
        thread,
        imported: link.imported,
    })
}

fn create(profile: &Path, nodes: Vec<i64>, key: &str, name: Option<&str>) -> Result<Outcome> {
    let store = &Store::open(profile)?;
    let preview = Preview::new(
        store,
        key.into(),
        nodes,
        Profile::Codex {
            root: codex::home()?,
        },
    )?;
    let b = Budget::new()?;
    let result = start(
        store,
        &b,
        &preview,
        super::Origin::Cli {
            name: name.map(String::from),
        },
    )?;
    let mut receipt = json!({"id":key, "nodes":preview.nodes});
    if let [page] = preview.nodes.as_slice() {
        receipt["page"] = json!(page);
    }
    match result {
        Launch::Bound(thread) => {
            receipt["threadId"] = json!(thread);
            Ok(Outcome::Success(receipt))
        }
        Launch::BindingUnconfirmed(thread) => {
            receipt["threadId"] = json!(thread);
            receipt["creation"] = json!("started");
            receipt["binding"] = json!("unconfirmed");
            receipt["message"] = json!(
                "Codex started the thread. Rig could not confirm saving its ID. Check with the same request ID."
            );
            Ok(Outcome::Uncertain(receipt))
        }
        Launch::Uncertain(message) => {
            receipt["creation"] = json!("uncertain");
            receipt["message"] = json!(message);
            Ok(Outcome::Uncertain(receipt))
        }
        Launch::Refused(message) => bail!(message),
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct ConversationList {
    pub conversations: Vec<ListItem>,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub struct ListItem {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    home: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    main: bool,
    pub id: String,
    pub number: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pilot: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<i64>,
    nodes: Vec<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    #[serde(
        default,
        rename = "putAway",
        skip_serializing_if = "std::ops::Not::not"
    )]
    put_away: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl super::RollbackReader {
    pub fn conversation_list(&self, mut budget: usize) -> Result<ConversationList> {
        let mut db = self.connection().context("Cannot open profile")?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        let source = super::NAMED_ROWS;
        let mut query = tx.prepare(&format!(
            "SELECT rig,number,name,pilot,EXISTS(SELECT 1 FROM main_chat m JOIN pages p ON p.id=m.node WHERE m.rig=conversations.rig AND p.deleted IS NULL) FROM {source}
         WHERE session IS NOT NULL AND (provider='codex' OR rig IN (SELECT rig FROM see)) ORDER BY number"
        ))?;
        let mut rows = query.query([])?;
        let mut conversations = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get_ref(0)?.as_str()?;
            let place = placement(&tx, id)?;
            let home = super::home::visible_home(&tx, id)?;
            let title = single(&place.titles);
            let name = row.get_ref(2)?.as_str_or_null()?;
            budget = budget
                .checked_sub(id.len() + title.map_or(0, String::len) + name.map_or(0, str::len))
                .context("Conversation list too large")?;
            conversations.push(ListItem {
                home,
                main: row.get(4)?,
                id: id.to_owned(),
                number: row.get(1)?,
                pilot: row.get(3)?,
                page: single(&place.nodes).copied(),
                nodes: place.nodes,
                put_away: place.put_away && home.is_none(),
                title: title.cloned(),
                name: name.map(str::to_owned),
            });
        }
        Ok(ConversationList { conversations })
    }
}

#[test]
fn whoami_only_reports_direct_socket_denials_to_workers() {
    let denied = "Permission denied connecting to the Codex daemon socket";
    let generic = "Cannot verify Codex daemon";
    for errno in [libc::EACCES, libc::EPERM] {
        let error = io::Error::from_raw_os_error(errno);
        assert_eq!(whoami_daemon_error(error.into()).to_string(), denied);
    }
    for errno in [libc::ENOENT, libc::ECONNREFUSED] {
        let error = io::Error::from_raw_os_error(errno);
        assert_eq!(whoami_daemon_error(error.into()).to_string(), generic);
    }
    let peer =
        anyhow::Error::from(io::Error::from_raw_os_error(libc::EACCES)).context("peer identity");
    assert_eq!(whoami_daemon_error(peer).to_string(), generic);
    assert!(include_str!("codex/guidance.md").contains(denied));
}

#[test]
fn dropping_dispatch_profile_preserves_sqlite_locks() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("pages.sqlite");
    let db = Connection::open(&path)?;
    db.execute_batch("CREATE TABLE example(id INTEGER); BEGIN EXCLUSIVE")?;
    let writer = || {
        std::process::Command::new("/usr/bin/python3")
            .env_clear()
            .args([
                "-I",
                "-c",
                r#"import sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=0)
try:
    db.execute("BEGIN IMMEDIATE")
except sqlite3.OperationalError as exc:
    if exc.sqlite_errorcode != sqlite3.SQLITE_BUSY:
        raise
    sys.exit(2)
"#,
            ])
            .arg(&path)
            .status()
    };
    drop(Store::open(dir.path())?);
    assert_eq!(writer()?.code(), Some(2));
    db.execute_batch("ROLLBACK")?;
    assert!(writer()?.success());
    Ok(())
}
