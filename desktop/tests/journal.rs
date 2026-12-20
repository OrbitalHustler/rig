use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    io::Write,
    path::Path,
    process::{Command, Output, Stdio},
};

const RIG: &str = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const THREAD: &str = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const OTHER: &str = "cccccccc-cccc-cccc-cccc-cccccccccccc";
const TURNS: [&str; 7] = ["001", "native/β", "end-A", " 004 ", "X:5", "end-B", "later"];
const TEXT: &str = "# Decision\r\n**Keep** λ\n";

fn run(path: &Path, request: Value) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_rig-pages"))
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

fn commit(expected: i64, from: i64, to: i64, body: Option<&str>) -> Value {
    json!({"id":1,"op":"journalCommit","rig":RIG,"threadId":THREAD,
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
fn quiet_coverage_survives_restart_and_competing_writers() {
    let dir = tempfile::tempdir().unwrap();
    let path = &dir.path().join("pages.sqlite");
    let db = setup(path);
    assert_eq!(
        send(path, list(RIG))["value"],
        json!({"rig":RIG,"threadId":THREAD,"observed":0,"published":0,"entries":[]})
    );
    assert!(!db.table_exists(None, "journal").unwrap());
    let mut omitted = commit(0, 0, 1, None);
    omitted.as_object_mut().unwrap().remove("body");
    assert!(!run(path, omitted).status.success());

    let failed = json!({"id":1,"error":true});
    for (expected, from, to, body, published) in [
        (0, 0, 1, None, 0),
        (1, 0, 2, None, 0),
        (2, 0, 3, Some(TEXT), 3),
        (3, 3, 4, None, 3),
        (4, 3, 5, None, 3),
    ] {
        assert_eq!(
            send(path, commit(expected, from, to, body))["value"],
            json!({"observed":to,"published":published})
        );
    }
    for invalid in [
        commit(3, 3, 7, Some(TEXT)),
        commit(5, 5, 6, Some(TEXT)),
        commit(5, 0, 6, Some(TEXT)),
        commit(5, 3, 5, Some(TEXT)),
        commit(5, 3, 4, None),
        commit(5, 3, 6, Some("  ")),
    ] {
        assert_eq!(send(path, invalid), failed);
    }
    db.execute_batch(
        "CREATE TRIGGER reject BEFORE INSERT ON journal BEGIN SELECT RAISE(ABORT,'failure'); END;",
    )
    .unwrap();
    let publish = commit(5, 3, 6, Some(TEXT));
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
    let mut wrong = commit(0, 0, 1, Some(TEXT));
    wrong["threadId"] = json!(OTHER);
    let failed = json!({"id":1,"error":true});
    assert_eq!(send(path, wrong), failed);
    assert_eq!(
        send(path, commit(0, 0, 1, Some(TEXT)))["value"]["published"],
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
    for change in [
        "UPDATE pages SET deleted=1",
        "UPDATE conversations SET provider='claude'",
        "UPDATE conversations SET session=NULL",
        "UPDATE conversations SET session='eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'",
    ] {
        db.execute(change, []).unwrap();
        assert_eq!(send(path, list(RIG)), failed);
        assert_eq!(send(path, commit(1, 1, 2, None)), failed);
        let mut rebound = commit(1, 1, 2, None);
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
        let before = send(path, list(RIG));
        let valid = commit(expected, 0, expected + 1, body);
        for key in ["firstTurnId", "lastTurnId"] {
            let mut missing = valid.clone();
            missing.as_object_mut().unwrap().remove(key);
            assert!(!run(path, missing).status.success());
            for blank in ["", "  "] {
                let mut invalid = valid.clone();
                invalid[key] = json!(blank);
                assert_eq!(send(path, invalid), json!({"id":1,"error":true}));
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
    assert_eq!(send(path, commit(0, 0, 1, None))["value"]["observed"], 1);
    db.execute_batch(
        "ALTER TABLE journal DROP COLUMN first_turn_id;
                      ALTER TABLE journal DROP COLUMN last_turn_id;",
    )
    .unwrap();
    let failed = json!({"id":1,"error":true});
    assert_eq!(send(path, list(RIG)), failed);
    assert_eq!(send(path, commit(1, 0, 2, Some(TEXT))), failed);
    assert_eq!(
        db.query_one("SELECT stop FROM journal", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}
