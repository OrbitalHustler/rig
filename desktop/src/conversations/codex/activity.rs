use super::{Budget, Client, Purpose, home, valid_uuid};
use crate::conversations::{node_directory, read_only};
use anyhow::Result;
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

pub(crate) fn activity(path: &Path, page: i64) -> Result<Value> {
    let root = home()?;
    let mut db = read_only(path)?;
    let tx = db.transaction()?;
    let cwd = node_directory(&tx, page, false)?;
    let targets = tx
        .prepare(
            "SELECT rig,session FROM conversations WHERE page=? AND provider='codex'
         AND root=? AND cwd=? AND session IS NOT NULL ORDER BY number",
        )?
        .query_map(rusqlite::params![page, root, cwd], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(tx);
    drop(db);

    // Leave time for partial results before Electron's hard deadline.
    let b = Budget::with_limits(Duration::from_millis(1200), Duration::from_millis(350))?;
    let mut states = json!({});
    let mut connection = None;
    for (key, thread) in targets {
        if b.remaining().is_zero() {
            break;
        }
        if !valid_uuid(&key) || !valid_uuid(&thread) || key == thread {
            continue;
        }
        let mut client = match connection.take() {
            Some(c) => c,
            None => match Client::open(&b, &root, Purpose::Activity) {
                Ok(c) => c,
                Err(_) => break,
            },
        };
        // A late reply on a timed-out socket must not reach the next row.
        let Ok(t) = client.metadata(&b, &root, &cwd, &thread) else {
            continue;
        };
        connection = Some(client);
        states[key] = match t["status"]["type"].as_str() {
            Some("active") => json!("Working"),
            Some("idle") => json!("Idle"),
            Some("notLoaded") => json!("Unloaded"),
            _ => continue,
        };
    }
    Ok(states)
}
