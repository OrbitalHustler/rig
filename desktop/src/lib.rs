mod apps;
mod conversations;
mod living;
mod pages;
mod profile;
mod storage;
pub mod transport;
mod versions;

pub use apps::{USAGE as APP_USAGE, app_cli};
pub use conversations::codex::act::talk;
pub use pages::PageCommand;
pub use profile::validate_profile;
pub use storage::{PageOperation, page_command, publish_page};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::Cell,
    env,
    io::{self, BufRead, Write},
    panic,
    path::PathBuf,
};

thread_local! {
    static BUILDING_RUNTIME: Cell<bool> = const { Cell::new(false) };
}

// Tokio's Unix signal driver can panic on socket exhaustion instead of returning
// an I/O error. Only CLI binaries suppress that diagnostic, only during build.
pub fn install_cli_diagnostics() {
    let previous = panic::take_hook();
    panic::set_hook(Box::new(move |info| {
        if !BUILDING_RUNTIME.get() {
            previous(info);
        }
    }));
}

pub fn runtime() -> Result<tokio::runtime::Runtime> {
    BUILDING_RUNTIME.set(true);
    let result = panic::catch_unwind(|| {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
    });
    BUILDING_RUNTIME.set(false);
    result
        .map_err(|_| anyhow::anyhow!("Cannot initialize the async runtime"))?
        .context("Cannot initialize the async runtime")
}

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
        page: Option<i64>,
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
        Operation::Storage(
            operation @ (PageOperation::JournalLinks { .. }
            | PageOperation::SetJournalLink(_)
            | PageOperation::JournalAuto(_)
            | PageOperation::Journal { .. }
            | PageOperation::JournalCommit(_)),
        ) => storage::request(profile, operation),
        Operation::Storage(_) => Err((
            transport::Failure::NotDispatched,
            anyhow::anyhow!("Internal storage operation"),
        )),
    }
}

pub use conversations::{
    CoreStore, RollbackReader,
    cli::{Bound, ConversationList, USAGE as CONVERSATION_USAGE, WHOAMI_USAGE, conversation_cli},
    codex::Outcome,
    reads::Query as ReadQuery,
    uuid, valid_uuid,
};

// Installed binaries live under <release>/target/debug. A checkout has
// the same layout but no release launcher.
pub fn installed_release(exe: &std::path::Path) -> Result<Option<&std::path::Path>> {
    if let Some(tree) = exe.ancestors().nth(3)
        && tree.join("launcher").try_exists()?
    {
        return Ok(Some(tree));
    }
    Ok(None)
}

pub fn sidebar(path: Option<&str>) -> Result<Value> {
    let db = match path {
        Some(path) => PathBuf::from(path),
        None => sidebar_database()?,
    };
    Ok(json!({"rows": conversations::sidebar(&db)?}))
}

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
        (Some("window"), [path]) => transport::greet_window(path.as_ref()),
        (Some("backup"), []) => versions::backup(),
        (Some("schema"), []) => {
            println!("{}", versions::LATEST);
            Ok(())
        }
        (Some("schema"), [flag, current, copy]) if flag == "--prepare-restore" => {
            println!(
                "{}",
                versions::prepare_restore(current.as_ref(), copy.as_ref())?
            );
            Ok(())
        }
        (Some("--drain-codex"), [id]) => {
            conversations::codex::drain(id.to_str().context("Invalid service ID")?)
        }
        (Some("--attach"), [_, _, _]) | (Some("--restore-codex"), [_, _, _, _]) => {
            conversations::attach().map_err(|error| {
                anyhow::anyhow!(conversations::codex::message(
                    &error,
                    "Rig could not verify this attachment. Check the conversation in Rig."
                ))
            })
        }
        _ => anyhow::bail!("Invalid rig-core command"),
    }
}

fn bridge(path: &std::path::Path) -> Result<()> {
    let profile = conversations::reads::helper(path)?;
    for line in io::stdin().lock().lines() {
        let Request { id, operation } = serde_json::from_str(&line?)?;
        let result = handle(&profile, operation);
        let reply = match result {
            Ok(value) => json!({"id":id,"value":value}),
            Err((outcome, error)) => {
                eprintln!("page request {id} failed: {error}");
                json!({"id":id,"error":true,"outcome":outcome})
            }
        };
        let mut out = io::stdout().lock();
        writeln!(out, "{reply}")?;
        out.flush()?;
    }
    Ok(())
}

pub use conversations::assets::Asset;

pub fn bubblewrap() -> PathBuf {
    let system = PathBuf::from("/usr/bin/bwrap");
    if !system.exists()
        && let Some(home) = env::var_os("HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
    {
        return home.join(".local/lib/rig/bwrap");
    }
    system
}
