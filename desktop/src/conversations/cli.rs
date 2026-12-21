use super::{
    Budget, Launch, Preview, Profile, State, check_schema,
    codex::{self, Operation, Outcome, ThreadKind},
    load, managed_folder, read_only, start, valid_uuid,
};
use crate::storage::Pinned;
use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde_json::json;
use std::{
    env,
    io::{self, Read, Write},
    path::Path,
};

const USAGE: &str = "rig conversation list|status|read|usage|turns|send|delegate [RIG_UUID] --profile DIR [--client-id UUID for send or delegate] or rig conversation range RIG_UUID --profile DIR --from FIRST --through LAST [--fingerprint SAVED] or rig conversation create --profile DIR --page ID --request-id UUID [--name NAME]";
const MAX_INPUT: usize = 64 * 1024;

pub fn conversation_cli(list: fn(&Path) -> Result<ConversationList>) -> i32 {
    let (code, output) = match run(list) {
        Ok(Outcome::Success(value)) => (0, value),
        Ok(Outcome::Uncertain(value)) => (2, value),
        Err(error) => (1, json!({"error":error.to_string()})),
    };
    let mut stdout = io::stdout().lock();
    if writeln!(stdout, "{output}")
        .and_then(|_| stdout.flush())
        .is_err()
    {
        return 2;
    }
    code
}

