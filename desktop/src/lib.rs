mod conversations;
#[cfg(test)]
mod page_tests;
mod pages;
mod profile;
mod storage;
pub mod transport;
mod versions;

pub use pages::PageCommand;
pub use profile::validate_profile;
pub use storage::{PageOperation, page_command};

use anyhow::{Context, Result};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::Cell,
    env,
    io::{self, BufRead, Write},
    panic,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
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
        Operation::Storage(PageOperation::State { .. } | PageOperation::Command { .. }) => Err((
            transport::Failure::NotDispatched,
            anyhow::anyhow!("Internal storage operation"),
        )),
        Operation::Storage(operation) => storage::request(profile, operation),
    }
}

pub use conversations::{
    RollbackReader,
    cli::{Bound, ConversationList, USAGE as CONVERSATION_USAGE, WHOAMI_USAGE, conversation_cli},
    codex::{Operation as MessageOperation, Outcome},
    reads::{Bindings, Query as ReadQuery},
    uuid, valid_uuid,
};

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

use storage::Mode;
pub fn desktop() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let mode = args.next();
    let args: Vec<_> = args.collect();
    match (mode.as_deref().and_then(|s| s.to_str()), args.as_slice()) {
        (Some("bridge"), [path]) => bridge(path.as_ref(), Mode::Standalone),
        (Some("bridge"), [path, flag]) if flag == "--subscribe" => {
            bridge(path.as_ref(), Mode::Subscribe)
        }
        (Some("bridge"), [path, flag]) if flag == "--client" => bridge(path.as_ref(), Mode::Client),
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
        (Some("--activity"), [db, page]) => {
            let page = page.to_str().context("Invalid page")?.parse()?;
            println!("{}", conversations::activity(db.as_ref(), page)?);
            Ok(())
        }
        _ => anyhow::bail!("Invalid rig-core command"),
    }
}

fn bridge(path: &std::path::Path, mode: Mode) -> Result<()> {
    let subscribe = mode == Mode::Subscribe;
    let profile = storage::connect(path, mode)?;
    let gate = Arc::new(Mutex::new(()));
    if subscribe {
        let profile = profile.clone();
        let gate = gate.clone();
        std::thread::spawn(move || observe(profile, gate));
    }
    for line in io::stdin().lock().lines() {
        let Request { id, operation } = serde_json::from_str(&line?)?;
        if subscribe
            && matches!(
                operation,
                Operation::Storage(PageOperation::Create {
                    tree_version: None,
                    ..
                })
            )
        {
            anyhow::bail!("Missing treeVersion");
        }
        let result = dispatch(&gate, &profile, operation);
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

// Closing any descriptor for this database releases process-wide record
// locks. Both dispatch and subscription proof use this gate through drop.
fn dispatch(
    gate: &Mutex<()>,
    profile: &transport::Profile,
    operation: Operation,
) -> transport::Outcome<Value> {
    let _guard = gate.lock().unwrap();
    handle(profile, operation)
}

#[tokio::main(flavor = "current_thread")]
async fn observe(profile: transport::Profile, gate: Arc<Mutex<()>>) {
    use tokio::io::AsyncReadExt;
    use transport::Subscription;
    let mut last = None;
    let mut publish = |sequence: i64| -> io::Result<()> {
        if last != Some(sequence) {
            let mut out = io::stdout().lock();
            writeln!(out, "{}", json!({"event":"change","sequence":sequence}))?;
            out.flush()?;
            last = Some(sequence);
        }
        Ok(())
    };
    loop {
        match transport::subscribe(&profile, &gate).await {
            Ok(Subscription::Online(mut stream)) => {
                if let Ok(Ok(first)) =
                    tokio::time::timeout(Duration::from_secs(2), stream.read_i64()).await
                {
                    if publish(first).is_err() {
                        return;
                    }
                    while let Ok(n) = stream.read_i64().await {
                        if publish(n).is_err() {
                            return;
                        }
                    }
                }
            }
            Ok(Subscription::Offline(n)) => {
                if publish(n).is_err() {
                    return;
                }
            }
            Err(_) => (),
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
}
