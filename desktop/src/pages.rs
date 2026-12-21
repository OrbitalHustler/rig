use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeSet, path::Path, time::Duration};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Page {
    id: i64,
    parent: Option<i64>,
    title: String,
    body: String,
}

impl Page {
    pub(crate) fn invalid_title(&self) -> bool {
        self.title.contains(['\r', '\n'])
    }
    pub(crate) fn parent(&self) -> Option<i64> {
        self.parent
    }
}

fn page(row: &Row<'_>) -> rusqlite::Result<Page> {
    Ok(Page {
        id: row.get(0)?,
        title: row.get(1)?,
        body: row.get(2)?,
        parent: row.get(3)?,
    })
}

#[derive(Serialize, Deserialize)]
pub struct Tree {
    pub(crate) pages: Vec<Page>,
    undo: Option<i64>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Change {
    Move {
        roots: Vec<i64>,
        parent: Option<i64>,
        before: Option<i64>,
    },
    Delete {
        roots: Vec<i64>,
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
    pub(crate) fn current(path: &Path) -> Result<Self> {
        let db = Connection::open_with_flags(
            crate::profile::database(path)?,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .context("Cannot open profile")?;
        db.busy_timeout(std::time::Duration::from_secs(1))?;
        db.pragma_update(None, "foreign_keys", true)?;
        crate::conversations::check_schema(&db)?;
        Ok(Self(db))
    }

    pub fn open(path: &Path) -> Result<Self> {
        Self::initialize(Connection::open_with_flags(
            crate::profile::database(path)?,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?)
    }
    fn initialize(mut db: Connection) -> Result<Self> {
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
            Change::Move {
                roots,
                parent,
                before,
            } => move_pages(&tx, &roots, parent, before)?,
            Change::Delete { roots, expected } => {
                if !delete_pages(&tx, &roots, &expected)? {
                    tx.rollback()?;
                    return Ok(None);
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
        // A waiting insert must check the parent after acquiring the writer lock.
        self.0.execute(
            "INSERT INTO pages(token, parent_id, position)
             SELECT ?1, ?2, (SELECT coalesce(max(position),0)+1 FROM pages WHERE parent_id IS ?2)
             WHERE ?2 IS NULL OR EXISTS(SELECT 1 FROM pages WHERE id=?2 AND deleted IS NULL)
             ON CONFLICT(token) DO NOTHING",
            params![token, parent],
        )?;
        Ok(self.0.query_row(
            "SELECT id, title, body, parent_id FROM pages WHERE token = ? AND parent_id IS ? AND deleted IS NULL",
            params![token, parent],
            page,
        )?)
    }

    pub fn save(&mut self, draft: &Page) -> Result<()> {
        ensure!(!draft.invalid_title(), "invalid title");
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        let equal: bool = tx.query_one(
            "SELECT title=? AND body=? FROM pages WHERE id=? AND deleted IS NULL",
            params![draft.title, draft.body, draft.id],
            |row| row.get(0),
        )?;
        if !equal {
            let changed = tx.execute(
                "UPDATE pages SET title = ?, body = ? WHERE id = ? AND deleted IS NULL",
                params![draft.title, draft.body, draft.id],
            )?;
            ensure!(changed == 1, "unknown page");
        }
        tx.commit()?;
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
    // Use one deterministic root to identify and focus a restored group.
    Ok(db
        .query_row(
            "SELECT p.id FROM pages p LEFT JOIN pages parent ON parent.id=p.parent_id
             WHERE p.deleted=(SELECT max(deleted) FROM pages) AND parent.deleted IS NOT p.deleted ORDER BY p.id LIMIT 1",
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

fn delete_pages(db: &Connection, roots: &[i64], expected: &BTreeSet<i64>) -> Result<bool> {
    ensure!(!roots.is_empty(), "missing roots");
    let requested = roots.iter().copied().collect::<BTreeSet<_>>();
    if !requested.is_subset(expected) {
        return Ok(false);
    }
    if !visible(db, roots[0])? {
        // Lost acknowledgment. Only the same latest group can be a replay.
        let mut query = db.prepare(
            "SELECT id, parent_id FROM pages WHERE deleted=(SELECT max(deleted) FROM pages)",
        )?;
        let mut members = BTreeSet::new();
        let mut group_roots = BTreeSet::new();
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let id = row.get(0)?;
            members.insert(id);
            if row
                .get::<_, Option<i64>>(1)?
                .is_none_or(|parent| !expected.contains(&parent))
            {
                group_roots.insert(id);
            }
        }
        return Ok(members == *expected && group_roots == requested);
    }
    let affected = db
        .prepare(
            "WITH RECURSIVE branch(id) AS (
            SELECT id FROM pages WHERE id IN (SELECT value FROM json_each(?1)) AND deleted IS NULL
            UNION
            SELECT p.id FROM pages p JOIN branch b ON p.parent_id=b.id WHERE p.deleted IS NULL
        ) UPDATE pages SET deleted=(SELECT coalesce(max(deleted),0)+1 FROM pages)
          WHERE id IN branch RETURNING id",
        )?
        .query_map([serde_json::to_string(roots)?], |row| row.get(0))?
        .collect::<rusqlite::Result<BTreeSet<i64>>>()?;
    Ok(affected == *expected)
}

fn move_pages(
    db: &Connection,
    roots: &[i64],
    parent: Option<i64>,
    before: Option<i64>,
) -> Result<()> {
    let moving = roots.iter().copied().collect::<BTreeSet<_>>();
    ensure!(
        !roots.is_empty() && moving.len() == roots.len(),
        "invalid move roots"
    );
    if let Some(parent) = parent {
        ensure!(visible(db, parent)?, "missing parent");
    }
    // Neither the destination nor another root may be inside a moved branch.
    let valid: bool = db.query_row(
        "WITH RECURSIVE moving(id) AS (SELECT value FROM json_each(?1)),
        ancestors(id) AS (
            SELECT parent_id FROM pages WHERE id IN moving
            UNION SELECT ?2
            UNION SELECT p.parent_id FROM pages p JOIN ancestors a ON p.id=a.id
        ) SELECT (SELECT count(*) FROM pages WHERE id IN moving AND deleted IS NULL)=(SELECT count(*) FROM moving)
             AND NOT EXISTS(SELECT 1 FROM ancestors WHERE id IN moving)",
        params![serde_json::to_string(roots)?, parent], |row| row.get(0))?;
    ensure!(valid, "missing or nested move target");
    // Keep deleted siblings in order so undo can restore them in place.
    let mut query = db.prepare("SELECT id FROM pages WHERE parent_id IS ? ORDER BY position,id")?;
    let mut siblings = query
        .query_map([parent], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    siblings.retain(|id| !moving.contains(id));
    let index = if let Some(anchor) = before {
        ensure!(visible(db, anchor)?, "missing anchor");
        siblings
            .iter()
            .position(|p| *p == anchor)
            .context("invalid sibling")?
    } else {
        siblings.len()
    };
    siblings.splice(index..index, roots.iter().copied());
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
    let mut pages = Pages::initialize(Connection::open_in_memory()?)?;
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
    let mut pages = Pages::initialize(Connection::open_in_memory()?)?;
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
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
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
                    roots: vec![a],
                    parent,
                    before
                })
                .is_err()
            );
            assert_eq!(db.list()?.pages, initial);
        }
        let change = Move {
            roots: vec![child],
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
    fn batch_replay_preserves_order_and_older_undo() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let leaf = db.create("leaf", None)?.id;
        let a = db.create("a", None)?.id;
        let b = db.create("b", None)?.id;
        let dest = db.create("dest", None)?.id;
        let old = db.create("old", Some(a))?.id;
        db.change(Delete {
            roots: vec![old],
            expected: [old].into(),
        })?;
        db.change(Move {
            roots: vec![leaf],
            parent: Some(a),
            before: None,
        })?;
        let before = db.list()?.pages;
        for (roots, parent) in [
            (vec![b, a], leaf),
            (vec![a, leaf], dest),
            (vec![a, 99], dest),
            (vec![b, b], dest),
        ] {
            assert!(
                db.change(Move {
                    roots,
                    parent: Some(parent),
                    before: None
                })
                .is_err()
            );
            assert_eq!(db.list()?.pages, before);
        }
        let movement = Move {
            roots: vec![a, b],
            parent: Some(dest),
            before: None,
        };
        db.change(movement.clone())?;
        let late = db.create("late", Some(dest))?.id;
        let moved = db.change(movement.clone())?.unwrap().pages;
        assert_eq!(
            moved
                .iter()
                .filter(|p| p.parent == Some(dest))
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            [late, a, b]
        );
        assert_eq!(db.change(movement)?.unwrap().pages, moved);
        let wrong = Delete {
            roots: vec![a, b],
            expected: [a, b, dest].into(),
        };
        assert!(db.change(wrong.clone())?.is_none());
        assert_eq!(db.list()?.pages, moved);
        let deletion = Delete {
            roots: vec![a, b],
            expected: [a, b, leaf].into(),
        };
        db.change(deletion.clone())?;
        assert!(db.change(wrong)?.is_none());
        assert_eq!(db.change(deletion)?.unwrap().undo, Some(a));
        let restore = Restore { id: a };
        db.change(restore.clone())?;
        let tree = db.change(restore)?.unwrap();
        assert_eq!(tree.pages, moved);
        assert_eq!(tree.undo, Some(old));
        Ok(())
    }

    #[test]
    fn stale_membership_preserves_tree_and_previous_undo() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let root = db.create("root", None)?.id;
        let old = db.create("old", Some(root))?.id;
        db.change(Delete {
            roots: vec![old],
            expected: [old].into(),
        })?
        .unwrap();
        db.create("new", Some(root))?;
        let before = db.list()?;
        assert!(
            db.change(Delete {
                roots: vec![root],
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
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let root = db.create("root", None)?;
        let child = db.create("child", Some(root.id))?;
        let leaf = db.create("leaf", Some(child.id))?;
        db.change(Delete {
            roots: vec![child.id],
            expected: [child.id, leaf.id].into(),
        })?;
        assert!(db.create("bad", Some(leaf.id)).is_err());
        assert!(db.save(&child).is_err());
        assert!(
            db.change(Move {
                roots: vec![root.id],
                parent: Some(child.id),
                before: None
            })
            .is_err()
        );
        let delete = Delete {
            roots: vec![root.id],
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
