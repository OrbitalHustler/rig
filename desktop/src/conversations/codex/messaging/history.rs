use super::{Budget, Client, project};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs::File,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

// Hold the inode across pagination so replacement cannot reuse its number.
pub(super) struct Source(File);
impl Source {
    pub(super) fn open(path: &Path) -> Result<Self> {
        let file = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path)?;
        ensure!(file.metadata()?.is_file(), "Unavailable rollout");
        Ok(Self(file))
    }

    pub(super) fn usage(&self) -> Result<Value> {
        super::usage::snapshot(&self.0).context("Token usage unavailable")
    }

    pub(super) fn verify(self, path: &Path) -> Result<()> {
        let before = self.0.metadata()?;
        let after = path.symlink_metadata()?;
        ensure!(
            (before.dev(), before.ino()) == (after.dev(), after.ino()),
            "Rollout replaced"
        );
        Ok(())
    }
}

pub(super) fn fingerprint(output: &Value) -> Result<String> {
    let digest = Sha256::digest(serde_json::to_vec(output)?);
    Ok(format!("v1:{}", URL_SAFE_NO_PAD.encode(digest)))
}

pub(super) struct Index {
    pub(super) turns: Vec<Value>,
    revision: Value,
}

impl Index {
    fn select(&self, first: &str, last: &str) -> Result<&[Value]> {
        let find = |id: &str| {
            self.turns
                .iter()
                .position(|t| t["id"] == id)
                .context("Missing turn boundary")
        };
        let (start, end) = (find(first)?, find(last)?);
        ensure!(start <= end, "Reversed turn range");
        let selected = &self.turns[start..=end];
        ensure!(
            selected.iter().all(|t| t["status"] == "completed"),
            "Range includes unfinished turns"
        );
        Ok(selected)
    }
}

fn identifier(value: &Value) -> Result<&str> {
    value["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .context("Missing history ID")
}

impl Client {
    pub(super) fn pages(
        &mut self,
        b: &Budget,
        method: &str,
        mut params: Value,
        mut visit: impl FnMut(Value) -> Result<()>,
    ) -> Result<()> {
        let mut cursors = HashSet::new();
        if method != "thread/queue/list" {
            params["sortDirection"] = json!("asc");
        }
        params["limit"] = json!(100);
        params["cursor"] = Value::Null;
        loop {
            ensure!(cursors.len() < 100, "Too many history pages");
            let page = b.wait(self.call(method, params.clone()))?;
            let cursor = page
                .get("nextCursor")
                .context("Missing history cursor")?
                .clone();
            if !cursor.is_null() {
                ensure!(
                    cursor.as_str().is_some_and(|s| !s.trim().is_empty())
                        && cursors.insert(cursor.clone()),
                    "Invalid history cursor"
                );
            }
            visit(page)?;
            if cursor.is_null() {
                return Ok(());
            }
            params["cursor"] = cursor;
        }
    }

    pub(super) fn index(&mut self, b: &Budget, thread: &str) -> Result<Index> {
        let mut turns = Vec::new();
        let mut ids = HashSet::new();
        let mut revision = None;
        self.pages(
            b,
            "thread/turns/list",
            json!({"threadId":thread,"itemsView":"notLoaded"}),
            |page| {
                let current = &page["itemsRevision"];
                ensure!(
                    current.is_null() || current.is_string(),
                    "Invalid history revision"
                );
                ensure!(
                    revision.get_or_insert_with(|| current.clone()) == current,
                    "History changed during pagination"
                );
                for turn in page["data"].as_array().context("Missing turns")? {
                    let id = identifier(turn)?;
                    ensure!(ids.insert(id.to_owned()), "Duplicate turn ID");
                    let status = turn["status"].as_str().context("Missing turn status")?;
                    let mut header = json!({"id":id,"status":status});
                    // Codex thread/turns/list reports Unix seconds. Timing is optional
                    // and stays out of the message projection and range fingerprint.
                    if status == "completed"
                        && let Some(seconds) = turn["completedAt"].as_u64().filter(|s| *s > 0)
                    {
                        header["completedAt"] = json!(seconds);
                    }
                    turns.push(header);
                }
                Ok(())
            },
        )?;
        Ok(Index {
            turns,
            revision: revision.context("Missing history page")?,
        })
    }

    pub(super) fn range(
        &mut self,
        b: &Budget,
        thread: &str,
        index: Index,
        first: &str,
        last: &str,
    ) -> Result<Value> {
        let selected = index.select(first, last)?;
        let mut turns = Vec::new();
        let mut remaining = 32 * 1024 * 1024usize;
        for turn in selected {
            let id = identifier(turn)?;
            let mut items = Vec::new();
            let mut ids = HashSet::new();
            self.pages(
                b,
                "thread/items/list",
                json!({"threadId":thread,"turnId":id}),
                |mut page| {
                    remaining = remaining
                        .checked_sub(serde_json::to_vec(&page)?.len())
                        .context("Range too large")?;
                    for entry in page["data"].as_array_mut().context("Missing items")? {
                        ensure!(
                            entry["turnId"] == id
                                && entry.get("outputDeferred").is_none_or(|v| v == false),
                            "Incomplete or unrelated item"
                        );
                        let item = entry["item"].take();
                        ensure!(
                            ids.insert(identifier(&item)?.to_owned()),
                            "Duplicate item ID"
                        );
                        items.push(item);
                    }
                    Ok(())
                },
            )?;
            ensure!(!items.is_empty(), "Missing turn items");
            turns.push(project(id, "completed", &items)?);
        }
        let current = self.index(b, thread)?;
        ensure!(
            current.revision == index.revision && current.select(first, last)? == selected,
            "History changed during range read"
        );
        Ok(Value::Array(turns))
    }
}
