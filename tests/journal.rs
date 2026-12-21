use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    io::Write,
    os::{
        linux::net::SocketAddrExt,
        unix::net::{SocketAddr, UnixListener},
    },
    path::Path,
    process::{Command, Output, Stdio},
};

const RIG: &str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const THREAD: &str = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const OTHER: &str = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const TURNS: [&str; 7] = ["001", "native/β", "end-A", " 004 ", "X:5", "end-B", "later"];
const TEXT: &str = "# Decision\r\n**Keep** λ\n";

fn run(path: &Path, request: Value) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_rig-core"))
        .arg("bridge")
        .env_clear()
        .arg(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    writeln!(child.stdin.take().unwrap(), "{request}").unwrap();
    child.wait_with_output().unwrap()
}

fn send(path: &Path, request: Value) -> Value {
    let output = run(path, request);
    assert!(output.status.success(), "{output:?}");
    let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(reply["id"], 1);
    reply
}

fn list(rig: &str) -> Value {
    json!({"id":1,"op":"journal","rig":rig})
}

fn status(path: &Path, rig: &str) -> Value {
    send(
        path,
        json!({"id":1,"op":"journalAuto","action":"status","rig":rig}),
    )["value"]
        .clone()
}

fn claim(path: &Path, rig: &str, expected: i64) -> (UnixListener, String) {
    let version = &status(path, rig)["version"];
    let attempt = rig_pages::uuid().unwrap();
    let addr = SocketAddr::from_abstract_name(format!("rig-review-{attempt}")).unwrap();
    let owner = UnixListener::bind_addr(&addr).unwrap();
    let reply = send(
        path,
        json!({"id":1,"op":"journalAuto","action":"claim","rig":rig,
        "manual":true,"expected":expected,"version":version,"attempt":attempt}),
    );
    assert_eq!(reply["value"]["attempt"], attempt);
    (owner, attempt)
}

fn commit(attempt: &str, expected: i64, from: i64, to: i64, body: Option<&str>) -> Value {
    json!({"id":1,"op":"journalCommit","attempt":attempt,"rig":RIG,"threadId":THREAD,
        "firstTurnId":TURNS[from as usize],"lastTurnId":TURNS[to as usize - 1],
        "expected":expected,"from":from,"to":to,"fingerprint":" opaque λ ","body":body})
}

fn setup(path: &Path) -> Connection {
    send(path, json!({"id":1,"op":"create","token":"page"}));
    let db = Connection::open(path).unwrap();
    db.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
        VALUES(?,1,'nodes/1','Local','missing',?,'codex')",
        [RIG, THREAD],
    )
    .unwrap();
    db
}

#[test]
fn unavailable_owner_cannot_be_bypassed_by_manual_storage() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    let (_owner, attempt) = claim(path, RIG, 0);
    let lock = std::fs::File::open(dir.path()).unwrap();
    lock.lock().unwrap();
    let entry = commit(&attempt, 0, 0, 1, Some(TEXT));
    assert_eq!(send(path, list(RIG))["error"], true);
    assert_eq!(send(path, entry.clone())["error"], true);
    assert!(!db.table_exists(None, "journal").unwrap());
    drop(lock);
    assert_eq!(send(path, entry)["value"]["published"], 1);
}

#[test]
fn quiet_coverage_survives_restart_and_competing_writers() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    assert_eq!(
        send(path, list(RIG))["value"],
        json!({"rig":RIG,"threadId":THREAD,"observed":0,"published":0,"entries":[]})
    );
    assert!(!db.table_exists(None, "journal").unwrap());
    let failed = json!({"id":1,"error":true,"outcome":"unknown"});
    for (expected, from, to, body, published) in [
        (0, 0, 1, None, 0),
        (1, 0, 2, None, 0),
        (2, 0, 3, Some(TEXT), 3),
        (3, 3, 4, None, 3),
        (4, 3, 5, None, 3),
    ] {
        let (_owner, attempt) = claim(path, RIG, expected);
        if expected == 0 {
            let mut omitted = commit(&attempt, 0, 0, 1, None);
            omitted.as_object_mut().unwrap().remove("body");
            assert!(!run(path, omitted).status.success());
        }
        assert_eq!(
            send(path, commit(&attempt, expected, from, to, body))["value"],
            json!({"observed":to,"published":published})
        );
    }
    let (_owner, attempt) = claim(path, RIG, 5);
    for invalid in [
        commit(&attempt, 3, 3, 7, Some(TEXT)),
        commit(&attempt, 5, 5, 6, Some(TEXT)),
        commit(&attempt, 5, 0, 6, Some(TEXT)),
        commit(&attempt, 5, 3, 5, Some(TEXT)),
        commit(&attempt, 5, 3, 4, None),
        commit(&attempt, 5, 3, 6, Some("  ")),
    ] {
        assert_eq!(send(path, invalid), failed);
    }
    db.execute_batch(
        "CREATE TRIGGER reject BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'failure'); END;",
    )
    .unwrap();
    let publish = commit(&attempt, 5, 3, 6, Some(TEXT));
    assert_eq!(send(path, publish.clone()), failed);
    db.execute_batch("DROP TRIGGER reject").unwrap();
    // Discard the receipt and retry from the old observation.
    assert!(run(path, publish.clone()).status.success());
    assert_eq!(send(path, publish), failed);
    let saved = &send(path, list(RIG))["value"];
    assert_eq!(
        (saved["observed"].as_i64(), saved["published"].as_i64()),
        (Some(6), Some(6))
    );
    let entries = saved["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 6);
    for (i, entry) in entries.iter().enumerate() {
        assert_eq!(entry["from"], if i < 3 { 0 } else { 3 });
        assert_eq!(entry["to"], i + 1);
        assert_eq!(entry["firstTurnId"], TURNS[if i < 3 { 0 } else { 3 }]);
        assert_eq!(entry["lastTurnId"], TURNS[i]);
        assert_eq!(entry["fingerprint"], " opaque λ ");
        assert!(entry["timestampMs"].as_i64().unwrap() > 1_000_000_000_000);
        let expected_body = json!(((i + 1) % 3 == 0).then_some(TEXT));
        assert_eq!(entry.get("body"), Some(&expected_body));
    }
    assert_eq!(
        db.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        6
    );
}

