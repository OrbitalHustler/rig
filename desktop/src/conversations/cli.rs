use super::{
    Budget, Launch, Preview, Profile, check_schema,
    codex::{self, Operation, Outcome, ThreadKind},
    load, node_directory, read_only, reserved, start, valid_uuid,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::json;
use std::{
    env,
    io::{self, Read, Write},
    path::Path,
};

const USAGE: &str = "rig conversation list|status|read|usage|turns|send|delegate [RIG_UUID] --profile DIR [--client-id UUID for send or delegate] or rig conversation range RIG_UUID --profile DIR --from FIRST --through LAST [--fingerprint SAVED] or rig conversation create --profile DIR --page ID --request-id UUID [--name NAME]";
const MAX_INPUT: usize = 64 * 1024;

pub fn conversation_cli() -> i32 {
    let (code, output) = match run() {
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
    Ok(Outcome::Success(serde_json::to_value(caller(explicit)?)?))
}

fn caller(explicit: Option<&Path>) -> Result<Caller> {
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
    let b = Budget::new()?;
    let mut daemon = codex::Client::connect(&b, &root).map_err(whoami_daemon_error)?;
    let metadata = daemon.metadata(&b, &root, &link.cwd, &thread, link.kind())?;
    ensure!(
        metadata["status"]["type"] == "active",
        "Expected an active Codex thread"
    );
    Ok(Caller {
        id,
        page: link.page,
        profile: profile.canonicalize()?,
        executable: codex::executable(&env::current_exe()?)?,
    })
}

fn run() -> Result<Outcome> {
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
            let name =
                match tail {
                    [] => None,
                    ["--name", value] => {
                        let name = value.trim();
                        ensure!(
                            !name.is_empty()
                                && name.chars().count() <= 96
                                && !value.chars().any(|c| super::label_control(c)
                                    || matches!(c, '\u{2028}' | '\u{2029}')),
                            "Expected a single-line name of 1 to 96 characters"
                        );
                        Some(name)
                    }
                    _ => bail!(USAGE),
                };
            ensure!(
                !dir.is_empty() && valid_uuid(key) && !key.bytes().any(|b| b.is_ascii_uppercase()),
                USAGE
            );
            let page = page.parse::<i64>().context("Invalid page ID")?;
            ensure!(page > 0, "Invalid page ID");
            return create(Path::new(dir), page, key, name);
        }
        ["list", "--profile", dir] if !dir.is_empty() => {
            let list = conversation_list(Path::new(dir), usize::MAX)?;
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
            let mut text = String::new();
            io::stdin()
                .take(MAX_INPUT as u64 + 1)
                .read_to_string(&mut text)
                .context("Expected UTF-8 on stdin")?;
            ensure!(
                text.len() <= MAX_INPUT && !text.trim().is_empty(),
                "Expected nonblank text up to 64 KiB"
            );
            if *action == "delegate" {
                return delegate(Path::new(dir), id, client, text);
            }
            (dir, id, send(client, text))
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

fn send(client: &str, text: String) -> Operation<'_> {
    Operation::Send {
        client,
        text,
        before_add: &|| Ok(()),
    }
}

fn delegate(profile: &Path, worker: &str, client: &str, text: String) -> Result<Outcome> {
    let coordinator = caller(Some(profile))?;
    let profile = &coordinator.profile;
    let [link, source] = Bound::pair(profile, worker, &coordinator.id)?;
    ensure!(
        link.page == source.page && source.page == coordinator.page,
        "Delegate within the same page"
    );
    let mut outcome = codex::execute(
        &link.root,
        &link.cwd,
        worker,
        &link.thread,
        link.kind(),
        send(client, text),
    )?;
    // A local write failure after acceptance must never turn into a send refusal.
    if let Outcome::Success(receipt) = &mut outcome {
        let saved = save_delegation(profile, &coordinator.id, worker, client);
        receipt["coordinator"] = json!(coordinator.id);
        receipt["delegationSaved"] = json!(saved.is_ok());
        if saved.is_err() {
            receipt["warning"] = json!("Queued but could not save delegation. Do not resend.");
        }
    }
    Ok(outcome)
}

fn save_delegation(profile: &Path, coordinator: &str, worker: &str, client: &str) -> Result<()> {
    let mut db = writer(profile)?;
    let tx = db.transaction()?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS delegations (
        coordinator TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
        worker TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
        client TEXT NOT NULL,
        PRIMARY KEY(coordinator, worker)
    ) STRICT;",
    )?;
    tx.execute(
        "INSERT INTO delegations(coordinator,worker,client) VALUES(?,?,?)
        ON CONFLICT(coordinator,worker) DO UPDATE SET client=excluded.client",
        [coordinator, worker, client],
    )?;
    tx.commit()?;
    Ok(())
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
        let pair = [unique_bound(&tx, worker)?, unique_bound(&tx, coordinator)?];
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
    let link = bound(tx, id)?;
    ensure!(
        unique_binding(tx, &link.root, &link.thread)? == id,
        "Ambiguous binding"
    );
    Ok(link)
}

fn bound(tx: &Connection, id: &str) -> Result<Bound> {
    let link = load(tx, None, id).context("No active conversation")?;
    let (Profile::Codex { root }, Some(thread)) = (link.profile, link.session) else {
        bail!("Expected a bound Codex conversation");
    };
    super::check_directory(tx, link.page, &link.cwd, link.imported)?;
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

fn writer(profile: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        crate::profile::database(&database_path(profile)?)?,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .context("Cannot open profile")?;
    db.busy_timeout(std::time::Duration::from_secs(1))?;
    db.pragma_update(None, "foreign_keys", true)?;
    check_schema(&db)?;
    Ok(db)
}

fn create(profile: &Path, page: i64, key: &str, name: Option<&str>) -> Result<Outcome> {
    let mut db = writer(profile)?;
    let replay = reserved(&db, key)?;
    let preview = Preview {
        key: key.into(),
        page,
        cwd: node_directory(&db, page, !replay)?,
        profile: Profile::Codex {
            root: codex::home()?,
        },
    };
    let b = Budget::new()?;
    let result = start(&mut db, &b, page, &preview, super::Origin::Cli { name })?;
    match result {
        Launch::Bound(thread) => Ok(Outcome::Success(
            json!({"id":key,"page":page,"threadId":thread}),
        )),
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

// Bound the accumulated projection before transport encoding. The direct CLI
// has no frame limit. Neither caller holds a transaction during output.
pub fn conversation_list(profile: &Path, mut budget: usize) -> Result<ConversationList> {
    let mut db = crate::profile::database(&database_path(profile)?)
        .and_then(|path| super::rollback_reader(&path))
        .context("Cannot open profile")?;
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
