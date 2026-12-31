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
            track(db, table)?;
        }
        Ok(())
    }),
    (8, |db, _| {
        db.execute_batch(include_str!("migrations/8.sql"))?;
        db.query_one(
            "SELECT 1 WHERE NOT EXISTS (SELECT rig,page FROM conversations EXCEPT SELECT rig,node FROM links)
              AND NOT EXISTS (SELECT rig,node FROM links EXCEPT SELECT rig,page FROM conversations)",
            [], |_| Ok(()),
        )?;
        db.execute_batch("ALTER TABLE conversations DROP COLUMN page")?;
        track(db, "links")
    }),
    (9, |db, _| {
        db.execute_batch(include_str!("migrations/9.sql"))
    }),
    (10, |db, _| {
        db.execute_batch(include_str!("migrations/10.sql"))
    }),
    (11, |db, _| {
        db.execute_batch(include_str!("migrations/11.sql"))
    }),
    (12, |db, _| {
        db.execute_batch(include_str!("migrations/12.sql"))
    }),
    (13, |db, _| {
        db.execute_batch(include_str!("migrations/13.sql"))
    }),
    (14, |db, _| {
        db.execute_batch(include_str!("migrations/14.sql"))
    }),
    (15, |db, _| {
        db.execute_batch(include_str!("migrations/15.sql"))
    }),
    (16, |db, _| {
        db.execute_batch(include_str!("migrations/16.sql"))?;
        track_on(db, "links", "UPDATE OF node,rig,ended")
    }),
    (17, |db, _| {
        db.execute_batch(include_str!("migrations/17.sql"))
    }),
    (18, |db, _| {
        db.execute_batch(include_str!("migrations/18.sql"))
    }),
    (19, |db, _| {
        db.execute_batch(include_str!("migrations/19.sql"))
    }),
    (20, |db, _| {
        db.execute_batch(include_str!("migrations/20.sql"))
    }),
    (21, |db, _| {
        db.execute_batch(include_str!("migrations/21.sql"))
    }),
    (22, |db, _| {
        db.execute_batch(include_str!("migrations/22.sql"))
    }),
    (23, |db, _| {
        db.execute_batch(include_str!("migrations/23.sql"))?;
        track(db, "app_releases")?;
        track(db, "app_instances")?;
        track(db, "app_requests")
    }),
    (24, |db, _| {
        db.execute_batch(include_str!("migrations/24.sql"))?;
        track(db, "node_status")
    }),
    (25, |db, _| {
        db.execute_batch(include_str!("migrations/25.sql"))?;
        for table in [
            "conversation_home",
            "main_chat",
            "node_title_lock",
            "chat_title_lock",
            "node_observation",
            "chat_proposal",
            "node_review",
        ] {
            track(db, table)?;
        }
        track(db, "node_input")
    }),
    (26, |db, _| {
        db.execute_batch(include_str!("migrations/26.sql"))?;
        track(db, "document_events")
    }),
    (27, |db, _| {
        db.execute_batch(include_str!("migrations/27.sql"))
    }),
];

fn track(db: &Connection, table: &str) -> rusqlite::Result<()> {
    track_on(db, table, "UPDATE")
}

fn track_on(db: &Connection, table: &str, update: &str) -> rusqlite::Result<()> {
    for action in ["INSERT", update, "DELETE"] {
        let event = action.split_whitespace().next().unwrap();
        db.execute_batch(&format!(
            "CREATE TRIGGER track_{table}_{event}
             AFTER {action} ON {table} BEGIN
                UPDATE versions SET sequence=sequence+1;
             END;"
        ))?;
    }
    Ok(())
}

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

// One switch from the old file-based executor. Its queued claims cannot
// send again. Leave all its files in place and never import them.
fn check_previous_waits(dir: &Path) -> Result<()> {
    use std::{
        fs,
        time::{SystemTime, UNIX_EPOCH},
    };
    let db =
        Connection::open_with_flags(dir.join("pages.sqlite"), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    let schema = db.pragma_query_value(None, "user_version", |r| r.get::<_, u32>(0))?;
    if !matches!(schema, 11 | 12) {
        return Ok(());
    }
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(suffix) = name.to_str().and_then(|s| s.strip_prefix(".wait-")) else {
            continue;
        };
        if !suffix.ends_with(".json") {
            continue;
        }
        let wait: Value = serde_json::from_reader(fs::File::open(entry.path())?)?;
        if wait["state"] == "pending" && u128::from(wait["deadlineMs"].as_u64().unwrap_or(0)) > now
        {
            ensure!(
                dir.join(format!(".wake-{suffix}")).try_exists()?,
                "An earlier Rig wait could still send. Let it finish or expire before deploying."
            );
        }
    }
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
    check_previous_waits(&profile.path)?;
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
    ensure!(
        !tx.prepare("PRAGMA foreign_key_check")?.exists([])?,
        "Database references missing after migration"
    );
    check(&tx)?;
    tx.commit()?;
    Ok(())
}