fn validate_ids(id: &str, thread: &str) -> Result<()> {
    ensure!(
        valid_uuid(id) && valid_uuid(thread) && !thread.eq_ignore_ascii_case(id),
        "Invalid Codex link"
    );
    Ok(())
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

fn unique_binding(db: &Connection, root: &str, thread: &str) -> Result<String> {
    db.query_one(
        "SELECT rig FROM conversations WHERE provider='codex' AND root=? AND session=? COLLATE NOCASE",
        [root, thread], |r| r.get(0)
    ).context("Expected one matching Rig conversation")
}

#[derive(serde::Serialize)]
struct Caller {
    id: String,
    page: i64,
    profile: std::path::PathBuf,
    executable: String,
}

fn whoami(explicit: Option<&Path>) -> Result<Outcome> {
    let (caller, link) = caller(explicit)?;
    verify_caller(&link)?;
    Ok(Outcome::Success(serde_json::to_value(caller)?))
}

fn caller(explicit: Option<&Path>) -> Result<(Caller, Bound)> {
    let thread = env::var("CODEX_THREAD_ID").context("Run inside a Rig Codex thread")?;
    ensure!(
        valid_uuid(&thread) && env::var("CODEX_SESSION_ID").as_ref() == Ok(&thread),
        "Missing or conflicting Codex identity"
    );
    let cwd = env::current_dir()?;
    let profile = match explicit {
        Some(path) => path.to_owned(),
        None => cwd
            .parent()
            .filter(|p| p.ends_with("nodes"))
            .and_then(Path::parent)
            .context("Run in the original Rig page directory or specify --profile DIR")?
            .to_owned(),
    };
    let root = codex::home()?;
    let (id, link) = {
        let mut db = reader(&profile)?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        let id = unique_binding(&tx, &root, &thread)?;
        let link = bound(&tx, &id)?;
        ensure!(
            link.thread == thread && Path::new(&link.cwd) == cwd,
            "Invalid Codex link"
        );
        (id, link)
    };
    Ok((
        Caller {
            id,
            page: link.page,
            profile: profile.canonicalize()?,
            executable: codex::executable(&env::current_exe()?)?,
        },
        link,
    ))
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

fn run(list: fn(&Path) -> Result<ConversationList>) -> Result<Outcome> {
    let args = env::args_os()
        .skip(1)
        .map(|s| s.into_string().map_err(|_| anyhow::anyhow!(USAGE)))
        .collect::<Result<Vec<_>>>()?;
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let args = match args.as_slice() {
        ["whoami"] => return whoami(None),
        ["whoami", "--profile", dir] if !dir.is_empty() => return whoami(Some(Path::new(dir))),
        ["conversation", args @ ..] => args,
        _ => bail!("Usage: rig whoami [--profile DIR]"),
    };
    let (profile, id, op) = match args {
        [
            "create",
            "--profile",
            dir,
            "--page",
            page,
            "--request-id",
            key,
            tail @ ..,
        ] => {
            let name = match tail {
                [] => None,
                ["--name", value] => Some(super::SavedName::cli(value)?.0),
                _ => bail!(USAGE),
            };
            ensure!(!dir.is_empty() && super::lowercase_uuid(key), USAGE);
            let page = page.parse::<i64>().context("Invalid page ID")?;
            ensure!(page > 0, "Invalid page ID");
            return create(Path::new(dir), page, key, name);
        }
        ["list", "--profile", dir] if !dir.is_empty() => {
            let list = list(Path::new(dir))?;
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
            let pin = Pinned::open(Path::new(dir))?;
            let mut text = String::new();
            io::stdin()
                .take(MAX_INPUT as u64 + 1)
                .read_to_string(&mut text)
                .context("Expected UTF-8 on stdin")?;
            ensure!(
                text.len() <= MAX_INPUT && !text.trim().is_empty(),
                "Expected nonblank text up to 64 KiB"
            );
            return dispatch(&pin, id, client, text, *action == "delegate");
        }
        _ => bail!(USAGE),
    };
    ensure!(!profile.is_empty(), USAGE);
    let history = matches!(
        op,
        Operation::Usage | Operation::Turns | Operation::Range { .. }
    );
    let mut db = if history {
        super::rollback_reader(&database_path(Path::new(profile))?)?
    } else {
        reader(Path::new(profile))?
    };
    let tx = db.transaction()?;
    check_schema(&tx)?;
    let link = if history {
        unique_bound(&tx, id)?
    } else {
        bound(&tx, id)?
    };
    drop(tx);
    drop(db);
    codex::execute(&link.root, &link.cwd, id, &link.thread, link.kind(), op)
}

fn dispatch(
    pin: &Pinned,
    worker: &str,
    client: &str,
    text: String,
    delegate: bool,
) -> Result<Outcome> {
    pin.verify()?;
    let path = &pin.store.path;
    let coordinator = delegate.then(|| caller(Some(path))).transpose()?;
    let target = || -> Result<Bound> {
        pin.verify()?;
        let link = if let Some((caller, original)) = &coordinator {
            let [worker, source] = Bound::pair(path, worker, &caller.id)?;
            ensure!(
                source == *original && worker.same_page(&source),
                "Delegate within the same page"
            );
            worker
        } else {
            let mut db = reader(path)?;
            let tx = db.transaction()?;
            check_schema(&tx)?;
            unique_bound(&tx, worker)?
        };
        pin.verify()?;
        Ok(link)
    };
    let link = target()?;
    let verify = || {
        ensure!(target()? == link, "Conversation changed");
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
    if let (Some((caller, source)), Outcome::Success(receipt)) = (coordinator, &mut outcome) {
        let saved = State::Delegate {
            coordinator: caller.id.clone(),
            worker: worker.into(),
            client: client.into(),
            expected: Box::new([link, source]),
        }
        .write(&pin.store);
        receipt["coordinator"] = json!(caller.id);
        receipt["delegationSaved"] = json!(saved.is_ok());
        if saved.is_err() {
            receipt["warning"] =
                json!("Queued but could not confirm the delegation link. Do not resend.");
        }
    }
    Ok(outcome)
}

#[derive(serde::Serialize, serde::Deserialize, PartialEq)]
pub struct Bound {
    page: i64,
    cwd: String,
    root: String,
    thread: String,
    imported: bool,
}

impl Bound {
    fn kind(&self) -> ThreadKind {
        ThreadKind::for_link(self.imported)
    }

    pub fn pair(profile: &Path, worker: &str, coordinator: &str) -> Result<[Self; 2]> {
        let mut db = reader(profile)?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        let pair = Self::saved_pair(&tx, worker, coordinator)?;
        for link in &pair {
            link.check_directory(&tx)?;
        }
        Ok(pair)
    }

    fn check_directory(&self, tx: &Connection) -> Result<()> {
        super::check_directory(tx, self.page, &self.cwd, self.imported)
    }

    pub(super) fn same_page(&self, other: &Self) -> bool {
        self.page == other.page
    }

    // Receipt storage compares the authorized snapshot without accessing
    // provider workspaces under the SQLite writer lock.
    pub(super) fn saved_pair(
        tx: &Connection,
        worker: &str,
        coordinator: &str,
    ) -> Result<[Self; 2]> {
        let pair = [unique_saved(tx, worker)?, unique_saved(tx, coordinator)?];
        ensure!(
            !pair[0].thread.eq_ignore_ascii_case(&pair[1].thread),
            "Expected two distinct Codex threads"
        );
        Ok(pair)
    }

    pub fn pinned(
        profile: &Path,
        worker: &str,
        coordinator: &str,
        expected: &[Self; 2],
        target_worker: bool,
        op: Operation<'_>,
    ) -> Result<Outcome> {
        let pair = Self::pair(profile, worker, coordinator)?;
        ensure!(&pair == expected, "Conversation changed");
        let (id, link) = if target_worker {
            (worker, &pair[0])
        } else {
            (coordinator, &pair[1])
        };
        codex::execute(&link.root, &link.cwd, id, &link.thread, link.kind(), op)
    }
}

fn unique_bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = unique_saved(tx, id)?;
    link.check_directory(tx)?;
    Ok(link)
}

fn unique_saved(tx: &Connection, id: &str) -> Result<Bound> {
    let link = saved_bound(tx, id)?;
    ensure!(
        unique_binding(tx, &link.root, &link.thread)? == id,
        "Ambiguous binding"
    );
    Ok(link)
}

fn bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = saved_bound(tx, id)?;
    link.check_directory(tx)?;
    Ok(link)
}

fn saved_bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = load(tx, None, id).context("No active conversation")?;
    let (Profile::Codex { root }, Some(thread)) = (link.profile, link.session) else {
        bail!("Expected a bound Codex conversation");
    };
    validate_ids(id, &thread)?;
    Ok(Bound {
        page: link.page,
        cwd: link.cwd,
        root,
        thread,
        imported: link.imported,
    })
}

