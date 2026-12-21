use rig_pages::{PageCommand::*, page_command, transport::Failure};
use serde_json::json;
use std::process::Command;

#[test]
fn offline_lifecycle_and_non_reusable_versions() {
    let profile = tempfile::tempdir().unwrap();
    let dir = profile.path();
    assert!(
        Command::new(env!("CARGO_BIN_EXE_rig-core"))
            .env_clear()
            .arg("bridge")
            .arg(dir.join("pages.sqlite"))
            .stdin(std::process::Stdio::null())
            .status()
            .unwrap()
            .success()
    );
    let run = |cmd| page_command(dir, cmd).unwrap();
    let stale = |cmd| {
        assert!(matches!(
            page_command(dir, cmd),
            Err((Failure::Rejected, _))
        ))
    };
    let version = || run(Tree)["treeVersion"].as_i64().unwrap();
    let create = |parent| {
        run(Create {
            parent,
            title: Some("Title".into()),
            body: " λ\r\n".into(),
        })
    };
    assert_eq!(run(Tree), json!({"pages":[],"undo":null,"treeVersion":0}));
    let root = create(None);
    let child = create(None);
    let initial = version();
    let appended = run(Append {
        id: 1,
        body: "\ntext ".into(),
    });
    assert_eq!(appended["body"], " λ\r\n\ntext ");
    assert_eq!(appended["revision"], 2);
    stale(Write {
        id: 1,
        revision: 1,
        title: None,
        body: " λ\r\n\ntext ".into(),
    });
    assert_eq!(run(Read { id: 1 }), appended);
    let written = run(Write {
        id: 1,
        revision: 2,
        title: None,
        body: "new".into(),
    });
    assert_eq!(written["title"], root["title"]);
    assert_eq!(written["revision"], 3);
    assert_eq!(version(), initial);
    let movement = || Move {
        id: 2,
        parent: Some(1),
        before: None,
        tree_version: initial,
    };
    run(movement());
    assert_eq!(run(Read { id: 2 })["revision"], child["revision"]);
    stale(Move {
        id: 1,
        parent: Some(2),
        before: None,
        tree_version: version(),
    });
    run(Move {
        id: 2,
        parent: None,
        before: Some(1),
        tree_version: version(),
    });
    stale(movement());
    let summary = json!({"id": 2, "title": "Title", "parent": null});
    assert_eq!(run(Tree)["pages"][0], summary);
    let delete = || {
        run(Delete {
            id: 1,
            tree_version: version(),
        })
    };
    assert_eq!(delete()["undo"], 1);
    let deleted = version();
    let restore = || Restore {
        id: 1,
        tree_version: deleted,
    };
    run(restore());
    create(Some(1));
    assert_eq!(delete()["pages"], json!([summary]));
    stale(restore());
    stale(Read { id: 3 });
    assert_eq!(
        run(Restore {
            id: 1,
            tree_version: version()
        })["pages"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}
