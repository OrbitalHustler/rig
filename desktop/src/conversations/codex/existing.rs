use crate::conversations::{Provider, SavedName, State, Store};
use crate::profile::directory;
// Listing never loads turns. A listing is a hint, not authority to bind.
use super::{Budget, Client, ThreadKind, home, rollout_path, verify_file};
use crate::conversations::{bind, label_control, native_selector, save_name, uuid};
use crate::conversations::{inspect, link_nodes, working_directory};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
pub struct Selection {
    root: String,
    id: String,
    cwd: String,
}

fn text(value: &Value, limit: usize) -> Option<String> {
    let label = value
        .as_str()?
        .split(|c: char| c.is_whitespace() || label_control(c))
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    (!label.is_empty()).then(|| label.chars().take(limit).collect())
}

#[derive(Serialize)]
struct Candidate {
    id: String,
    cwd: String,
    name: Option<String>,
    preview: Option<String>,
    source: Option<&'static str>,
    updated: Option<i64>,
}

fn candidate(root: &str, t: &Value) -> Option<Candidate> {
    let cwd = t["cwd"].as_str()?;
    let id = ThreadKind::Existing.validate(t, cwd).ok()?;
    if !directory(cwd) {
        return None;
    }
    verify_file(rollout_path(root, id, t).ok()?).ok()?;
    // originator can name the reader. The generic vscode source also
    // appears on custom app-server clients.
    let source = match t["source"].as_str() {
        Some("cli") => Some("Codex CLI"),
        Some("exec") => Some("Codex exec"),
        Some("appServer") => Some("App server"),
        _ => None,
    };
    Some(Candidate {
        id: id.into(),
        cwd: cwd.into(),
        name: text(&t["name"], SavedName::LIMIT),
        preview: text(&t["preview"], 320),
        source,
        updated: t["updatedAt"].as_i64().filter(|v| *v > 0),
    })
}

pub(crate) fn browse(store: &Store, b: &Budget, page: Option<i64>) -> Result<Value> {
    store.visible(page)?;
    let root = home()?;
    let mut client = Client::interactive(b, &root)?;
    let mut cursor = Value::Null;
    let mut cursors = HashSet::new();
    let mut candidates = Vec::new();
    loop {
        ensure!(cursors.len() < 100, "Too many pages");
        let params = json!({
            "sortKey":"updated_at", "archived":false, "modelProviders":[],
            "limit":100, "cursor":cursor
        });
        let result = b.wait(client.call("thread/list", params))?;
        for t in result["data"].as_array().context("Missing data")? {
            if let Some(item) = candidate(&root, t) {
                candidates.push(item);
            }
        }
        cursor = result.get("nextCursor").context("Missing cursor")?.clone();
        if cursor.is_null() {
            break;
        }
        ensure!(
            cursor.is_string() && cursors.insert(cursor.clone()),
            "Invalid cursor"
        );
    }
    // Preserve native order for ties (the daemon exposes whole seconds).
    candidates.sort_by_key(|t| std::cmp::Reverse(t.updated));
    let mut excluded: HashSet<String> = State::Excluded { root: root.clone() }.run(store)?;
    candidates.retain(|t| excluded.insert(t.id.to_ascii_lowercase()));
    Ok(json!({"root":root,"candidates":candidates}))
}

pub(crate) fn excluded(db: &Connection, root: &str) -> Result<HashSet<String>> {
    let mut excluded = HashSet::new();
    let mut stmt =
        db.prepare("SELECT rig,session,root FROM conversations WHERE provider='codex'")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        excluded.insert(row.get::<_, String>(0)?.to_ascii_lowercase());
        if row.get::<_, String>(2)? == root
            && let Some(id) = row.get::<_, Option<String>>(1)?
        {
            excluded.insert(id.to_ascii_lowercase());
        }
    }
    Ok(excluded)
}

pub(crate) fn link(
    store: &Store,
    b: &Budget,
    page: Option<i64>,
    selection: Selection,
) -> Result<(String, bool)> {
    let Selection { root, id, cwd } = selection;
    ensure!(directory(&cwd), "Invalid selection");
    let metadata =
        Client::interactive(b, &root)?.metadata(b, &root, &cwd, &id, ThreadKind::Existing)?;
    let label = text(&metadata["name"], SavedName::LIMIT)
        .or_else(|| text(&metadata["preview"], SavedName::LIMIT));
    State::Import {
        page,
        root,
        id,
        cwd,
        label,
    }
    .run(store)
}

