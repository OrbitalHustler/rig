use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

// user_version counts the applied prefix. Append new steps at the end.
type Migration = fn(&Connection, usize) -> rusqlite::Result<()>;
const MIGRATIONS: &[Migration] = &[
    |db, _| {
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS pages (
            id INTEGER PRIMARY KEY,
            token TEXT UNIQUE NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL DEFAULT ''
        ) STRICT;
        ALTER TABLE pages ADD COLUMN parent_id INTEGER REFERENCES pages(id)
            CHECK (parent_id IS NULL OR parent_id != id);",
        )
    },
    |db, _| {
        db.execute_batch(
            "ALTER TABLE pages ADD COLUMN position INTEGER NOT NULL DEFAULT 0;
        UPDATE pages SET position=id;
        ALTER TABLE pages ADD COLUMN deleted INTEGER;
        CREATE INDEX siblings ON pages(parent_id,position);",
        )
    },
    |db, _| {
        db.execute_batch("CREATE TABLE workspace (id INTEGER PRIMARY KEY CHECK(id=1), layout TEXT NOT NULL) STRICT;")
    },
    |db, _| {
        db.execute_batch(
            "ALTER TABLE pages ADD COLUMN folder TEXT;
        CREATE TABLE conversations (
            number INTEGER PRIMARY KEY,
            rig TEXT UNIQUE NOT NULL,
            page INTEGER NOT NULL REFERENCES pages(id),
            cwd TEXT NOT NULL,
            account TEXT NOT NULL,
            root TEXT NOT NULL,
            session TEXT,
            nonce TEXT UNIQUE,
            pin TEXT,
            CHECK (pin IS NULL OR nonce IS NOT NULL),
            CHECK (nonce IS NULL OR session IS NOT NULL),
            UNIQUE(root,session)
        ) STRICT;",
        )
    },
    |db, _| db.execute_batch("ALTER TABLE pages DROP COLUMN folder;"),
    |db, _| {
        db.execute_batch(
            "ALTER TABLE conversations RENAME TO legacy_conversations;
        CREATE TABLE conversations (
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
        ) STRICT;
        INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
            SELECT number,rig,page,cwd,account,root,session,nonce,pin FROM legacy_conversations;
        DROP TABLE legacy_conversations;",
        )
    },
    versioned_pages,
];
pub(crate) const LATEST: usize = MIGRATIONS.len();

fn version(db: &Connection) -> Result<usize> {
    let n = db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))? as usize;
    ensure!(n <= LATEST, "Unsupported schema {n}");
    Ok(n)
}

pub(crate) fn is_current(db: &Connection) -> Result<bool> {
    Ok(version(db)? == LATEST)
}

pub(crate) fn check_schema(db: &Connection) -> Result<()> {
    ensure!(is_current(db)?, "Profile upgrade required");
    Ok(())
}

