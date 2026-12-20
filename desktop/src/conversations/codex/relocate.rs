// Offline only. The operator owns exclusivity across both invocations.
// Never infer an interrupted move from a matching destination alone.
use super::{
    Budget, Client, Daemon, Outcome, Purpose, ThreadKind, home, messaging, rollout_path,
    verify_file,
};
use crate::conversations::{Profile, cli, has_table, load, node_directory};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{fs, io::ErrorKind, os::unix::fs::MetadataExt, path::Path};

fn absent(path: &Path) -> bool {
    path.symlink_metadata()
        .is_err_and(|e| e.kind() == ErrorKind::NotFound)
}

fn check_paths(source: &Path, target: &Path) -> Result<()> {
    let parent = source.parent().context("Expected absolute source")?;
    ensure!(
        source.is_absolute()
            && target.is_absolute()
            && parent
                .canonicalize()?
                .join(source.file_name().context("Invalid source")?)
                .as_os_str()
                == source.as_os_str()
            && target.canonicalize()?.as_os_str() == target.as_os_str()
            && !source.starts_with(target)
            && absent(source),
        "Expected absent canonical source and separate canonical target"
    );
    ensure!(
        absent(&target.join("SingletonLock")),
        "Close the desktop first"
    );
    let db = target.join("pages.sqlite").symlink_metadata()?;
    ensure!(
        db.is_file() && db.nlink() == 1,
        "Expected a private database"
    );
    Ok(())
}

