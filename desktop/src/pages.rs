use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::Path, time::Duration};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Page {
    id: i64,
    #[serde(skip_deserializing)]
    parent: Option<i64>,
    title: String,
    body: String,
}

fn page(row: &Row<'_>) -> rusqlite::Result<Page> {
    Ok(Page {
        id: row.get(0)?,
        title: row.get(1)?,
        body: row.get(2)?,
        parent: row.get(3)?,
    })
}

#[derive(Serialize)]
pub struct Tree {
    pub(crate) pages: Vec<Page>,
    undo: Option<i64>,
}

#[derive(Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Change {
    Move {
        id: i64,
        parent: Option<i64>,
        before: Option<i64>,
    },
    Delete {
        id: i64,
        expected: BTreeSet<i64>,
    },
    Restore {
        id: i64,
    },
}

#[derive(Deserialize, Serialize)]
pub struct Layout {
    tabs: Vec<i64>,
    selected: Option<i64>,
    collapsed: Vec<i64>,
}

pub struct Pages(pub(crate) Connection);

impl Pages {
    pub fn open(path: &Path) -> Result<Self> {
        let mut db = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.busy_timeout(Duration::from_millis(1000))?;
        db.pragma_update(None, "foreign_keys", true)?;
        let tx = db.transaction()?;
        let version = tx.pragma_query_value(None, "user_version", |row| row.get::<_, i64>(0))?;
        ensure!(
            (0..=6).contains(&version),
            "unsupported pages database version {version}"
        );
        if version == 0 {
            tx.execute_batch(
                "CREATE TABLE IF NOT EXISTS pages (
                    id INTEGER PRIMARY KEY,
                    token TEXT UNIQUE NOT NULL,
                    title TEXT NOT NULL DEFAULT '',
                    body TEXT NOT NULL DEFAULT ''
                ) STRICT;
                ALTER TABLE pages ADD COLUMN parent_id INTEGER REFERENCES pages(id)
                    CHECK (parent_id IS NULL OR parent_id != id);",
            )?;
        }
        if version < 2 {
            tx.execute_batch(
                "ALTER TABLE pages ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
            UPDATE pages SET position=id;
            ALTER TABLE pages ADD COLUMN deleted INTEGER;
            CREATE INDEX siblings ON pages(parent_id,position);",
            )?;
        }
        if version < 3 {
            tx.execute_batch(
                "CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), layout TEXT NOT NULL) STRICT;
                 PRAGMA user_version=3;",
            )?;
        }
        if version == 4 {
            tx.execute_batch("ALTER TABLE pages DROP COLUMN folder;")?;
        }
        if version < 6 {
            if version >= 4 {
                tx.execute_batch("ALTER TABLE conversations RENAME TO legacy_conversations;")?;
            }
            tx.execute_batch(
                "CREATE TABLE conversations (
                    number INTEGER PRIMARY KEY,
                    rig TEXT UNIQUE NOT NULL,
                    page INTEGER NOT NULL REFERENCES pages(id),
                    cwd TEXT NOT NULL,
                    account TEXT NOT NULL,
                    root TEXT NOT NULL,
                    session TEXT,
                    nonce TEXT UNIQUE,
                    pin TEXT,
                    provider TEXT NOT NULL DEFAULT 'claude' CHECK(provider IN ('claude','codex')),
                    CHECK (pin IS NULL OR nonce IS NOT NULL),
                    CHECK (nonce IS NULL OR session IS NOT NULL),
                    UNIQUE(provider,root,session)
                ) STRICT;",
            )?;
            if version >= 4 {
                tx.execute_batch("INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
                    SELECT number,rig,page,cwd,account,root,session,nonce,pin FROM legacy_conversations;
                    DROP TABLE legacy_conversations;")?;
            }
            tx.pragma_update(None, "user_version", 6)?;
        }
        tx.commit()?;
        Ok(Self(db))
    }

    pub fn layout(&self) -> Result<Option<Layout>> {
        let saved: Option<String> = self
            .0
            .query_row("SELECT layout FROM workspace WHERE id=1", [], |row| {
                row.get(0)
            })
            .optional()?;
        Ok(saved.map(|json| serde_json::from_str(&json)).transpose()?)
    }

    pub fn remember(&self, layout: Layout) -> Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO workspace VALUES(1,?)",
            [serde_json::to_string(&layout)?],
        )?;
        Ok(())
    }

    pub fn list(&self) -> Result<Tree> {
        read_tree(&self.0)
    }

    pub fn change(&mut self, change: Change) -> Result<Option<Tree>> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        match change {
            Change::Move { id, parent, before } => move_page(&tx, id, parent, before)?,
            Change::Delete { id, expected } => {
                let deleted: Option<i64> =
                    tx.query_row("SELECT deleted FROM pages WHERE id=?", [id], |row| {
                        row.get(0)
                    })?;
                if deleted.is_some() {
                    ensure!(latest(&tx)? == Some(id), "page already deleted");
                } else {
                    // A nested, earlier deletion keeps its own undo entry.
                    let batch: i64 =
                        tx.query_row("SELECT coalesce(max(deleted),0)+1 FROM pages", [], |row| {
                            row.get(0)
                        })?;
                    let affected = tx
                        .prepare(
                            "WITH RECURSIVE branch(id) AS (
                            SELECT ?1 UNION ALL
                            SELECT p.id FROM pages p JOIN branch b ON p.parent_id=b.id
                            WHERE p.deleted IS NULL
                        ) UPDATE pages SET deleted=?2 WHERE id IN branch RETURNING id",
                        )?
                        .query_map(params![id, batch], |row| row.get(0))?
                        .collect::<rusqlite::Result<BTreeSet<i64>>>()?;
                    if affected != expected {
                        tx.rollback()?;
                        return Ok(None);
                    }
                }
            }
            Change::Restore { id } => {
                // Replay of a committed restore never consumes an older deletion.
                if !visible(&tx, id)? {
                    ensure!(latest(&tx)? == Some(id), "not the latest deletion");
                    tx.execute(
                        "UPDATE pages SET deleted=NULL
                         WHERE deleted=(SELECT deleted FROM pages WHERE id=?)",
                        [id],
                    )?;
                }
            }
        }
        let tree = read_tree(&tx)?;
        tx.commit()?;
        Ok(Some(tree))
    }

    pub fn create(&self, token: &str, parent: Option<i64>) -> Result<Page> {
        ensure!(!token.is_empty(), "missing creation token");
        if let Some(id) = parent {
            ensure!(visible(&self.0, id)?, "missing parent");
        }
        self.0.execute(
            "INSERT INTO pages(token, parent_id, position)
             VALUES (?1, ?2, (SELECT coalesce(max(position),0)+1 FROM pages WHERE parent_id IS ?2))
             ON CONFLICT(token) DO NOTHING",
            params![token, parent],
        )?;
        Ok(self.0.query_row(
            "SELECT id, title, body, parent_id FROM pages WHERE token = ? AND parent_id IS ? AND deleted IS NULL",
            params![token, parent],
            page,
        )?)
    }

    pub fn save(&self, draft: &Page) -> Result<()> {
        ensure!(!draft.title.contains(['\r', '\n']), "invalid title");
        let changed = self.0.execute(
            "UPDATE pages SET title = ?, body = ? WHERE id = ? AND deleted IS NULL",
            params![draft.title, draft.body, draft.id],
        )?;
        ensure!(changed == 1, "unknown page");
        Ok(())
    }
}