pub(crate) fn check(db: &Connection) -> Result<()> {
    ensure!(
        db.query_one("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? == "ok",
        "Database check failed"
    );
    Ok(())
}

pub(crate) fn startup(db: &mut Connection) -> Result<()> {
    if is_current(db)? {
        return check(db);
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    migrate(&tx)?;
    check(&tx)?;
    tx.commit()?;
    Ok(())
}

fn migrate(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let start = version(tx)?;
    for (i, apply) in MIGRATIONS.iter().enumerate().skip(start) {
        apply(tx, start)?;
        tx.pragma_update(None, "user_version", (i + 1) as i64)?;
    }
    Ok(())
}

fn versioned_pages(db: &Connection, start: usize) -> rusqlite::Result<()> {
    // Older profiles may already contain the optional feature tables.
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_names (
            rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
            name TEXT NOT NULL
        ) STRICT;
        CREATE TABLE IF NOT EXISTS delegations (
            coordinator TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
            worker TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
            client TEXT NOT NULL,
            PRIMARY KEY(coordinator, worker)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS codex_imports (
            rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE
        ) STRICT;
        CREATE TABLE IF NOT EXISTS journal (
            rig TEXT NOT NULL REFERENCES conversations(rig),
            thread TEXT NOT NULL,
            start INTEGER NOT NULL,
            stop INTEGER NOT NULL,
            first_turn_id TEXT NOT NULL,
            last_turn_id TEXT NOT NULL,
            fingerprint TEXT NOT NULL,
            timestamp_ms INTEGER NOT NULL,
            body TEXT,
            PRIMARY KEY(rig,stop)
        ) STRICT;
        CREATE TABLE IF NOT EXISTS journal_pages (
            page INTEGER NOT NULL REFERENCES pages(id),
            rig TEXT NOT NULL,
            stop INTEGER NOT NULL,
            PRIMARY KEY(page,rig,stop),
            FOREIGN KEY(rig,stop) REFERENCES journal(rig,stop)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS journal_destinations ON journal_pages(rig,stop);
        CREATE TABLE IF NOT EXISTS journal_auto(
            rig TEXT PRIMARY KEY REFERENCES conversations(rig),
            binding TEXT NOT NULL,version TEXT NOT NULL,enabled INTEGER NOT NULL,
            attempt TEXT
        ) STRICT;",
    )?;

    // A restored older backup must not accept commands from its previous upgrade.
    let existing = start != 0
        || db.query_one("SELECT EXISTS(SELECT 1 FROM pages)", [], |r| {
            r.get::<_, bool>(0)
        })?;
    let (revision, topology) = if existing {
        let base: i64 = db.query_one("SELECT 2+(random() & 4503599627370495)", [], |r| r.get(0))?;
        (base, base)
    } else {
        (1, 0)
    };
    db.execute_batch(&format!(
        "ALTER TABLE pages ADD COLUMN revision INTEGER NOT NULL DEFAULT {revision}
            CHECK(revision BETWEEN 1 AND 9007199254740991);
        CREATE TABLE versions(id INTEGER PRIMARY KEY CHECK(id=1),
            sequence INTEGER NOT NULL CHECK(sequence<=9007199254740991),
            topology INTEGER NOT NULL CHECK(topology<=9007199254740991)) STRICT;
        INSERT INTO versions VALUES(1,0,{topology});
        CREATE TRIGGER page_insert AFTER INSERT ON pages BEGIN
           UPDATE versions SET sequence=sequence+1,topology=topology+1;
        END;
        CREATE TRIGGER page_move AFTER UPDATE OF parent_id,position,deleted ON pages BEGIN
           UPDATE versions SET sequence=sequence+1,topology=topology+1;
        END;
        CREATE TRIGGER page_edit AFTER UPDATE OF title,body ON pages
        WHEN old.title!=new.title OR old.body!=new.body BEGIN
           UPDATE pages SET revision=revision+1 WHERE id=new.id;
           UPDATE versions SET sequence=sequence+1;
        END;"
    ))?;
    for table in [
        "workspace",
        "conversations",
        "conversation_names",
        "delegations",
        "codex_imports",
        "journal",
        "journal_auto",
        "journal_pages",
    ] {
        for action in ["INSERT", "UPDATE", "DELETE"] {
            db.execute_batch(&format!(
                "CREATE TRIGGER track_{table}_{action}
                 AFTER {action} ON {table} BEGIN
                    UPDATE versions SET sequence=sequence+1;
                 END;"
            ))?;
        }
    }
    Ok(())
}

pub(crate) fn sequence(db: &Connection) -> Result<i64> {
    Ok(db.query_one("SELECT sequence FROM versions", [], |r| r.get(0))?)
}

pub(crate) fn topology(db: &Connection) -> Result<i64> {
    Ok(db.query_one("SELECT topology FROM versions", [], |r| r.get(0))?)
}

// Compare content, placement and Undo history independently of the revision.
#[derive(PartialEq)]
struct SavedPage {
    title: String,
    body: String,
    parent: Option<i64>,
    position: i64,
    deleted: Option<i64>,
}

fn snapshot(db: &Connection) -> Result<BTreeMap<i64, SavedPage>> {
    check(db)?;
    let fields = match version(db)? {
        0 => "NULL,id,NULL",
        1 => "parent_id,id,NULL",
        _ => "parent_id,position,deleted",
    };
    let mut query = db.prepare(&format!("SELECT id,title,body,{fields} FROM pages"))?;
    Ok(query
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                SavedPage {
                    title: row.get(1)?,
                    body: row.get(2)?,
                    parent: row.get(3)?,
                    position: row.get(4)?,
                    deleted: row.get(5)?,
                },
            ))
        })?
        .collect::<rusqlite::Result<_>>()?)
}

