use crate::{
    RollbackReader, conversations,
    pages::{Change, Layout, Page, Pages},
    transport::{self, Header, Owner, Profile, Route},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::OpenOptionsExt, path::Path, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    time::timeout,
};

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
pub enum PageOperation {
    List,
    Summaries,
    Remember { layout: Layout },
    Change { change: Change },
    Create { token: String, parent: Option<i64> },
    Save { page: Page },
}

impl PageOperation {
    pub fn execute(self, reader: &RollbackReader) -> Result<Value> {
        self.apply(&mut reader.writer()?)
    }

    fn apply(self, pages: &mut Pages) -> Result<Value> {
        Ok(match self {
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

pub(super) fn open(path: &Path) -> Result<(Profile, Pages)> {
    let path = crate::profile::database(path)?;
    let dir = path.parent().context("Missing profile")?;
    ensure!(
        path == dir.join("pages.sqlite"),
        "Expected profile database"
    );
    let lock = fs::File::open(dir)?;
    // Only desktop bootstrap may create or upgrade. With Core live the
    // caller still needs a current connection for its own native commands.
    let pages = match lock.try_lock_shared() {
        Ok(()) => Pages::open(&path)?,
        Err(fs::TryLockError::WouldBlock) => RollbackReader::open(dir)?.writer()?,
        Err(e) => return Err(e.into()),
    };
    Ok((Profile::open(dir)?, pages))
}

#[tokio::main(flavor = "current_thread")]
pub(super) async fn request(
    profile: &Profile,
    pages: &mut Pages,
    operation: PageOperation,
) -> Result<Value> {
    profile.verify(&profile.path)?;
    timeout(Duration::from_secs(4), async {
        match transport::connect(&Header::Pages(profile.clone())).await? {
            Route::Offline(_lock) => operation.apply(pages),
            Route::Online(mut socket) => {
                let file = fs::File::options()
                    .read(true)
                    .write(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
                    .open(profile.path.join("pages.sqlite"))?;
                let bytes = serde_json::to_vec(&operation)?;
                ensure!(
                    bytes.len() <= transport::PAGE_LIMIT,
                    "Page request too large"
                );
                socket.write_u32(bytes.len().try_into()?).await?;
                socket.write_all(&bytes).await?;
                transport::prove(&mut socket, &file).await?;
                let mut result = Vec::new();
                socket.read_to_end(&mut result).await?;
                let (owner, value): (Owner, Value) = serde_json::from_slice(&result)?;
                transport::verify_owner(&owner, transport::peer(&socket)?, profile)?;
                Ok(value)
            }
        }
    })
    .await?
}

#[test]
fn core_never_dispatches_native_or_journal_operations() {
    for op in [
        "conversation",
        "journal",
        "journalAuto",
        "journalCommit",
        "setJournalLink",
    ] {
        let request = json!({"op":op,"page":1,"request":{"action":"list"},"rig":"x"});
        assert!(serde_json::from_value::<PageOperation>(request).is_err());
    }
}
