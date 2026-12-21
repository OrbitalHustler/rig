use crate::{
    RollbackReader,
    conversations::{self, journal},
    pages::{Change, Layout, Page, Pages},
    transport::{self, Failure, Header, Outcome, Profile, Rejection},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::OpenOptionsExt, path::Path};
mod receipt;
use receipt::Kind;
pub(crate) use receipt::shape;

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
    fn expected(&self) -> Kind {
        use journal::auto::Request::*;
        match self {
            Self::State { request } => Kind::State(request.expected()),
            Self::JournalLinks { .. } => Kind::JournalLinks,
            Self::SetJournalLink(_) => Kind::SetJournalLink,
            Self::JournalAuto(Next { .. }) => Kind::Next,
            Self::JournalAuto(Status { .. }) => Kind::Status,
            Self::JournalAuto(Set { .. }) => Kind::Set,
            Self::JournalAuto(Claim { .. }) => Kind::Claim,
            Self::Journal { .. } => Kind::Journal,
            Self::JournalCommit(_) => Kind::JournalCommit,
            Self::List => Kind::List,
            Self::Summaries => Kind::Summaries,
            Self::Remember { .. } => Kind::Remember,
            Self::Change {
                change: Change::Move { .. },
            } => Kind::Move,
            Self::Change {
                change: Change::Delete { .. },
            } => Kind::Delete,
            Self::Change {
                change: Change::Restore { .. },
            } => Kind::Restore,
            Self::Create { parent, .. } => Kind::Create(*parent),
            Self::Save { .. } => Kind::Save,
        }
    }

    pub fn kind(&self) -> &'static str {
        self.expected().name()
    }

    pub fn execute(
        self,
        reader: &RollbackReader,
        role: transport::StoragePeer,
    ) -> Result<Result<Value, Rejection>> {
        use transport::StoragePeer;
        ensure!(
            match &self {
                Self::State { request } => request.allowed(role),
                _ => matches!(role, StoragePeer::Bridge),
            },
            "Unauthorized storage operation"
        );
        self.apply(reader)
    }

    fn apply(self, reader: &RollbackReader) -> Result<Result<Value, Rejection>> {
        let pages = &mut reader.writer()?;
        Ok(Ok(match self {
            Self::State { request } => request.apply(&mut pages.0)?,
            Self::Save { ref page } if page.invalid_title() => {
                return Ok(Err(Rejection::InvalidTitle));
            }
            Self::JournalLinks { page } => journal::links::list(&mut pages.0, page)?,
            Self::SetJournalLink(change) => journal::links::set(&mut pages.0, change)?,
            Self::JournalAuto(request) => journal::auto::handle(&mut pages.0, request)?,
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
        }))
    }
}

// Keep both inodes live through native waits. O_PATH grants no data access
// and closing it cannot release another SQLite connection's record locks.
pub(crate) struct Pinned {
    pub(crate) store: Profile,
    _directory: fs::File,
    _database: fs::File,
}

impl Pinned {
    pub(crate) fn open(dir: &Path) -> Result<Self> {
        let store = Profile::open(dir)?;
        let hold = |path: &Path| {
            fs::File::options()
                .read(true)
                .custom_flags(libc::O_PATH | libc::O_NOFOLLOW)
                .open(path)
        };
        let directory = hold(&store.path)?;
        let database = hold(&store.path.join("pages.sqlite"))?;
        store.verify_directory(&directory)?;
        store.verify_database(&database)?;
        store.verify(&store.path)?;
        Ok(Self {
            store,
            _directory: directory,
            _database: database,
        })
    }

    pub(crate) fn verify(&self) -> Result<()> {
        self.store.verify(&self.store.path)
    }
}

pub(super) fn open(path: &Path) -> Result<Pinned> {
    let path = crate::profile::database(path)?;
    let dir = path.parent().context("Missing profile")?;
    ensure!(
        path == dir.join("pages.sqlite"),
        "Expected profile database"
    );
    let lock = fs::File::open(dir)?;
    // Only desktop bootstrap may create or upgrade.
    let bootstrap = match lock.try_lock_shared() {
        Ok(()) => true,
        Err(fs::TryLockError::WouldBlock) => false,
        Err(e) => return Err(e.into()),
    };
    // Give first creation the same identity checks as existing databases.
    // Keep the original file pinned across SQLite open and migration.
    use rustix::fs::{Mode, OFlags, openat};
    let mut flags = OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC;
    if bootstrap {
        flags |= OFlags::CREATE;
    }
    let pin = fs::File::from(openat(
        &lock,
        "pages.sqlite",
        flags,
        Mode::RUSR | Mode::WUSR,
    )?);
    let profile = Profile::open(dir)?;
    profile.verify_directory(&lock)?;
    profile.verify_database(&pin)?;
    if bootstrap {
        Pages::open(&path)?;
    } else {
        RollbackReader::open(dir)?.writer()?;
    }
    profile.verify(dir)?;
    if bootstrap {
        lock.unlock()?;
    }
    Ok(Pinned {
        store: profile,
        _directory: lock,
        _database: pin,
    })
}

#[tokio::main(flavor = "current_thread")]
pub(super) async fn request(profile: &Profile, operation: PageOperation) -> Outcome<Value> {
    profile
        .verify(&profile.path)
        .map_err(|e| (Failure::NotDispatched, e))?;
    let file = fs::File::options()
        .read(true)
        .write(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(profile.path.join("pages.sqlite"))
        .map_err(|e| (Failure::NotDispatched, e.into()))?;
    let expected = operation.expected();
    let invalid = matches!(&operation,PageOperation::Save{page} if page.invalid_title());
    transport::exchange(
        Header::Pages(profile.clone()),
        expected.name(),
        &file,
        operation,
        |operation| operation.apply(&RollbackReader::open(&profile.path)?),
        |result| match result {
            Err(Rejection::InvalidTitle) if invalid => Ok(()),
            Ok(value) if !invalid => expected.validate(value),
            _ => anyhow::bail!("Invalid page decision"),
        },
    )
    .await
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
