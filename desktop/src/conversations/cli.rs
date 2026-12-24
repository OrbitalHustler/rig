use super::{
    Budget, Launch, Preview, Profile, Refusal, State, Store, check_schema,
    codex::{self, Operation, Outcome, ThreadKind},
    load,
    reads::{Access, Bindings, Query, Snapshot, placement, single},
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

pub const USAGE: &str = "rig conversation list --profile DIR [--all] or rig conversation status|read|usage|turns|send|delegate [RIG_UUID|NUMBER|rig:conversation/NUMBER] --profile DIR [--client-id UUID for send or delegate] or rig conversation range RIG_UUID|NUMBER|rig:conversation/NUMBER --profile DIR --from FIRST --through LAST [--fingerprint SAVED] or rig conversation create --profile DIR [--node ID]... --request-id UUID [--name NAME]";
pub const WHOAMI_USAGE: &str = "rig whoami [--profile DIR]";
const MAX_INPUT: usize = 64 * 1024;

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
    Ok(db.query_one(
        "SELECT rig FROM conversations WHERE provider='codex' AND root=? AND session=? COLLATE NOCASE",
        [root, thread], |r| r.get(0)
    ).optional()?)
}

#[derive(serde::Serialize)]
struct Caller {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    page: Option<i64>,
    nodes: Vec<i64>,
    profile: std::path::PathBuf,
    executable: String,
}

fn whoami(explicit: Option<&Path>) -> Result<Outcome> {
    let store = Store::open(&caller_profile(explicit)?)?;
    let (caller, link, _) = caller(&store, None)?;
    verify_caller(&link)?;
    Ok(Outcome::Success(serde_json::to_value(caller)?))
}

fn caller_profile(explicit: Option<&Path>) -> Result<std::path::PathBuf> {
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

type Origin = (Caller, Bound, Option<Bound>);

pub(crate) fn page_author(store: &Store) -> Result<Option<(String, Bound)>> {
    if env::var_os("CODEX_THREAD_ID").is_none() {
        return Ok(None);
    }
    let Some((caller, link, _)) = origin(store, None, Access::CoreRequired)? else {
        return Ok(None);
    };
    verify_caller(&link)?;
    Ok(Some((caller.id, link)))
}

fn caller(store: &Store, worker: Option<&str>) -> Result<Origin> {
    origin(store, worker, Access::AllowOffline)?
        .with_context(|| Refusal("Expected one matching Rig conversation".into()))
}

fn origin(store: &Store, worker: Option<&str>, access: Access) -> Result<Option<Origin>> {
    let thread = env::var("CODEX_THREAD_ID").context("Run inside a Rig Codex thread")?;
    ensure!(
        valid_uuid(&thread) && env::var("CODEX_SESSION_ID").as_ref() == Ok(&thread),
        "Missing or conflicting Codex identity"
    );
    let root = codex::home()?;
    let result = (Query::Caller {
        root: root.clone(),
        thread: thread.clone(),
        worker: worker.map(str::to_owned),
    })
    .read_with(store, access)?;
    if matches!(result, Snapshot::Unbound) {
        return Ok(None);
    }
    let Snapshot::Caller {
        id,
        source: link,
        nodes,
        worker: target,
    } = result
    else {
        bail!("Expected caller")
    };
    link.check(store, &id)?;
    ensure!(
        link.root == root && link.thread == thread && Path::new(&link.cwd) == env::current_dir()?,
        "Invalid Codex link"
    );
    match (worker, &target) {
        (Some(key), Some(w)) => {
            w.check(store, key)?;
        }
        (None, None) => (),
        _ => bail!("Unexpected worker"),
    }
    Ok(Some((
        Caller {
            id,
            page: single(&nodes).copied(),
            nodes,
            profile: store.path.clone(),
            executable: codex::executable(&env::current_exe()?)?,
        },
        link,
        target,
    )))
}

fn verify_caller(link: &Bound) -> Result<()> {
    let root = &link.root;
    let b = Budget::new()?;
    let mut daemon = codex::Client::connect(&b, root).map_err(whoami_daemon_error)?;
    let metadata = daemon.metadata(&b, root, &link.cwd, &link.thread, link.kind())?;
    ensure!(
        metadata["status"]["type"] == "active",
        "Expected an active Codex thread"
    );
    Ok(())
}

pub fn conversation_cli(
    args: &[&str],
    list: fn(&Path) -> Result<ConversationList>,
) -> Result<Outcome> {
    let args = match args {
        ["whoami"] => return whoami(None),
        ["whoami", "--profile", dir] if !dir.is_empty() => return whoami(Some(Path::new(dir))),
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
            .context("No bound Codex conversation with that number")
    };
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
        [
            action @ ("send" | "delegate"),
            id,
            "--profile",
            dir,
            "--client-id",
            client,
        ] if valid_uuid(client) && !dir.is_empty() => {
            let id = resolve(dir, id)?;
            let store = Store::open(Path::new(dir))?;
            let mut text = String::new();
            io::stdin()
                .take(MAX_INPUT as u64 + 1)
                .read_to_string(&mut text)
                .context("Expected UTF-8 on stdin")?;
            ensure!(
                text.len() <= MAX_INPUT && !text.trim().is_empty(),
                "Expected nonblank text up to 64 KiB"
            );
            return dispatch(&store, &id, client, text, *action == "delegate");
        }
        _ => bail!(USAGE),
    };
    ensure!(!profile.is_empty(), USAGE);
    let id = resolve(profile, id)?;
    let store = Store::open(Path::new(profile))?;
    let link = binding(&store, &id)?;
    codex::execute(&link.root, &link.cwd, &id, &link.thread, link.kind(), op)
}

