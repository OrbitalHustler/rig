use super::*;
use crate::{CoreStore, PageOperation, versions};
use StoragePeer::{Bridge, Cli, Window};
use std::{
    fs::{self, File},
    path::Path,
};

fn open(dir: &Path) -> Result<CoreStore> {
    CoreStore::open(dir, File::open(dir)?)
}

fn run(core: &CoreStore, role: StoragePeer, op: Value) -> Result<Value> {
    let op = serde_json::from_value::<PageOperation>(op)?;
    op.execute(core, role, &|sequence, page| core.publish(sequence, page))
}

fn install(core: &CoreStore, id: &str, version: &str, format: i64) -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    fs::create_dir(dir.join("frontend"))?;
    fs::write(dir.join("frontend/index.html"), b"offline")?;
    fs::write(
        dir.join("rig.json"),
        json!({"id":id,"format":format,"version":version,
        "command":["python3","backend.py"]})
        .to_string(),
    )?;
    let request = PageOperation::App(AppOperation::Install(bundle::Bundle::read(dir)?));
    run(core, Cli, json!(request))?;
    Ok(())
}

fn attach(node: i64, revision: i64) -> Value {
    json!({"op":"app","action":"request","kind":"attach","node":node,"app":"counter",
        "version":"1","default":"app","revision":revision,"requestId":crate::uuid().unwrap()})
}

fn finish_request(change: &Value) -> Value {
    json!({"op":"app","action":"finish","requestId":change["requestId"]})
}

fn approve(core: &CoreStore, app: &str, version: &str) -> Result<()> {
    run(
        core,
        Window,
        json!({"op":"app","action":"approve","app":app,"version":version}),
    )?;
    Ok(())
}

fn list(core: &CoreStore) -> Result<Value> {
    run(core, Cli, json!({"op":"app","action":"list"}))
}

fn apply(core: &CoreStore, change: &Value) -> Result<Value> {
    let pending = run(core, Window, change.clone())?;
    assert_eq!(pending["status"], "pending");
    let done = run(core, Window, finish_request(change))?;
    assert_eq!(done["status"], "applied");
    assert_eq!(done["id"], pending["id"]);
    Ok(done)
}

#[test]
fn only_the_window_can_authorize_a_release_or_finish_a_request() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    let db = Connection::open(dir.join("pages.sqlite"))?;
    versions::through(&db, 21)?;
    db.execute(
        "INSERT INTO pages(token,title,body) VALUES('one','Work','draft')",
        [],
    )?;
    drop(db);
    let core = open(dir)?;
    let initial = run(&core, Window, json!({"op":"list"}))?;
    assert_eq!(initial["apps"], list(&core)?);
    assert_eq!(initial["apps"]["instances"], json!([]));
    let changes = core.changes();
    install(&core, "counter", "1", 1)?;
    let request = attach(1, 0);
    let receipt = run(&core, Cli, request.clone())?;
    let finish = finish_request(&request);
    let status = json!({"op":"app","action":"status","requestId":request["requestId"]});
    let approval = json!({"op":"app","action":"approve","app":"counter","version":"1"});
    for op in [
        request.clone(),
        status.clone(),
        approval.clone(),
        finish.clone(),
        json!({"op":"app","action":"list"}),
        json!({"op":"app","action":"install","files":{}}),
    ] {
        assert_eq!(
            run(&core, Bridge, op).unwrap_err().to_string(),
            "Unauthorized storage operation"
        );
    }
    for op in [approval.clone(), finish.clone()] {
        assert_eq!(
            run(&core, Cli, op).unwrap_err().to_string(),
            "Unauthorized storage operation"
        );
    }
    assert!(run(&core, Window, finish.clone()).is_err());
    let queued = list(&core)?;
    assert_eq!(queued["instances"], json!([]));
    assert_eq!(queued["releases"][0]["approved"], false);
    assert_eq!(
        queued["releases"][0]["command"],
        json!(["python3", "backend.py"])
    );
    assert_eq!(queued["pending"][0]["id"], receipt["id"]);
    assert_eq!(queued["pending"][0]["revision"], 0);
    let snapshot = run(&core, Window, json!({"op":"snapshot"}))?;
    assert_eq!(snapshot["apps"], queued);
    assert_eq!(snapshot["sequence"], changes.borrow().0);
    assert_eq!(initial["tree"], snapshot["tree"]);
    drop(core);

    let core = open(dir)?;
    assert_eq!(run(&core, Cli, status.clone())?, receipt);
    assert_eq!(run(&core, Cli, request.clone())?, receipt);
    run(&core, Window, approval)?;
    let applied = run(&core, Window, finish.clone())?;
    drop(core);
    let core = open(dir)?;
    assert_eq!(run(&core, Window, finish)?, applied);
    assert_eq!(run(&core, Cli, status)?, applied);
    assert_eq!(run(&core, Cli, request.clone())?, applied);
    let mut different = request;
    different["default"] = json!("notes");
    assert!(run(&core, Cli, different).is_err());
    assert_eq!(list(&core)?["revisions"], json!({"1":1}));
    Ok(())
}