pub(crate) fn visible(db: &Connection, id: i64) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pages WHERE id=? AND deleted IS NULL)",
        [id],
        |row| row.get(0),
    )?)
}

fn latest(db: &Connection) -> Result<Option<i64>> {
    // The root is the only member whose parent is outside the latest batch.
    Ok(db
        .query_row(
            "SELECT p.id FROM pages p LEFT JOIN pages parent ON parent.id=p.parent_id
             WHERE p.deleted=(SELECT max(deleted) FROM pages) AND parent.deleted IS NOT p.deleted",
            [],
            |row| row.get(0),
        )
        .optional()?)
}

fn read_tree(db: &Connection) -> Result<Tree> {
    let mut query = db.prepare(
        "SELECT id,title,body,parent_id FROM pages WHERE deleted IS NULL ORDER BY position,id",
    )?;
    let pages = query
        .query_map([], page)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Tree {
        pages,
        undo: latest(db)?,
    })
}

fn move_page(db: &Connection, id: i64, parent: Option<i64>, before: Option<i64>) -> Result<()> {
    ensure!(visible(db, id)?, "missing page");
    if let Some(parent) = parent {
        ensure!(visible(db, parent)?, "missing parent");
        let cycle: bool = db.query_row(
            "WITH RECURSIVE ancestors(id) AS (
                SELECT ?1 UNION SELECT p.parent_id FROM pages p JOIN ancestors a ON p.id=a.id
            ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=?2)",
            params![parent, id],
            |row| row.get(0),
        )?;
        ensure!(!cycle, "cannot move into own subtree");
    }
    // Keep deleted siblings in order so undo can restore them in place.
    let mut query =
        db.prepare("SELECT id FROM pages WHERE parent_id IS ? AND id!=? ORDER BY position,id")?;
    let mut siblings = query
        .query_map(params![parent, id], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let index = if let Some(anchor) = before {
        ensure!(visible(db, anchor)?, "missing anchor");
        siblings
            .iter()
            .position(|p| *p == anchor)
            .context("invalid sibling")?
    } else {
        siblings.len()
    };
    siblings.insert(index, id);
    let mut update = db.prepare(
        "UPDATE pages SET parent_id=?1,position=?2
         WHERE id=?3 AND (parent_id IS NOT ?1 OR position!=?2)",
    )?;
    for (index, page) in siblings.into_iter().enumerate() {
        update.execute(params![parent, index as i64 + 1, page])?;
    }
    Ok(())
}