#[test]
fn only_the_active_binding_owns_saved_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    let (_owner, attempt) = claim(path, RIG, 0);
    let mut wrong = commit(&attempt, 0, 0, 1, Some(TEXT));
    wrong["threadId"] = json!(OTHER);
    let failed = json!({"id":1,"error":true,"outcome":"unknown"});
    assert_eq!(send(path, wrong), failed);
    assert_eq!(
        send(path, commit(&attempt, 0, 0, 1, Some(TEXT)))["value"]["published"],
        1
    );
    let saved = send(path, list(RIG));
    db.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
        VALUES(?,1,'nodes/1','Local','missing',?,'codex')",
        [OTHER, "dddddddd-dddd-dddd-dddd-dddddddddddd"],
    )
    .unwrap();
    assert_eq!(send(path, list(OTHER))["value"]["entries"], json!([]));
    assert_eq!(send(path, list(THREAD)), failed);
    db.execute("DELETE FROM conversations WHERE rig=?", [OTHER])
        .unwrap();
    let (_owner, attempt) = claim(path, RIG, 1);
    for change in [
        "UPDATE pages SET deleted=1",
        "UPDATE conversations SET provider='claude'",
        "UPDATE conversations SET session=NULL",
        "UPDATE conversations SET session='eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'",
    ] {
        db.execute(change, []).unwrap();
        assert_eq!(send(path, list(RIG)), failed);
        assert_eq!(send(path, commit(&attempt, 1, 1, 2, None)), failed);
        let mut rebound = commit(&attempt, 1, 1, 2, None);
        rebound["threadId"] = json!("eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee");
        assert_eq!(send(path, rebound), failed);
        db.execute_batch("UPDATE pages SET deleted=NULL").unwrap();
        db.execute(
            "UPDATE conversations SET provider='codex',session=?",
            [THREAD],
        )
        .unwrap();
        assert_eq!(send(path, list(RIG)), saved);
    }
}

#[test]
fn both_native_ids_are_required_before_advancing() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let _db = setup(path);
    for (expected, body) in [(0, None), (1, Some(TEXT))] {
        let (_owner, attempt) = claim(path, RIG, expected);
        let before = send(path, list(RIG));
        let valid = commit(&attempt, expected, 0, expected + 1, body);
        for key in ["firstTurnId", "lastTurnId"] {
            let mut missing = valid.clone();
            missing.as_object_mut().unwrap().remove(key);
            assert!(!run(path, missing).status.success());
            for blank in ["", "  "] {
                let mut invalid = valid.clone();
                invalid[key] = json!(blank);
                assert_eq!(
                    send(path, invalid),
                    json!({"id":1,"error":true,"outcome":"unknown"})
                );
            }
        }
        assert_eq!(send(path, list(RIG)), before);
        assert_eq!(send(path, valid)["value"]["observed"], expected + 1);
    }
}

