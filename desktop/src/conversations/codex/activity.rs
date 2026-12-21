use super::{Budget, Client, Purpose, ThreadKind, home, valid_uuid};
use crate::conversations::{
    check_path,
    reads::{self, Query, Snapshot, Target},
};
use anyhow::Result;
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

pub(crate) fn activity(path: &Path, page: i64) -> Result<Value> {
    let root = home()?;
    let held = reads::helper(path)?;
    let Snapshot::Activity(targets) = (Query::Activity {
        page,
        root: root.clone(),
    })
    .read(&held.store)?
    else {
        anyhow::bail!("Expected activity")
    };

    // Leave time for partial results before Electron's hard deadline.
    let b = Budget::with_limits(Duration::from_millis(1200), Duration::from_millis(350))?;
    let mut states = json!({});
    let mut connection = None;
    for Target {
        key,
        thread,
        cwd,
        imported,
    } in targets
    {
        if b.remaining().is_zero() {
            break;
        }
        if !valid_uuid(&key)
            || !valid_uuid(&thread)
            || key == thread
            || check_path(&held.store.path, page, &cwd, imported).is_err()
        {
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
        let Ok(t) = client.metadata(&b, &root, &cwd, &thread, ThreadKind::for_link(imported))
        else {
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
    held.verify()?;
    Ok(states)
}