pub(crate) fn record(
    db: &mut Connection,
    page: Option<i64>,
    root: &str,
    id: &str,
    cwd: &str,
    label: Option<&str>,
) -> Result<(String, bool)> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let existing = tx
        .query_row(
            "SELECT rig,cwd,rig IN (SELECT rig FROM codex_imports) FROM conversations
         WHERE provider='codex' AND root=? AND session=? COLLATE NOCASE",
            [root, id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, bool>(2)?,
                ))
            },
        )
        .optional()?;
    if let Some((key, folder, imported)) = existing {
        ensure!(
            working_directory(&tx, &folder, imported)? == cwd,
            "Conversation folder changed"
        );
        return Ok((key, false));
    }
    inspect(&tx, None, page.as_slice())?;
    let key = uuid()?;
    ensure!(!native_selector(&tx, &key)?, "Conflicting ID");
    tx.execute(
        "INSERT INTO conversations(rig,cwd,account,root,provider)
         VALUES(?,?,'Local',?,'codex')",
        params![key, cwd, root],
    )?;
    link_nodes(&tx, &key, page.as_slice())?;
    super::super::home::place(&tx, &key, page.as_slice(), None)?;
    bind(&tx, Provider::Codex, &key, id)?;

    tx.execute("INSERT INTO codex_imports VALUES(?)", [&key])?;
    if let Some(name) = label {
        save_name(&tx, &key, SavedName(name))?;
    }
    tx.commit()?;
    Ok((key, true))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::conversations::{Budget, Preview, Profile, codex_receipt, list};
    use crate::pages::{Change, Pages};

    #[test]
    fn imported_label_preserves_the_normalized_cutoff() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("one", None)?;
        let id = "BBBBBBBB-1111-2222-3333-444444444444";
        let save =
            |db: &mut Connection, name| record(db, Some(1), "root", id, "/fixture", Some(name));
        let title = "界".repeat(95);
        let snapshot = text(&json!(format!(" {title}\t\u{202e} end")), SavedName::LIMIT).unwrap();
        save(&mut pages.0, &snapshot)?;
        assert_eq!(list(&pages.0)?[0].name, Some(format!("{title} ")));
        Ok(())
    }

    #[test]
    fn replay_and_undo_preserve_one_link_even_inside_nodes() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pages.sqlite");
        let mut pages = Pages::open(&path)?;
        pages.create("one", None)?;
        pages.create("two", None)?;
        let folder = dir.path().join("nodes/1");
        std::fs::create_dir_all(&folder)?;
        let cwd = folder.to_str().unwrap().to_owned();
        let id = uuid()?;
        record(
            &mut pages.0,
            Some(1),
            "root",
            &id,
            &cwd,
            Some("Coordinator"),
        )?;
        let key = list(&pages.0)?[0].key.clone();
        drop(pages);
        let mut pages = Pages::open(&path)?;
        record(&mut pages.0, Some(1), "root", &id, &cwd, Some("Changed"))?;
        let rows = list(&pages.0)?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].key, key);
        assert_eq!(rows[0].name.as_deref(), Some("Coordinator"));
        assert!(rows[0].imported);
        let b = Budget::new()?;
        let preview = Preview {
            key: key.clone(),
            nodes: vec![1],
            cwd: cwd.clone(),
            profile: Profile::Codex {
                root: "root".into(),
            },
        };
        assert!(codex_receipt(&Store::open(dir.path())?, &b, &preview).is_err());
        pages
            .change(Change::Delete {
                roots: vec![1],
                expected: [1].into(),
            })?
            .unwrap();
        assert_eq!(
            record(
                &mut pages.0,
                None,
                "root",
                &id.to_ascii_uppercase(),
                &cwd,
                None
            )?,
            (key.clone(), false)
        );
        assert!(record(&mut pages.0, Some(2), "root", &id, "other", None).is_err());
        assert!(record(&mut pages.0, Some(1), "root", &uuid()?, &cwd, None).is_err());
        assert!(record(&mut pages.0, Some(2), "root", &key, &cwd, None).is_err());
        pages.change(Change::Restore { id: 1 })?;
        let rows = list(&pages.0)?;
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].key, key);
        assert_eq!(rows[0].nodes, [1]);
        Ok(())
    }

    #[test]
    fn missing_metadata_does_not_invent_a_name_or_source() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().to_str().unwrap();
        std::fs::create_dir(dir.path().join("sessions"))?;
        let id = uuid()?;
        let rollout = uuid()?;
        let path = dir.path().join(format!(
            "sessions/rollout-2026-01-02T03-04-05-{id}_{rollout}.jsonl"
        ));
        let mut t = json!({"id":id,"sessionId":id,"path":path,"ephemeral":false,"cwd":root,
            "originator":"reader","preview":"  one\n two "});
        assert!(candidate(root, &t).is_none());
        std::fs::write(path, "fixture")?;
        let item = json!(candidate(root, &t).unwrap());
        assert_eq!(item["preview"], "one two");
        for key in ["name", "updated", "source"] {
            assert!(item[key].is_null());
        }
        for key in ["attachedToThreadId", "parentThreadId"] {
            t[key] = json!(uuid()?);
            assert!(candidate(root, &t).is_none());
            t[key] = Value::Null;
        }
        t["source"] = json!("vscode");
        t["forkedFromId"] = json!(uuid()?);
        assert_eq!(candidate(root, &t).unwrap().id, id);
        t["id"] = json!(rollout);
        t["sessionId"] = json!(rollout);
        assert!(candidate(root, &t).is_none());
        Ok(())
    }

    #[test]
    fn only_independent_imports_may_have_fork_ancestry() -> Result<()> {
        let id = "01234567-89ab-7def-8000-000000000001";
        let source = "01234567-89ab-7def-8000-000000000002";
        let mut t = json!({"id":id,"sessionId":id,"ephemeral":false,"cwd":"/work"});
        for kind in [ThreadKind::Managed, ThreadKind::Existing] {
            assert_eq!(kind.validate(&t, "/work")?, id);
        }
        t["forkedFromId"] = json!(source);
        assert!(ThreadKind::Managed.validate(&t, "/work").is_err());
        assert_eq!(ThreadKind::Existing.validate(&t, "/work")?, id);
        assert!(ThreadKind::Existing.validate(&t, "/other").is_err());
        for (key, value) in [
            ("parentThreadId", json!(source)),
            ("attachedToThreadId", json!(source)),
            ("source", json!({"subAgent":"review"})),
            ("sessionId", json!(source)),
            ("ephemeral", json!(true)),
            ("forkedFromId", json!(id.to_uppercase())),
            ("forkedFromId", json!("invalid")),
            ("forkedFromId", json!(false)),
        ] {
            let mut invalid = t.clone();
            invalid[key] = value;
            assert!(
                ThreadKind::Existing.validate(&invalid, "/work").is_err(),
                "{key}"
            );
        }
        Ok(())
    }
}