#[test]
fn experimental_rows_without_anchors_are_never_reinterpreted() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    let (_owner, attempt) = claim(path, RIG, 0);
    assert_eq!(
        send(path, commit(&attempt, 0, 0, 1, None))["value"]["observed"],
        1
    );
    let (_owner, attempt) = claim(path, RIG, 1);
    db.execute_batch(
        "ALTER TABLE journal DROP COLUMN first_turn_id;
                      ALTER TABLE journal DROP COLUMN last_turn_id;",
    )
    .unwrap();
    let failed = json!({"id":1,"error":true,"outcome":"unknown"});
    assert_eq!(send(path, list(RIG)), failed);
    assert_eq!(send(path, commit(&attempt, 1, 0, 2, Some(TEXT))), failed);
    assert_eq!(
        db.query_one("SELECT stop FROM journal", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn links_follow_only_live_pages_and_published_ranges() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    let links = |page| send(path, json!({"id":1,"op":"journalLinks","page":page}))["value"].clone();
    let set = |page, to, linked| {
        send(
            path,
            json!({"id":1,"op":"setJournalLink","rig":RIG,"page":page,"to":to,"linked":linked}),
        )
    };
    let empty = json!({"incoming":[],"outgoing":[]});
    assert_eq!(links(1), empty);
    assert!(!db.table_exists(None, "journal_pages").unwrap());
    for token in ["a", "b"] {
        send(path, json!({"id":1,"op":"create","token":token}));
    }
    let (_owner, attempt) = claim(path, RIG, 0);
    send(path, commit(&attempt, 0, 0, 1, None));
    let (_owner, attempt) = claim(path, RIG, 1);
    send(path, commit(&attempt, 1, 0, 3, Some(TEXT)));
    let (_owner, attempt) = claim(path, RIG, 3);
    send(path, commit(&attempt, 3, 3, 4, Some(TEXT)));
    let journal = send(path, list(RIG));
    let failed = json!({"id":1,"error":true,"outcome":"unknown"});
    assert_eq!(set(2, 1, true), failed);
    assert_eq!(set(2, 2, true), failed);
    assert_eq!(set(99, 3, true), failed);
    for page in [2, 2, 3] {
        assert_eq!(set(page, 3, true)["value"], true);
        assert_eq!(
            links(page)["incoming"],
            json!([{"rig":RIG,"source":1,"entry":journal["value"]["entries"][1]}])
        );
    }
    let original = links(1);
    assert_eq!(original["outgoing"].as_array().unwrap().len(), 2);
    db.execute_batch("UPDATE pages SET title='Same'; UPDATE pages SET parent_id=3 WHERE id=2;")
        .unwrap();
    assert_eq!(links(1), original);
    for (hide, restore) in [
        (
            "UPDATE pages SET deleted=1 WHERE id=1",
            "UPDATE pages SET deleted=NULL",
        ),
        (
            "UPDATE conversations SET session=NULL",
            "UPDATE conversations SET session='bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'",
        ),
        (
            "UPDATE pages SET deleted=1 WHERE id=2",
            "UPDATE pages SET deleted=NULL",
        ),
    ] {
        db.execute_batch(hide).unwrap();
        assert_eq!(links(2), empty);
        assert_eq!(set(2, 3, false), failed);
        assert!(
            !links(1)["outgoing"]
                .as_array()
                .unwrap()
                .iter()
                .any(|r| r["page"] == 2)
        );
        db.execute_batch(restore).unwrap();
        assert_eq!(links(1), original);
    }
    set(2, 4, true);
    for _ in 0..2 {
        assert_eq!(set(2, 3, false)["value"], true);
    }
    assert_eq!(
        links(2)["incoming"],
        json!([{"rig":RIG,"source":1,"entry":journal["value"]["entries"][2]}])
    );
    assert_eq!(links(3)["incoming"][0]["entry"]["to"], 3);
    assert_eq!(send(path, list(RIG)), journal);
}

#[test]
fn identical_publications_from_distinct_sources_are_independent() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    let second = "dddddddd-dddd-dddd-dddd-dddddddddddd";
    db.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
 VALUES(?,1,'nodes/1','Local','missing',?,'codex')",
        [OTHER, second],
    )
    .unwrap();
    let link = |rig, linked| {
        send(
            path,
            json!({"id":1,"op":"setJournalLink","rig":rig,"page":1,"to":1,"linked":linked}),
        )
    };
    let (_first_owner, first) = claim(path, RIG, 0);
    let (_second_owner, other) = claim(path, OTHER, 0);
    assert_eq!(
        send(path, commit(&other, 0, 0, 1, Some(TEXT)))["error"],
        true
    );
    assert_eq!(status(path, RIG)["attempt"], first);
    assert_eq!(status(path, OTHER)["attempt"], other);
    for (rig, thread, attempt) in [(RIG, THREAD, first), (OTHER, second, other)] {
        let mut publication = commit(&attempt, 0, 0, 1, Some(TEXT));
        publication["rig"] = json!(rig);
        publication["threadId"] = json!(thread);
        send(path, publication);
        assert_eq!(link(rig, true)["value"], true);
    }
    assert_eq!(link(RIG, false)["value"], true);
    let snapshot = send(path, json!({"id":1,"op":"journalLinks","page":1}));
    assert_eq!(
        snapshot["value"]["outgoing"],
        json!([{"page":1,"rig":OTHER,"to":1}])
    );
    assert_eq!(snapshot["value"]["incoming"][0]["rig"], OTHER);
}