#[test]
fn replay_preserves_edits_and_save_never_inserts() -> Result<()> {
    let pages = Pages::open(Path::new(":memory:"))?;
    let mut first = pages.create("one", None)?;
    first.body = "text\n".into();
    pages.save(&first)?;
    assert_eq!(pages.create("one", None)?, first);
    let second = pages.create("two", Some(first.id))?;
    assert!(
        pages
            .save(&Page {
                id: 99,
                ..second.clone()
            })
            .is_err()
    );
    assert_eq!(pages.list()?.pages, vec![first, second]);
    Ok(())
}

#[test]
fn save_cannot_reparent() -> Result<()> {
    let pages = Pages::open(Path::new(":memory:"))?;
    let root = pages.create("root", None)?;
    assert!(pages.create("orphan", Some(0)).is_err());
    assert!(pages.create("self", Some(root.id + 1)).is_err());
    let child = pages.create("child", Some(root.id))?;
    assert_eq!(child.parent, Some(root.id));
    assert_eq!(pages.create("child", Some(root.id))?, child);
    assert!(pages.create("child", None).is_err());
    pages.save(&Page {
        parent: None,
        ..child.clone()
    })?;
    assert_eq!(pages.list()?.pages, vec![root, child]);
    Ok(())
}

#[cfg(test)]
mod management {
    use super::*;
    use Change::*;

    #[test]
    fn moving_changes_only_the_edge_and_order() -> Result<()> {
        let mut db = Pages::open(Path::new(":memory:"))?;
        let a = db.create("a", None)?.id;
        let b = db.create("b", None)?.id;
        let child = db.create("child", Some(a))?.id;
        let leaf = db.create("leaf", Some(child))?.id;
        let initial = db.list()?.pages;
        for (parent, before) in [
            (Some(a), None),
            (Some(leaf), None),
            (None, Some(leaf)),
            (Some(99), None),
            (None, Some(a)),
        ] {
            assert!(
                db.change(Move {
                    id: a,
                    parent,
                    before
                })
                .is_err()
            );
            assert_eq!(db.list()?.pages, initial);
        }
        let change = Move {
            id: child,
            parent: None,
            before: Some(b),
        };
        db.change(change.clone())?;
        let tree = db.change(change)?.unwrap();
        assert_eq!(
            tree.pages
                .iter()
                .filter(|p| p.parent.is_none())
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            [a, child, b]
        );
        assert_eq!(
            tree.pages.iter().find(|p| p.id == leaf).unwrap().parent,
            Some(child)
        );
        Ok(())
    }

    #[test]
    fn stale_membership_preserves_tree_and_previous_undo() -> Result<()> {
        let mut db = Pages::open(Path::new(":memory:"))?;
        let root = db.create("root", None)?.id;
        let old = db.create("old", Some(root))?.id;
        db.change(Delete {
            id: old,
            expected: [old].into(),
        })?
        .unwrap();
        db.create("new", Some(root))?;
        let before = db.list()?;
        assert!(
            db.change(Delete {
                id: root,
                expected: [root, old].into()
            })?
            .is_none()
        );
        assert_eq!(db.list()?.pages, before.pages);
        assert_eq!(db.list()?.undo, Some(old));
        Ok(())
    }

    #[test]
    fn retry_restores_exactly_one_batch() -> Result<()> {
        let mut db = Pages::open(Path::new(":memory:"))?;
        let root = db.create("root", None)?;
        let child = db.create("child", Some(root.id))?;
        let leaf = db.create("leaf", Some(child.id))?;
        db.change(Delete {
            id: child.id,
            expected: [child.id, leaf.id].into(),
        })?;
        assert!(db.create("bad", Some(leaf.id)).is_err());
        assert!(db.save(&child).is_err());
        assert!(
            db.change(Move {
                id: root.id,
                parent: Some(child.id),
                before: None
            })
            .is_err()
        );
        let delete = Delete {
            id: root.id,
            expected: [root.id].into(),
        };
        db.change(delete.clone())?;
        assert!(db.change(delete)?.unwrap().pages.is_empty());
        assert!(db.change(Restore { id: child.id }).is_err());
        let restore = Restore { id: root.id };
        db.change(restore.clone())?;
        let tree = db.change(restore)?.unwrap();
        assert_eq!(tree.undo, Some(child.id));
        assert_eq!(tree.pages, vec![root.clone()]);
        let later = db.create("later", Some(root.id))?;
        let tree = db.change(Restore { id: child.id })?.unwrap();
        assert_eq!(tree.undo, None);
        assert_eq!(tree.pages, vec![root, child, leaf, later]);
        Ok(())
    }
}
