use super::{
    Profile,
    codex::{self, Operation, Outcome},
    load, node_directory, read_only, valid_uuid,
};
use anyhow::{Context, Result, bail, ensure};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, Read, Write},
    path::Path,
};

const USAGE: &str =
    "rig conversation list|status|read|send [RIG_UUID] --profile DIR [--client-id UUID for send]";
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
    let version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    ensure!(version == 6, "Unsupported profile schema");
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

fn list(db: &Connection) -> Result<Value> {
    let mut query = db.prepare(
        "SELECT rig,number,page,title,session FROM conversations JOIN pages ON pages.id=page
         WHERE provider='codex' AND session IS NOT NULL AND deleted IS NULL ORDER BY number",
    )?;
    let mut rows = query.query([])?;
    let mut links = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let thread: String = row.get(4)?;
        validate_ids(&id, &thread)?;
        links.push(json!({
            "id":id,
            "number":row.get::<_,i64>(1)?,
            "page":row.get::<_,i64>(2)?,
            "title":row.get::<_,String>(3)?
        }));
    }
    Ok(json!({"conversations":links}))
}