fn database_path(profile: &Path) -> Result<std::path::PathBuf> {
    ensure!(!profile.as_os_str().is_empty(), "Expected profile");
    Ok(profile.join("pages.sqlite"))
}

fn reader(profile: &Path) -> Result<Connection> {
    read_only(&database_path(profile)?).context("Cannot open profile")
}

fn create(profile: &Path, page: i64, key: &str, name: Option<&str>) -> Result<Outcome> {
    let pin = Pinned::open(profile)?;
    let store = &pin.store;
    let preview = Preview {
        key: key.into(),
        page,
        cwd: store
            .path
            .join(managed_folder(page))
            .to_str()
            .context("Invalid path")?
            .into(),
        profile: Profile::Codex {
            root: codex::home()?,
        },
    };
    let b = Budget::new()?;
    let result = start(
        store,
        &b,
        page,
        &preview,
        super::Origin::Cli {
            name: name.map(String::from),
        },
    )?;
    match result {
        Launch::Bound(thread) => Ok(Outcome::Success(
            json!({"id":key,"page":page,"threadId":thread}),
        )),
        Launch::BindingUnconfirmed(thread) => Ok(Outcome::Uncertain(json!({
            "id":key, "page":page, "threadId":thread,
            "creation":"started", "binding":"unconfirmed",
            "message":"Codex started the thread. Rig could not confirm saving its ID. Check with the same request ID."
        }))),
        Launch::Uncertain(message) => Ok(Outcome::Uncertain(
            json!({"id":key,"page":page,"creation":"uncertain","message":message}),
        )),
        Launch::Refused(message) => bail!(message),
    }
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConversationList {
    pub conversations: Vec<ListItem>,
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListItem {
    pub id: String,
    pub number: i64,
    pub page: i64,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
}

impl super::RollbackReader {
    pub fn conversation_list(&self, mut budget: usize) -> Result<ConversationList> {
        let mut db = self.connection().context("Cannot open profile")?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        let source = super::named_rows(&tx)?;
        let mut query = tx.prepare(&format!(
            "SELECT rig,number,page,title,session,name FROM {source} JOIN pages ON pages.id=page
         WHERE provider='codex' AND session IS NOT NULL AND deleted IS NULL ORDER BY number"
        ))?;
        let mut rows = query.query([])?;
        let mut conversations = Vec::new();
        while let Some(row) = rows.next()? {
            let id = row.get_ref(0)?.as_str()?;
            validate_ids(id, row.get_ref(4)?.as_str()?)?;
            let title = row.get_ref(3)?.as_str()?;
            let name = row.get_ref(5)?.as_str_or_null()?;
            budget = budget
                .checked_sub(id.len() + title.len() + name.map_or(0, str::len))
                .context("Conversation list too large")?;
            conversations.push(ListItem {
                id: id.to_owned(),
                number: row.get(1)?,
                page: row.get(2)?,
                title: title.to_owned(),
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
    let path = database_path(dir.path())?;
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
    drop(Pinned::open(dir.path())?);
    assert_eq!(writer()?.code(), Some(2));
    db.execute_batch("ROLLBACK")?;
    assert!(writer()?.success());
    Ok(())
}
