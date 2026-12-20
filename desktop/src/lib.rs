mod conversations;
mod pages;

use anyhow::{Context, Result};
use pages::{Change, Layout, Page, Pages};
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
    List,
    Summaries,
    Conversation {
        page: i64,
        request: conversations::Action,
    },
    Remember {
        layout: Layout,
    },
    Change {
        change: Change,
    },
    Create {
        token: String,
        parent: Option<i64>,
    },
    Save {
        page: Page,
    },
}

fn handle(pages: &mut Pages, operation: Operation) -> Result<Value> {
    Ok(match operation {
        Operation::Change { change } => json!(pages.change(change)?),
        Operation::Summaries => json!({
            "pages":pages.list()?.pages,
            "rows":conversations::list(&pages.0)?,
        }),
        Operation::List => json!({
            "tree":pages.list()?,
            "layout":pages.layout()?,
            "rows":conversations::list(&pages.0)?,
        }),
        Operation::Conversation { page, request } => {
            conversations::handle(pages,page,request).unwrap_or_else(|_| {
                json!({"message":"Could not verify the operation. Refresh the list before continuing."})
            })
        }
        Operation::Remember { layout } => json!(pages.remember(layout)?),
        Operation::Create { token, parent } => json!(pages.create(&token, parent)?),
        Operation::Save { page } => json!(pages.save(&page)?),
    })
}

pub use conversations::{
    cli::{Bound, conversation_cli},
    codex::{Operation as MessageOperation, Outcome},
    uuid, valid_uuid,
};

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
        let db = PathBuf::from(env::args_os().nth(2).context("Missing profile")?);
        println!("{}", conversations::sidebar(&db)?);
        return Ok(());
    }
    let mut pages = Pages::open(&path)?;
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        let Request { id, operation } = serde_json::from_str(&line?)?;
        let reply = match handle(&mut pages, operation) {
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
