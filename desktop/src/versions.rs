use anyhow::{Result, ensure};
use rusqlite::{Connection, OpenFlags, TransactionBehavior};
use serde_json::{Value, json};
use std::{collections::BTreeMap, path::Path};

// Version 6 is the install baseline. Only the suffix after user_version runs.
type Migration = fn(&Connection, bool) -> rusqlite::Result<()>;
const MIGRATIONS: &[(usize, Migration)] = &[
    (6, |db, _| {
        db.execute_batch(include_str!("migrations/6.sql"))
    }),
    (7, |db, upgrading| {
        // A restored backup must reject commands from an earlier upgrade.
        let (revision, topology) = if upgrading {
            let base: i64 =
                db.query_one("SELECT 2+(random() & 4503599627370495)", [], |r| r.get(0))?;
            (base, base)
        } else {
            (1, 0)
        };
        db.execute_batch(&format!(
            include_str!("migrations/7.sql"),
            revision = revision,
            topology = topology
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
    }),
];
pub(crate) const LATEST: usize = MIGRATIONS.last().unwrap().0;

fn version(db: &Connection) -> Result<usize> {
    let n = db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))? as usize;
    ensure!(
        n == 0 || MIGRATIONS.iter().any(|(v, _)| *v == n),
        "Unsupported schema {n}"
    );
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

// Called only with the profile drained and locked. Recover a private pair
// first. A failed rollback must leave both originals available to SQLite.
pub(crate) fn recover(dir: &Path) -> Result<()> {
    use std::fs;
    let journal = dir.join("pages.sqlite-journal");
    if !journal.try_exists()? {
        return Ok(());
    }
    crate::profile::database_metadata(&journal)?;
    fs::File::options().read(true).write(true).open(&journal)?;
    let path = dir.join("pages.sqlite");
    let private = tempfile::tempdir()?;
    let copy = private.path().join("pages.sqlite");
    fs::copy(&path, &copy)?;
    fs::copy(&journal, private.path().join("pages.sqlite-journal"))?;
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    let scratch = Connection::open_with_flags(copy, flags)?;
    ensure!(
        scratch.query_one("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))? == "ok",
        "Interrupted database failed integrity check"
    );
    // Reading page one lets SQLite roll back without running migrations.
    Connection::open_with_flags(path, flags)?
        .pragma_query_value(None, "user_version", |_| Ok(()))?;
    Ok(())
}

// rig-deploy lends its exclusive directory lock and an empty output file.
// A snapshot is byte-for-byte, including when the target is an older schema.
pub(crate) fn backup() -> Result<()> {
    use std::{fs, io, os::fd::AsFd};
    let lock = fs::File::from(io::stdin().as_fd().try_clone_to_owned()?);
    lock.try_lock()?;
    let profile = crate::transport::Profile::open(&fs::read_link("/proc/self/fd/0")?)?;
    recover(&profile.path)?;
    let mut source = fs::File::open(profile.path.join("pages.sqlite"))?;
    io::copy(&mut source, &mut io::stdout().lock())?;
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
    for &(target, apply) in MIGRATIONS {
        if target > start {
            apply(tx, start != 0)?;
            tx.pragma_update(None, "user_version", target as i64)?;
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
    ensure!(version(db)? != 0, "Expected an initialized profile");
    let mut query = db.prepare("SELECT id,title,body,parent_id,position,deleted FROM pages")?;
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

    fn baseline(db: &Connection) -> Result<()> {
        let (version, create) = MIGRATIONS[0];
        create(db, false)?;
        db.pragma_update(None, "user_version", version as i64)?;
        db.execute_batch(
            "INSERT INTO pages(token,title,body) VALUES('t','old','exact');
             INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
             VALUES(11,'key',1,'cwd','name','root','thread','nonce','pin');",
        )?;
        Ok(())
    }

    #[test]
    fn upgrade_preserves_rows_and_is_idempotent() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        baseline(&db)?;
        startup(&mut db)?;
        let rev: i64 = db.query_one(
            "SELECT revision FROM pages WHERE title='old' AND body='exact'",
            [],
            |r| r.get(0),
        )?;
        assert!(rev > 1);
        db.query_one(
            "SELECT 1 FROM conversations WHERE number=11 AND rig='key' AND page=1
             AND cwd='cwd' AND account='name' AND root='root' AND session='thread'
             AND nonce='nonce' AND pin='pin' AND provider='claude'",
            [],
            |_| Ok(()),
        )?;
        db.execute("UPDATE pages SET body='later'", [])?;
        startup(&mut db)?;
        assert_eq!(sequence(&db)?, 1);
        assert_eq!(
            db.query_one("SELECT revision FROM pages", [], |r| r.get::<_, i64>(0))?,
            rev + 1
        );
        Ok(())
    }

    #[test]
    fn disk_full_rolls_back_upgrade() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        baseline(&db)?;
        db.pragma_update(None, "max_page_count", 1)?;
        assert!(startup(&mut db).is_err());
        assert_eq!(version(&db)?, 6);
        assert!(!db.table_exists(None, "conversation_names")?);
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
        for n in [0, 6] {
            let temp = tempfile::tempdir()?;
            let file = temp.path().join("pages.sqlite");
            let db = Connection::open(&file)?;
            if n > 0 {
                baseline(&db)?;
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
