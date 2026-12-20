use super::{
    Budget, Launch, Preview, Profile,
    codex::{self, Operation, Outcome},
    codex_receipt, load, node_directory, read_only, reserved, start, valid_uuid,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    env,
    io::{self, Read, Write},
    path::Path,
};

const USAGE: &str = "rig conversation list|status|read|send [RIG_UUID] --profile DIR [--client-id UUID for send] or rig conversation create --profile DIR --page ID --request-id UUID [--name NAME]";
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
        valid_uuid(id) && valid_uuid(thread) && thread != id,
        "Invalid Codex link"
    );
    Ok(())
}

fn run() -> Result<Outcome> {
    let args = env::args_os()
        .skip(2)
        .map(|s| s.into_string().map_err(|_| anyhow::anyhow!(USAGE)))
        .collect::<Result<Vec<_>>>()?;
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    let (profile, target) = match args.as_slice() {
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
        ["list", "--profile", dir] => (dir, None),
        ["status", id, "--profile", dir] => (dir, Some((id, Operation::Status))),
        ["read", id, "--profile", dir] => (dir, Some((id, Operation::Read))),
        ["send", id, "--profile", dir, "--client-id", client] if valid_uuid(client) => {
            let mut text = String::new();
            io::stdin()
                .take(MAX_INPUT as u64 + 1)
                .read_to_string(&mut text)
                .context("Expected UTF-8 on stdin")?;
            ensure!(
                text.len() <= MAX_INPUT && !text.trim().is_empty(),
                "Expected nonblank text up to 64 KiB"
            );
            (dir, Some((id, Operation::Send { client, text })))
        }
        _ => bail!(USAGE),
    };
    ensure!(!profile.is_empty(), USAGE);
    let path = Path::new(profile).join("pages.sqlite");
    let mut db = read_only(&path).context("Cannot open profile")?;
    let tx = db.transaction()?;
    check_schema(&tx)?;
    let Some((id, op)) = target else {
        return Ok(Outcome::Success(list(&tx)?));
    };

    let link = load(&tx, None, id).context("No active conversation")?;
    let (Profile::Codex { root }, Some(thread)) = (link.profile, link.session) else {
        bail!("Expected a bound Codex conversation");
    };
    ensure!(
        node_directory(&tx, link.page, false)? == link.cwd,
        "Invalid Codex link"
    );
    validate_ids(id, &thread)?;
    drop(tx);
    drop(db);
    codex::execute(&root, &link.cwd, id, &thread, op)
}

fn check_schema(db: &Connection) -> Result<()> {
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    ensure!(version == 6, "Unsupported profile schema");
    Ok(())
}

fn create(profile: &Path, page: i64, key: &str, name: Option<&str>) -> Result<Outcome> {
    let mut db = Connection::open_with_flags(
        profile.join("pages.sqlite"),
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )
    .context("Cannot open profile")?;
    db.busy_timeout(std::time::Duration::from_secs(1))?;
    db.pragma_update(None, "foreign_keys", true)?;
    check_schema(&db)?;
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
    let result = if replay {
        codex_receipt(&db, &b, &preview)?
    } else {
        start(&mut db, &b, page, &preview, &[], name)?
    };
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

fn list(db: &rusqlite::Transaction<'_>) -> Result<Value> {
    let source = super::named_rows(db)?;
    let mut query = db.prepare(&format!(
        "SELECT rig,number,page,title,session,name FROM {source} JOIN pages ON pages.id=page
         WHERE provider='codex' AND session IS NOT NULL AND deleted IS NULL ORDER BY number"
    ))?;
    let mut rows = query.query([])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let thread: String = row.get(4)?;
        validate_ids(&id, &thread)?;
        let mut item = json!({
            "id":id,
            "number":row.get::<_,i64>(1)?,
            "page":row.get::<_,i64>(2)?,
            "title":row.get::<_,String>(3)?
        });
        if let Some(name) = row.get::<_, Option<String>>(5)? {
            item["name"] = name.into();
        }
        links.push(item);
    }
    Ok(json!({"conversations":links}))
}