fn check_tree(target: &Path) -> Result<()> {
    let mut dirs = vec![target.to_owned()];
    while let Some(dir) = dirs.pop() {
        for item in fs::read_dir(dir)? {
            let item = item?;
            let kind = item.file_type()?;
            ensure!(
                item.file_name() != ".git" && (kind.is_dir() || kind.is_file()),
                "Unsupported Git metadata, link or special file in profile"
            );
            if kind.is_dir() {
                dirs.push(item.path());
            }
        }
    }
    Ok(())
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Binding {
    key: String,
    thread: String,
    root: String,
    old: String,
    new: String,
}

fn binding(db: &Connection, id: &str, source: &Path, target: &Path) -> Result<Binding> {
    check_paths(source, target)?;
    check_tree(target)?;
    let root = home()?;
    let mut selected = None;
    let mut query = db.prepare("SELECT rig FROM conversations")?;
    for key in query.query_map([], |r| r.get::<_, String>(0))? {
        let key = key?;
        let link = load(db, None, &key)?;
        let thread = link.session.context("Uncertain launch")?;
        cli::validate_ids(&key, &thread)?;
        ensure!(
            matches!(&link.profile, Profile::Codex { root: saved } if saved == &root)
                && link.pin.is_none()
                && link.nonce.is_none(),
            "Unsupported home, provider or attachment"
        );
        if link.imported {
            let cwd = Path::new(&link.cwd);
            ensure!(
                super::existing::directory(&link.cwd)
                    && !cwd.starts_with(source)
                    && !cwd.starts_with(target),
                "Affected import"
            );
            continue;
        }
        ensure!(
            key == id
                && source.join("nodes").join(link.page.to_string()).to_str() == Some(&link.cwd),
            "Wrong source or managed conversation"
        );
        ensure!(
            cli::unique_binding(db, &root, &thread)? == key,
            "Ambiguous managed binding"
        );
        selected = Some(Binding {
            key,
            thread,
            root: root.clone(),
            old: link.cwd,
            new: node_directory(db, link.page, false)?,
        });
    }
    selected.context("Expected one managed conversation")
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Evidence {
    binding: Binding,
    rollout: String,
    digest: Vec<u8>,
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Attempt {
    evidence: Evidence,
    daemon: Daemon,
}

fn pending(db: &Connection) -> Result<Option<Attempt>> {
    if !has_table(db, "codex_relocation")? {
        return Ok(None);
    }
    let saved: Option<String> = db
        .query_one("SELECT attempt FROM codex_relocation", [], |row| row.get(0))
        .optional()?;
    Ok(saved.map(|s| serde_json::from_str(&s)).transpose()?)
}

impl Binding {
    fn history(&self, t: &Value, cwd: &str, state: &str) -> Result<(String, Vec<u8>)> {
        ensure!(
            ThreadKind::Managed.validate(t, cwd)? == self.thread
                && t["name"] == format!("rig-{}", self.key)
                && t["status"]["type"] == state,
            "Unexpected or loaded managed thread"
        );
        let path = rollout_path(&self.root, &self.thread, t)?;
        verify_file(path)?;
        let turns = messaging::turns(t)?;
        ensure!(
            turns.as_array().is_some_and(
                |items| !items.is_empty() && items.iter().all(|turn| turn["answered"] == true)
            ),
            "Expected completed history"
        );
        Ok((
            path.to_str().context("Invalid rollout")?.into(),
            Sha256::digest(serde_json::to_vec(&t["turns"])?).to_vec(),
        ))
    }

    fn observe(self, client: &mut Client, b: &Budget) -> Result<(Evidence, bool)> {
        let result = b.wait(client.call(
            "thread/read",
            json!({"threadId":self.thread,"includeTurns":true}),
        ))?;
        let t = &result["thread"];
        let moved = t["cwd"] == self.new;
        let cwd = if moved { &self.new } else { &self.old };
        let (rollout, digest) = self.history(t, cwd, "notLoaded")?;
        let metadata = client.metadata(b, &self.root, cwd, &self.thread, ThreadKind::Managed)?;
        ensure!(
            metadata["path"] == rollout && metadata["status"]["type"] == "notLoaded",
            "Inconsistent cold metadata"
        );
        ensure!(
            b.wait(client.queue(&self.thread))? == json!([]),
            "Pending Codex input"
        );
        Ok((
            Evidence {
                binding: self,
                rollout,
                digest,
            },
            moved,
        ))
    }
}

pub(in crate::conversations) fn relocate(
    id: &str,
    source: &Path,
    target: &Path,
) -> Result<Outcome> {
    check_paths(source, target)?;
    let mut db = cli::writer(target)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let link = binding(&tx, id, source, target)?;
    let b = Budget::new()?;
    let mut client = Client::open(&b, &link.root, Purpose::Messaging)?;
    let (evidence, moved) = link.observe(&mut client, &b)?;
    let link = &evidence.binding;
    if let Some(previous) = pending(&tx)? {
        ensure!(
            previous.evidence == evidence && previous.daemon != client.daemon,
            "Changed evidence or same daemon"
        );
        if moved {
            ensure!(
                tx.execute(
                    "UPDATE conversations SET cwd=? WHERE rig=? AND cwd=?",
                    params![link.new, id, link.old]
                )? == 1,
                "Binding changed"
            );
            tx.execute("DELETE FROM codex_relocation", [])?;
            tx.commit()?;
            return Ok(Outcome::Success(
                json!({"id":id,"threadId":link.thread,"cwd":link.new,"relocation":"committed"}),
            ));
        }
    }
    ensure!(!moved, "Missing relocation evidence");
    let attempt = Attempt {
        evidence,
        daemon: client.daemon.clone(),
    };
    tx.execute_batch("CREATE TABLE IF NOT EXISTS codex_relocation (slot INTEGER PRIMARY KEY CHECK(slot=1), attempt TEXT NOT NULL) STRICT")?;
    tx.execute(
        "INSERT OR REPLACE INTO codex_relocation VALUES(1,?)",
        [serde_json::to_string(&attempt)?],
    )?;
    tx.commit()?;

    // Recheck after publishing intent. Even a lost RPC receipt leaves the
    // original binding and sufficient evidence for a cold reconciliation.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let link = binding(&tx, id, source, target)?;
    ensure!(
        pending(&tx)?.as_ref() == Some(&attempt) && link == attempt.evidence.binding,
        "Relocation changed"
    );
    let (current, moved) = link.observe(&mut client, &b)?;
    ensure!(!moved && current == attempt.evidence, "Thread changed");
    let link = &current.binding;
    let result = b
        .wait(client.call(
            "thread/resume",
            json!({"threadId":link.thread,"cwd":link.new}),
        ))
        .context("Unconfirmed resume. Restart isolated daemon and retry")?;
    let (path, digest) = link.history(&result["thread"], &link.new, "idle")?;
    ensure!(
        path == current.rollout && digest == current.digest,
        "Unexpected resume history"
    );
    Ok(Outcome::Uncertain(
        json!({"id":id,"threadId":link.thread,"relocation":"pending","message":"Restart isolated daemon and repeat the same command"}),
    ))
}