fn apply_schema(tx: &rusqlite::Transaction<'_>, steps: &[(usize, Migration)]) -> Result<usize> {
    let start = version(tx)?;
    for &(target, apply) in steps {
        if target > start {
            apply(tx, start != 0)?;
            tx.pragma_update(None, "user_version", target as i64)?;
        }
    }
    Ok(start)
}

fn migrate(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    // Import uses Act's current conversation reader, so finish the schema first.
    if apply_schema(tx, MIGRATIONS)? < 11 {
        crate::conversations::codex::act::legacy::import(tx)?;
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
    let before = version(&saved)?;
    let after = version(&tx)?;
    let mut count = 0_i64;
    if before >= 27 && after < 27 {
        count += saved.query_one(
            "SELECT count(*) FROM conversation_note WHERE body!=''",
            [],
            |r| r.get::<_, i64>(0),
        )?;
    }
    if before >= 21 && after < 21 {
        count += saved.query_one("SELECT count(*) FROM node_draft", [], |r| {
            r.get::<_, i64>(0)
        })?;
    }
    if before >= 11 && after < 11 {
        count += saved.query_one(
            "SELECT (SELECT count(*) FROM draft WHERE text!='')+
            (SELECT count(*) FROM attempt WHERE evidence!='read' AND removal IS NOT 'deleted')",
            [],
            |r| r.get::<_, i64>(0),
        )?;
    }
    if count > 0 {
        eprintln!(
            "The older Rig cannot show {count} drafts or unresolved deliveries. Recover their text first. The current backup is {}.",
            current.display()
        );
        // Older launchers run this bounded inspection before their own
        // interactive RESTORE confirmation. Never wait for stdin here.
        ensure!(
            std::env::var("RIG_RECOVERED").as_deref() == Ok("YES"),
            "Restore cancelled. After recovering these words, run RIG_RECOVERED=YES rig-deploy rollback."
        );
    }
    let now = snapshot(&saved)?;
    let mut old = snapshot(&tx)?;

    // The launcher copies the paired archive to this fresh location before
    // selecting the staged database. The live and archived trees stay intact.
    if after >= 23 {
        ensure!(
            tx.execute(
                "UPDATE app_catalog SET generation=lower(hex(randomblob(16)))",
                []
            )? == 1,
            "Missing app catalog"
        );
    }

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
pub(crate) fn through(db: &Connection, target: usize) -> Result<()> {
    let end = MIGRATIONS.iter().position(|(v, _)| *v == target).unwrap();
    let tx = db.unchecked_transaction()?;
    apply_schema(&tx, &MIGRATIONS[..=end])?;
    assert_eq!(version(&tx)?, target);
    tx.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    #[test]
    #[ignore = "called by tests/schema.py"]
    fn export_fixture() -> Result<()> {
        let file = std::env::var("RIG_FIXTURE_FILE")?;
        let target = std::env::var("RIG_FIXTURE_VERSION")?.parse()?;
        std::fs::File::create_new(&file)?;
        through(&Connection::open(file)?, target)
    }

    #[test]
    fn switch_only_blocks_waits_that_could_still_send() -> Result<()> {
        let profile = tempfile::tempdir()?;
        let dir = profile.path();
        let db = Connection::open(dir.join("pages.sqlite"))?;
        through(&db, 11)?;
        let wait = dir.join(".wait-worker-task.json");
        for (state, deadline, clear) in [
            ("queued", u64::MAX, true),
            ("pending", 0, true),
            ("pending", u64::MAX, false),
        ] {
            let old = json!({"state":state,"deadlineMs":deadline});
            std::fs::write(&wait, old.to_string())?;
            assert_eq!(check_previous_waits(dir).is_ok(), clear);
        }
        let claim = dir.join(".wake-worker-task.json");
        std::fs::write(&claim, "{}")?;
        check_previous_waits(dir)?;
        std::fs::remove_file(claim)?;
        through(&db, 12)?;
        assert!(check_previous_waits(dir).is_err());
        through(&db, 13)?;
        check_previous_waits(dir)
    }

    fn baseline(db: &Connection) -> Result<()> {
        through(db, 6)?;
        db.execute_batch(
            "INSERT INTO pages(token,title,body) VALUES('t','old','exact');
             INSERT INTO conversations(number,rig,page,cwd,account,root,session,nonce,pin)
             VALUES(11,'key',1,'cwd','name','root','thread','nonce','pin');",
        )?;
        Ok(())
    }

    #[test]
    fn hidden_links_migrate_without_moving_pages() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        baseline(&db)?;
        through(&db, 7)?;
        db.execute_batch("UPDATE pages SET deleted=1;
            INSERT INTO pages(token) VALUES('other');
            INSERT INTO conversations(rig,page,cwd,account,root) VALUES('pending',1,'nodes/1','Demo','root');
            INSERT INTO conversation_names VALUES('key','kept')")?;
        let before = (sequence(&db)?, topology(&db)?);
        startup(&mut db)?;
        assert_eq!(sequence(&db)?, before.0);
        assert_eq!(
            db.query_one("SELECT count(*) FROM links WHERE node=1", [], |r| r
                .get::<_, i64>(0))?,
            2
        );
        db.query_one(
            "SELECT 1 FROM conversation_names WHERE rig='key' AND name='kept'",
            [],
            |_| Ok(()),
        )?;
        db.execute_batch(
            "INSERT INTO links(rig,node) VALUES('key',2);
            UPDATE links SET node=2 WHERE rig='pending';
            DELETE FROM conversations WHERE rig='pending'",
        )?;
        assert!(
            !db.prepare("SELECT 1 FROM links WHERE rig='pending'")?
                .exists([])?
        );
        // The two link edits and deletion of the pending chat, its link and its home.
        assert!(
            !db.prepare("SELECT 1 FROM conversation_home WHERE rig='pending'")?
                .exists([])?
        );
        assert_eq!((sequence(&db)?, topology(&db)?), (before.0 + 5, before.1));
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
            "SELECT 1 FROM conversations JOIN links USING(rig) WHERE number=11 AND rig='key' AND node=1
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
    fn waits_start_empty_without_touching_act_or_delegations() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        baseline(&db)?;
        through(&db, 12)?;
        db.execute_batch(
            "INSERT INTO frame VALUES(1,'{}');
             INSERT INTO delegations VALUES('key','key','past');
             INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
             VALUES('existing','key','{}','{}','{}',1,'unknown');",
        )?;
        let original = sequence(&db)?;
        startup(&mut db)?;
        startup(&mut db)?;
        assert_eq!(sequence(&db)?, original);
        db.query_one(
            "SELECT 1 FROM team_control WHERE paused=0
             AND (SELECT layout FROM frame WHERE id=1)='{}'
             AND NOT EXISTS(SELECT 1 FROM team_wait)
             AND NOT EXISTS(SELECT 1 FROM team_stop)
             AND NOT EXISTS(SELECT 1 FROM team_request)
             AND NOT EXISTS(SELECT 1 FROM team_pause)
             AND (SELECT client FROM delegations)='past'
             AND (SELECT count(*) FROM attempt)=1
             AND (SELECT evidence FROM attempt WHERE client='existing')='unknown'",
            [],
            |_| Ok(()),
        )?;
        Ok(())
    }

    #[test]
    fn history_starts_with_every_v8_page_including_blank_and_hidden() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        baseline(&db)?;
        through(&db, 8)?;
        for i in 2..=73 {
            db.execute(
                "INSERT INTO pages(token,title,body,revision,deleted)
                 VALUES(?1,?2,?3,?4,CASE WHEN ?4%3=0 THEN ?4 END)",
                rusqlite::params![
                    i.to_string(),
                    format!("Page {i}"),
                    if i % 2 == 0 { "" } else { "π\r\n " },
                    i
                ],
            )?;
        }
        let before = sequence(&db)?;
        db.execute_batch(
            "CREATE TEMP TABLE original AS SELECT id,title,body,revision,deleted FROM pages",
        )?;
        startup(&mut db)?;
        assert_eq!(sequence(&db)?, before);
        assert_eq!(db.query_one(
            "SELECT count(*) FROM original o JOIN pages p USING(id) JOIN page_history h ON h.page=o.id
             WHERE p.deleted IS o.deleted AND h.title=o.title AND h.body=o.body AND h.revision=o.revision
               AND h.author='Unknown' AND h.edited IS NULL AND h.operation='baseline'",
            [],|r|r.get::<_,i64>(0))?,73);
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
    fn remote_upgrade_preserves_living_document_events() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        through(&db, 26)?;
        db.execute_batch(
            "INSERT INTO pages(id,token) VALUES(1,'document');
             INSERT INTO document_events VALUES(1,1,123,'{}');",
        )?;
        startup(&mut db)?;
        check_schema(&db)?;
        assert_eq!(
            db.query_one(
                "SELECT event FROM document_events WHERE node=1 AND position=1",
                [],
                |r| r.get::<_, String>(0)
            )?,
            "{}"
        );
        for table in ["conversation_note", "page_receipt"] {
            assert!(db.table_exists(None, table)?);
        }
        Ok(())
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
        let prior = MIGRATIONS.iter().map(|&(v, _)| v).filter(|&v| v < LATEST);
        for n in std::iter::once(0).chain(prior) {
            let temp = tempfile::tempdir()?;
            let file = temp.path().join("pages.sqlite");
            let db = Connection::open(&file)?;
            if n > 0 {
                baseline(&db)?;
                through(&db, n)?;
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
        db.pragma_update(None, "user_version", (LATEST + 1) as i64)?;
        assert!(prepare_restore(&current, &backup).is_err());
        assert!(startup(&mut db).is_err());
        assert_eq!(
            db.pragma_query_value(None, "user_version", |r| r.get::<_, i64>(0))?,
            (LATEST + 1) as i64
        );
        Ok(())
    }
}