fn binding(store: &Store, id: &str) -> Result<Bound> {
    let Snapshot::Binding(link) = (Query::Binding { key: id.into() }).read(store)? else {
        bail!("Expected binding")
    };
    link.check(store, id)?;
    Ok(link)
}

fn dispatch(
    store: &Store,
    worker: &str,
    client: &str,
    text: String,
    delegate: bool,
) -> Result<Outcome> {
    let (link, coordinator) = if delegate {
        let (caller, source, target) = caller(store, Some(worker))?;
        (target.context("Missing worker")?, Some((caller, source)))
    } else {
        (binding(store, worker)?, None)
    };
    let verify = || {
        if let Some((caller, _)) = &coordinator {
            Bindings::Client(store).pair(worker, &caller.id)?;
        } else {
            binding(store, worker)?;
        }
        Ok(())
    };
    if let Some((_, source)) = &coordinator {
        verify_caller(source)?;
        verify()?;
    }
    let mut outcome = codex::execute(
        &link.root,
        &link.cwd,
        worker,
        &link.thread,
        link.kind(),
        Operation::Send {
            client,
            text,
            before_add: &verify,
        },
    )?;
    // A local write failure after acceptance must never turn into a send refusal.
    if let (Some((caller, _)), Outcome::Success(receipt)) = (coordinator, &mut outcome) {
        let saved = State::Delegate {
            coordinator: caller.id.clone(),
            worker: worker.into(),
            client: client.into(),
        }
        .write(store);
        receipt["coordinator"] = json!(caller.id);
        receipt["delegationSaved"] = json!(saved.is_ok());
        if saved.is_err() {
            receipt["warning"] =
                json!("Queued but could not confirm the delegation link. Do not resend.");
        }
    }
    Ok(outcome)
}

#[derive(PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Bound {
    cwd: String,
    root: String,
    thread: String,
    imported: bool,
}

impl Bound {
    fn kind(&self) -> ThreadKind {
        ThreadKind::for_link(self.imported)
    }

    pub(super) fn check(&self, store: &Store, key: &str) -> Result<()> {
        super::check_path(&store.path, key, &self.cwd, self.imported)
    }

    // Directory availability is checked outside the SQLite transaction.
    pub(super) fn saved_pair(
        tx: &Connection,
        worker: &str,
        coordinator: &str,
    ) -> Result<[Self; 2]> {
        let pair = [saved_bound(tx, worker)?, saved_bound(tx, coordinator)?];
        ensure!(
            !pair[0].thread.eq_ignore_ascii_case(&pair[1].thread),
            Refusal("Expected two distinct Codex threads".into())
        );
        Ok(pair)
    }
}

impl Bindings<'_> {
    pub fn execute(
        self,
        worker: &str,
        coordinator: &str,
        target_worker: bool,
        op: Operation<'_>,
    ) -> Result<Outcome> {
        let pair = self.pair(worker, coordinator)?;
        let (id, link) = if target_worker {
            (worker, &pair[0])
        } else {
            (coordinator, &pair[1])
        };
        codex::execute(&link.root, &link.cwd, id, &link.thread, link.kind(), op)
    }
}

pub(crate) fn saved_bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = load(tx, id)?;
    let (Profile::Codex { root }, Some(thread)) = (link.profile, link.session) else {
        bail!(Refusal("Expected a bound Codex conversation".into()));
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
    pub id: String,
    pub number: i64,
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
            "SELECT rig,number,name FROM {source}
         WHERE provider='codex' AND session IS NOT NULL ORDER BY number"
        ))?;
        let mut rows = query.query([])?;
        let mut conversations = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get_ref(0)?.as_str()?;
            let place = placement(&tx, id)?;
            let title = single(&place.titles);
            let name = row.get_ref(2)?.as_str_or_null()?;
            budget = budget
                .checked_sub(id.len() + title.map_or(0, String::len) + name.map_or(0, str::len))
                .context("Conversation list too large")?;
            conversations.push(ListItem {
                id: id.to_owned(),
                number: row.get(1)?,
                page: single(&place.nodes).copied(),
                nodes: place.nodes,
                put_away: place.put_away,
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