#[test]
fn discovery_preserves_concurrent_wait_snapshot() {
    let home = tempfile::tempdir().unwrap();
    let path = home.path().join("pages.sqlite");
    let db = setup(&path);
    std::fs::create_dir_all(home.path().join("nodes/1")).unwrap();
    db.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
         VALUES(?,1,'nodes/1','Local','missing',?,'codex')",
        [OTHER, &rig_pages::uuid().unwrap()],
    )
    .unwrap();
    let profile = rig_pages::transport::Profile::open(home.path()).unwrap();
    let discovery = rig_pages::RollbackReader::open(home.path()).unwrap();
    // SQLite record locks are process-wide. Only another process can test them.
    let writer = || {
        let result = Command::new("/usr/bin/python3")
            .env_clear()
            .args([
                "-I",
                "-c",
                r#"import sqlite3, sys
db = sqlite3.connect(sys.argv[1], timeout=0)
try:
    db.execute("UPDATE pages SET title='other'")
    db.commit()
except sqlite3.OperationalError as exc:
    if exc.sqlite_errorcode != sqlite3.SQLITE_BUSY:
        raise
    sys.exit(2)
"#,
            ])
            .arg(&path)
            .status()
            .unwrap();
        result.code().unwrap()
    };
    db.execute_batch("BEGIN; SELECT * FROM pages;").unwrap();
    assert_eq!(writer(), 2);
    assert_eq!(discovery.next("").unwrap(), None);
    assert_eq!(writer(), 2);
    rig_pages::Bindings::Core(&profile, &discovery)
        .pair(RIG, OTHER)
        .unwrap();
    assert_eq!(writer(), 2);
    discovery.conversation_list(1024).unwrap();
    assert_eq!(writer(), 2);
    db.execute_batch("ROLLBACK").unwrap();
    assert_eq!(writer(), 0);
}

#[test]
fn resolution_revokes_publication_and_quiet_progress_across_restart() {
    for body in [None, Some(TEXT)] {
        let dir = tempfile::tempdir().unwrap();
        let path = &dir.path().join("pages.sqlite");
        let db = setup(path);
        let failed = json!({"id":1,"error":true,"outcome":"unknown"});
        let check = |held: Option<&str>, count: usize| {
            // Each request opens the same profile in a fresh process.
            let state = status(path, RIG);
            assert_eq!(state["held"], held.is_some());
            assert_eq!(state["attempt"], json!(held));
            let saved = &send(path, list(RIG))["value"];
            assert_eq!(saved["entries"].as_array().unwrap().len(), count);
            assert_eq!(saved["observed"], count);
            assert_eq!(saved["published"], if body.is_some() { count } else { 0 });
        };
        let unclaimed = commit(OTHER, 0, 0, 1, body);
        assert_eq!(send(path, unclaimed.clone()), failed);
        check(None, 0);
        let (owner, old) = claim(path, RIG, 0);
        let stale = commit(&old, 0, 0, 1, body);
        drop(owner);
        check(Some(&old), 0);
        let state = status(path, RIG);
        assert_eq!(state["running"], false);
        let resolved = send(
            path,
            json!({"id":1,"op":"journalAuto","action":"set","rig":RIG,
            "version":state["version"],"mode":"resolve","attempt":old}),
        );
        assert_eq!(resolved["value"]["enabled"], false);
        check(None, 0);
        let reject = |held: Option<&str>| {
            assert_eq!(send(path, unclaimed.clone()), failed);
            check(held, 0);
            assert_eq!(send(path, stale.clone()), failed);
            check(held, 0);
            let mut missing = stale.clone();
            missing.as_object_mut().unwrap().remove("attempt");
            assert!(!run(path, missing).status.success());
            check(held, 0);
            let mut null = stale.clone();
            null["attempt"] = Value::Null;
            assert!(!run(path, null).status.success());
            check(held, 0);
        };
        reject(None);
        let (_owner, new) = claim(path, RIG, 0);
        reject(Some(&new));
        let current = commit(&new, 0, 0, 1, body);
        db.execute("UPDATE conversations SET root='different'", [])
            .unwrap();
        assert_eq!(send(path, current.clone()), failed);
        db.execute("UPDATE conversations SET root='missing'", [])
            .unwrap();
        check(Some(&new), 0);
        assert_eq!(send(path, current.clone())["value"]["observed"], 1);
        check(None, 1);
        assert_eq!(send(path, current), failed);
        check(None, 1);
    }
}
