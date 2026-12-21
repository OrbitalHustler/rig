mod storage;
pub mod transport;
pub use storage::{PageOperation, Pinned};
mod conversations;
mod pages;
mod profile;
pub use profile::validate_profile;

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env,
    io::{self, BufRead, Write},
    path::PathBuf,
};

#[derive(Deserialize)]
struct Request {
    id: u64,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
enum Operation {
    Conversation {
        page: i64,
        request: conversations::Action,
    },
    #[serde(untagged)]
    Storage(PageOperation),
}

fn handle(profile: &transport::Profile, operation: Operation) -> transport::Outcome<Value> {
    match operation {
        Operation::Conversation { page, request } => {
            Ok(conversations::handle(profile, page, request).unwrap_or_else(|_| {
                json!({"message":"Could not verify the operation. Refresh the list before continuing."})
            }))
        }
        Operation::Storage(PageOperation::State { .. }) => Err((
            transport::Failure::NotDispatched,
            anyhow::anyhow!("Internal storage operation"),
        )),
        Operation::Storage(operation) => storage::request(profile, operation),
    }
}

pub use conversations::{
    RollbackReader,
    cli::{Bound, ConversationList, conversation_cli},
    codex::{Operation as MessageOperation, Outcome},
    reads::{Bindings, Query as ReadQuery},
    uuid, valid_uuid,
};

fn sidebar_database() -> Result<PathBuf> {
    let exe = env::current_exe()?;
    let release = exe.ancestors().nth(3).context("Missing release")?;
    let result = std::process::Command::new(release.join("node_modules/electron/dist/electron"))
        .env_clear()
        .env("ELECTRON_RUN_AS_NODE", "1")
        .envs(env::vars_os().filter(|(key, _)| {
            ["HOME", "XDG_DATA_HOME", "RIG_PROFILE_DIR", "RIG_PROFILE"]
                .iter()
                .any(|name| key == name)
        }))
        .arg(release.join("desktop/profile.cjs"))
        .output()?;
    anyhow::ensure!(result.status.success(), "Cannot select profile");
    let profile: PathBuf = serde_json::from_slice(&result.stdout)?;
    anyhow::ensure!(profile.is_absolute(), "Invalid profile");
    Ok(profile.join("pages.sqlite"))
}

pub fn desktop() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    let args: Vec<_> = args.collect();
    match (mode.as_deref().and_then(|s| s.to_str()), args.as_slice()) {
        (Some("bridge"), [path]) => bridge(path.as_ref()),
        (Some("--attach"), [_, _, _]) | (Some("--restore-codex"), [_, _, _, _]) => {
            conversations::attach().map_err(|_| {
                anyhow::anyhow!(
                    "Rig could not verify this attachment. Check the conversation in Rig."
                )
            })
        }
        (Some("--activity"), [db, page]) => {
            let page = page.to_str().context("Invalid page")?.parse()?;
            println!("{}", conversations::activity(db.as_ref(), page)?);
            Ok(())
        }
        (Some("--sidebar"), [] | [_]) => {
            let db = match args.first() {
                Some(path) => PathBuf::from(path),
                None => sidebar_database()?,
            };
            println!("{}", conversations::sidebar(&db)?);
            Ok(())
        }
        _ => anyhow::bail!("Invalid rig-core command"),
    }
}

fn bridge(path: &std::path::Path) -> Result<()> {
    let pinned = storage::open(path)?;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Request { id, operation } = serde_json::from_str(&line?)?;
        let reply = match handle(&pinned.store, operation) {
            Ok(value) => json!({"id":id,"value":value}),
            Err((outcome, error)) => {
                eprintln!("page request {id} failed: {error}");
                json!({"id":id,"error":true,"outcome":outcome})
            }
        };
        writeln!(out, "{reply}")?;
        out.flush()?;
    }
    Ok(())
}