#[test]
fn one_pending_change_per_node_and_no_revision_reuse_on_reattach() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let dir = temp.path();
    File::create_new(dir.join("pages.sqlite"))?;
    let core = open(dir)?;
    core.writer()?.0.execute(
        "INSERT INTO pages(token,title) VALUES('one','Work'),('two','Kitchen')",
        [],
    )?;
    for (id, version, format) in [
        ("counter", "1", 1),
        ("counter", "2", 1),
        ("counter", "3", 2),
        ("notes", "1", 1),
    ] {
        install(&core, id, version, format)?;
        approve(&core, id, version)?;
    }
    let work = apply(&core, &attach(1, 0))?;
    let kitchen = apply(&core, &attach(2, 0))?;
    assert_ne!(work["id"], kitchen["id"]);
    let change = |kind: &str, revision: i64, version: &str| {
        json!({"op":"app","action":"request","kind":kind,
        "node":2,"app":"counter","version":version,"revision":revision,"default":"notes","requestId":crate::uuid().unwrap()})
    };
    assert!(run(&core, Window, change("switch", 1, "3")).is_err());
    let before = change("switch", 1, "2");
    run(&core, Cli, before.clone())?;
    assert!(run(&core, Window, change("detach", 1, "1")).is_err());
    let mut refusal = finish_request(&before);
    refusal["error"] = json!("Unsaved edits");
    let denied = run(&core, Window, refusal)?;
    assert_eq!(denied["status"], "rejected");
    assert_eq!(run(&core, Cli, before.clone())?, denied);
    assert!(run(&core, Window, finish_request(&before)).is_err());
    apply(&core, &change("switch", 1, "2"))?;
    let switched = list(&core)?;
    assert_eq!(switched["instances"][0]["version"], "1");
    assert_eq!(switched["instances"][1]["version"], "2");
    assert_eq!(switched["instances"][1]["default"], "app");
    apply(&core, &change("switch", 2, "1"))?;
    apply(&core, &change("default", 3, "1"))?;
    assert_eq!(list(&core)?["instances"][1]["default"], "notes");
    apply(&core, &change("detach", 4, "1"))?;
    assert_eq!(list(&core)?["instances"][1]["attached"], false);
    let mut other = attach(2, 5);
    other["app"] = json!("notes");
    let second = apply(&core, &other)?;
    assert_ne!(second["id"], kitchen["id"]);
    let mut detach = change("detach", 6, "1");
    detach["app"] = json!("notes");
    apply(&core, &detach)?;
    assert!(run(&core, Cli, attach(2, 5)).is_err());
    assert_eq!(apply(&core, &attach(2, 7))?["id"], kitchen["id"]);
    let final_state = list(&core)?;
    assert_eq!(final_state["revisions"], json!({"1":1,"2":8}));
    assert_eq!(final_state["instances"].as_array().unwrap().len(), 3);
    assert!(run(&core, Cli, attach(999, 0)).is_err());

    let tree = run(&core, Window, json!({"op":"snapshot"}))?;
    run(
        &core,
        Window,
        json!({"op":"change","change":{"kind":"delete","roots":[2],"expected":[2]},
        "treeVersion":tree["tree"]["treeVersion"]}),
    )?;
    assert!(run(&core, Cli, change("detach", 8, "1")).is_err());
    let trashed = run(&core, Window, json!({"op":"snapshot"}))?;
    run(
        &core,
        Window,
        json!({"op":"change","change":{"kind":"restore","id":2},
        "treeVersion":trashed["tree"]["treeVersion"]}),
    )?;
    assert_eq!(list(&core)?, final_state);
    Ok(())
}