pub(crate) fn prepare_restore(current: &Path, copy: &Path) -> Result<Value> {
    let saved = Connection::open_with_flags(
        current,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let mut db = Connection::open_with_flags(
        copy,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    let tx = db.transaction()?;
    let now = snapshot(&saved)?;
    let mut old = snapshot(&tx)?;

    // Version 6 allocates max(id)+1. Skip abandoned IDs on the first insert
    // even if the old release creates that page. Both versions read it by
    // token. Preserve existing IDs, Undo, and the original backup unchanged.
    if let Some(&last) = now.keys().next_back()
        && Some(&last) > old.keys().next_back()
    {
        tx.execute_batch(&format!(
            "DROP TRIGGER IF EXISTS skip_restored_ids;
             CREATE TRIGGER skip_restored_ids AFTER INSERT ON pages
             WHEN new.id <= {last} BEGIN
                UPDATE pages SET id={last}+1 WHERE id=new.id;
             END;"
        ))?;
        check(&tx)?;
    }
    tx.commit()?;
    let mut added = Vec::new();
    let mut removed = Vec::new();
    let mut changed = Vec::new();
    for (id, page) in now {
        match old.remove(&id) {
            None => added.push(id),
            Some(mut before) => {
                if before.deleted.is_some() != page.deleted.is_some() {
                    if page.deleted.is_some() {
                        removed.push(id)
                    } else {
                        added.push(id)
                    }
                    // Visibility is reported separately. A reinstated page may
                    // also lose edits made before it was deleted.
                    before.deleted = page.deleted;
                }
                if before != page {
                    changed.push(id);
                }
            }
        }
    }
    removed.extend(old.into_keys());
    removed.sort_unstable();
    Ok(json!({"added":added,"changed":changed,"removed":removed}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn prior(db: &Connection, n: usize) -> Result<()> {
        for apply in &MIGRATIONS[..n] {
            apply(db, 0)?;
        }
        db.pragma_update(None, "user_version", n as i64)?;
        db.execute(
            "INSERT INTO pages(token,title,body) VALUES('t','old','exact')",
            [],
        )?;
        if n >= 4 {
            db.execute(
                "INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
 VALUES(11,'key',1,'cwd','name','root','thread','nonce','pin')",
                [],
            )?;
        }
        Ok(())
    }

    #[test]
    fn upgrades_preserve_rows_and_are_idempotent() -> Result<()> {
        for n in 1..=6 {
            let mut db = Connection::open_in_memory()?;
            prior(&db, n)?;
            startup(&mut db)?;
            let rev: i64 = db.query_one(
                "SELECT revision FROM pages WHERE title='old' AND body='exact'",
                [],
                |r| r.get(0),
            )?;
            assert!(rev > 1);
            if n >= 4 {
                db.query_one("SELECT 1 FROM conversations WHERE number=11 AND rig='key' AND page=1 AND cwd='cwd'
 AND account='name' AND root='root' AND session='thread' AND nonce='nonce' AND pin='pin' AND provider='claude'",[],|_|Ok(()))?;
            }
            db.execute("UPDATE pages SET body='later'", [])?;
            startup(&mut db)?;
            assert_eq!(sequence(&db)?, 1);
            assert_eq!(
                db.query_one("SELECT revision FROM pages", [], |r| r.get::<_, i64>(0))?,
                rev + 1
            );
        }
        Ok(())
    }

    #[test]
    fn disk_full_rolls_back_upgrade() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        prior(&db, 3)?;
        db.pragma_update(None, "max_page_count", 1)?;
        assert!(startup(&mut db).is_err());
        assert_eq!(version(&db)?, 3);
        assert!(!db.table_exists(None, "conversations")?);
        db.pragma_update(None, "max_page_count", 1000)?;
        startup(&mut db)
    }

    #[test]
    fn interrupted_migration() -> Result<()> {
        if let Some(file) = std::env::var_os("RIG_TEST_UPGRADE_FILE") {
            let mut db = Connection::open(file)?;
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            migrate(&tx)?;
            tx.cache_flush()?;
            std::process::exit(33);
        }
        for n in [0, 4, 6] {
            let temp = tempfile::tempdir()?;
            let file = temp.path().join("pages.sqlite");
            let db = Connection::open(&file)?;
            if n > 0 {
                prior(&db, n)?;
            }
            drop(db);
            let status = Command::new(std::env::current_exe()?)
                .env_clear()
                .env("RIG_TEST_UPGRADE_FILE", &file)
                .args(["--exact", "versions::tests::interrupted_migration"])
                .status()?;
            assert_eq!(status.code(), Some(33));
            assert!(temp.path().join("pages.sqlite-journal").exists());
            let pages = crate::pages::Pages::open(&file)?;
            check_schema(&pages.0)?;
            assert_eq!(pages.list()?.pages.len(), usize::from(n > 0));
        }
        Ok(())
    }

    #[test]
    fn comparison_ignores_revision_and_reports_order_and_deletion() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let current = temp.path().join("current");
        let backup = temp.path().join("backup");
        let mut db = Connection::open(&current)?;
        startup(&mut db)?;
        db.execute_batch(
            "INSERT INTO pages(token) VALUES('a'),('b'),('c'),('d'),('e'),('f'),('g');
             UPDATE pages SET deleted=1 WHERE id=2;
             UPDATE pages SET deleted=2 WHERE id=6;
             UPDATE pages SET deleted=3 WHERE id=7;",
        )?;
        std::fs::copy(&current, &backup)?;
        db.execute_batch(
            "UPDATE pages SET deleted=NULL WHERE id=2;
 UPDATE pages SET body='recoverable edit',deleted=1 WHERE id=3;
 UPDATE pages SET deleted=3 WHERE id=6;
 UPDATE pages SET deleted=2 WHERE id=7;
 UPDATE pages SET position=8 WHERE id=4;
 UPDATE pages SET parent_id=1 WHERE id=5;
 UPDATE pages SET body='temp' WHERE id=1;
 UPDATE pages SET body='' WHERE id=1;",
        )?;
        assert_eq!(
            prepare_restore(&current, &backup)?,
            json!({"added":[2],"changed":[3,4,5,6,7],"removed":[3]})
        );
        db.pragma_update(None, "user_version", 8)?;
        assert!(prepare_restore(&current, &backup).is_err());
        assert!(startup(&mut db).is_err());
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?,
            8
        );
        Ok(())
    }
}
