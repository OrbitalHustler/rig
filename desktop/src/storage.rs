use crate::{
    RollbackReader,
    conversations::{self, journal},
    pages::{Change, Layout, Page, Pages},
    transport::{self, Failure, Header, Outcome, Profile},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::OpenOptionsExt, path::Path};

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum PageOperation {
    State {
        request: conversations::state::Request,
    },
    JournalLinks {
        page: i64,
    },
    SetJournalLink(journal::links::Change),
    JournalAuto(journal::auto::Request),
    Journal {
        rig: String,
    },
    JournalCommit(journal::Commit),
    List,
    Summaries,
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

impl PageOperation {
    pub fn kind(&self) -> &'static str {
        use journal::auto::Request::*;
        match self {
            Self::State { request } => request.kind(),
            Self::JournalLinks { .. } => "journalLinks",
            Self::SetJournalLink(_) => "setJournalLink",
            Self::JournalAuto(Next { .. }) => "next",
            Self::JournalAuto(Status { .. }) => "status",
            Self::JournalAuto(Set { .. }) => "set",
            Self::JournalAuto(Claim { .. }) => "claim",
            Self::Journal { .. } => "journal",
            Self::JournalCommit(_) => "journalCommit",
            Self::List => "list",
            Self::Summaries => "summaries",
            Self::Remember { .. } => "remember",
            Self::Change {
                change: Change::Move { .. },
            } => "move",
            Self::Change {
                change: Change::Delete { .. },
            } => "delete",
            Self::Change {
                change: Change::Restore { .. },
            } => "restore",
            Self::Create { .. } => "create",
            Self::Save { .. } => "save",
        }
    }

    fn validate_input(&self) -> Result<()> {
        match self {
            Self::Save { page } => ensure!(!page.invalid_title(), "invalid title"),
            Self::Create { token, .. } => ensure!(!token.is_empty(), "missing creation token"),
            Self::Change {
                change: Change::Move { roots, .. } | Change::Delete { roots, .. },
            } => ensure!(!roots.is_empty(), "missing roots"),
            _ => (),
        }
        Ok(())
    }

    pub fn execute(
        self,
        reader: &RollbackReader,
        role: transport::StoragePeer,
        failed: journal::auto::FailureCheck,
    ) -> Result<Value> {
        use transport::StoragePeer;
        ensure!(
            match &self {
                Self::State { request } => request.allowed(role),
                _ => matches!(role, StoragePeer::Bridge),
            },
            "Unauthorized storage operation"
        );
        self.apply(reader, failed)
    }

    fn apply(self, reader: &RollbackReader, failed: journal::auto::FailureCheck) -> Result<Value> {
        let pages = &mut reader.writer()?;
        Ok(match self {
            Self::State { request } => request.apply(&mut pages.0)?,
            Self::JournalLinks { page } => journal::links::list(&mut pages.0, page)?,
            Self::SetJournalLink(change) => journal::links::set(&mut pages.0, change)?,
            Self::JournalAuto(request) => journal::auto::handle(&mut pages.0, request, failed)?,
            Self::Journal { rig } => journal::list(&mut pages.0, &rig)?,
            Self::JournalCommit(commit) => journal::append(&mut pages.0, commit)?,
            Self::Change { change } => json!(pages.change(change)?),
            Self::Summaries => json!({
                "pages":pages.list()?.pages,
                "rows":conversations::list(&pages.0)?,
            }),
            Self::List => json!({
                "tree":pages.list()?,
                "layout":pages.layout()?,
                "rows":conversations::list(&pages.0)?,
            }),
            Self::Remember { layout } => json!(pages.remember(layout)?),
            Self::Create { token, parent } => json!(pages.create(&token, parent)?),
            Self::Save { page } => json!(pages.save(&page)?),
        })
    }
}

pub(super) fn open(path: &Path) -> Result<Profile> {
    let path = std::path::absolute(path)?;
    let dir = path.parent().context("Missing profile")?;
    ensure!(
        path == dir.join("pages.sqlite"),
        "Expected profile database"
    );
    let directory = crate::profile::validate_root(dir)?;
    let lock = fs::File::open(dir)?;
    // Only bootstrap may create the database, under the shared lock.
    let bootstrap = match lock.try_lock_shared() {
        Ok(()) => true,
        Err(fs::TryLockError::WouldBlock) => false,
        Err(e) => return Err(e.into()),
    };
    if bootstrap {
        use rustix::fs::{Mode, OFlags, openat};
        openat(
            &lock,
            "pages.sqlite",
            OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC | OFlags::CREATE,
            Mode::RUSR | Mode::WUSR,
        )?;
    }
    let profile = Profile::from_root(dir.to_owned(), directory)?;
    if bootstrap {
        Pages::open(&path)?;
    }
    Ok(profile)
}

#[tokio::main(flavor = "current_thread")]
pub(super) async fn request(profile: &Profile, operation: PageOperation) -> Outcome<Value> {
    operation
        .validate_input()
        .map_err(|e| (Failure::Rejected, e))?;
    let file = fs::File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(profile.path.join("pages.sqlite"))
        .map_err(|e| (Failure::NotDispatched, e.into()))?;
    let kind = operation.kind();
    let value = transport::exchange(
        Header::Pages(profile.clone()),
        kind,
        &file,
        operation,
        |operation| operation.apply(&RollbackReader::open(&profile.path)?, None),
    )
    .await?;
    if kind == "save" && !value.is_null() {
        return Err((Failure::Unknown, anyhow::anyhow!("Invalid save receipt")));
    }
    Ok(value)
}

#[test]
fn reject_invalid_page_inputs_before_dispatch() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = open(&dir.path().join("pages.sqlite"))?;
    for operation in [
        json!({"op":"save","page":{"id":1,"title":"a\rb","body":"draft"}}),
        json!({"op":"save","page":{"id":1,"title":"a\nb","body":"draft"}}),
        json!({"op":"create","token":""}),
        json!({"op":"change","change":{"kind":"move","roots":[]}}),
        json!({"op":"change","change":{"kind":"delete","roots":[],"expected":[]}}),
    ] {
        assert!(matches!(
            request(&profile, serde_json::from_value(operation)?),
            Err((Failure::Rejected, _))
        ));
    }
    Ok(())
}

#[test]
fn storage_excludes_native_and_generation_commands() {
    for request in [
        json!({"op":"conversation","page":1,"request":{"action":"browse"}}),
        json!({"op":"journalNow","rig":"x"}),
        json!({"op":"journalAuto","action":"generate","rig":"x"}),
    ] {
        assert!(serde_json::from_value::<PageOperation>(request).is_err());
    }
}
