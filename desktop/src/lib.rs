mod storage;
pub mod transport;
pub use storage::PageOperation;
mod conversations;
mod pages;
mod profile;
pub use profile::validate_profile;

use anyhow::{Context, Result};
use pages::Pages;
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
    #[serde(rename = "journalLinks")]
    JournalLinks {
        page: i64,
    },
    #[serde(rename = "setJournalLink")]
    SetJournalLink(conversations::journal::links::Change),
    #[serde(rename = "journalAuto")]
    JournalAuto(conversations::journal::auto::Request),
    Journal {
        rig: String,
    },
    #[serde(rename = "journalCommit")]
    JournalCommit(conversations::journal::Commit),
    Conversation {
        page: i64,
        request: conversations::Action,
    },
    #[serde(untagged)]
    Pages(PageOperation),
}

fn handle(profile: &transport::Profile, pages: &mut Pages, operation: Operation) -> Result<Value> {
    Ok(match operation {
        Operation::JournalLinks { page } => conversations::journal::links::list(&mut pages.0,page)?,
        Operation::SetJournalLink(change) => conversations::journal::links::set(&mut pages.0,change)?,
        Operation::JournalAuto(request) => conversations::journal::auto::handle(&mut pages.0,request)?,
        Operation::Journal { rig } => conversations::journal::list(&mut pages.0, &rig)?,
        Operation::JournalCommit(commit) => conversations::journal::append(&mut pages.0, commit)?,
        Operation::Conversation { page, request } => {
            conversations::handle(pages,page,request).unwrap_or_else(|_| {
                json!({"message":"Could not verify the operation. Refresh the list before continuing."})
            })
        }
        Operation::Pages(operation) => return storage::request(profile,pages,operation),
    })
}

pub use conversations::{
    RollbackReader,
    cli::{Bound, ConversationList, conversation_cli},
    codex::{Operation as MessageOperation, Outcome},
    uuid, valid_uuid,
};

fn sidebar_database() -> Result<PathBuf> {
    if let Some(path) = env::args_os().nth(2) {
        return Ok(path.into());
    }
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
    let path = PathBuf::from(env::args_os().nth(1).context("missing database path")?);
    if path == std::path::Path::new("--attach") || path == std::path::Path::new("--restore-codex") {
        return conversations::attach().map_err(|_| {
            anyhow::anyhow!("Rig could not verify this attachment. Check the conversation in Rig.")
        });
    }
    if path == std::path::Path::new("--activity") {
        let db = PathBuf::from(env::args_os().nth(2).context("Missing profile")?);
        let page = env::args().nth(3).context("Missing page")?.parse()?;
        println!("{}", conversations::activity(&db, page)?);
        return Ok(());
    }
    if path == std::path::Path::new("--sidebar") {
        println!("{}", conversations::sidebar(&sidebar_database()?)?);
        return Ok(());
    }
    let (profile, mut pages) = storage::open(&path)?;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Request { id, operation } = serde_json::from_str(&line?)?;
        let reply = match handle(&profile, &mut pages, operation) {
            Ok(value) => json!({"id":id,"value":value}),
            Err(error) => {
                eprintln!("page request {id} failed: {error}");
                json!({"id":id,"error":true})
            }
        };
        writeln!(out, "{reply}")?;
        out.flush()?;
    }
    Ok(())
}
