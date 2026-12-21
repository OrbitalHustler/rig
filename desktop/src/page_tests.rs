use super::*;
use PageCommand::*;
use std::{cell::Cell, process::Command};

thread_local! {
    static PAUSE: Cell<Option<Box<dyn FnOnce()>>> = Cell::new(None);
}

pub fn after_read() {
    if let Some(pause) = PAUSE.take() {
        pause();
    }
}

#[test]
fn competing_append() {
    let Some(dir) = env::var_os("TEST_APPEND_DIR") else {
        return;
    };
    let result = page_command(
        dir.as_ref(),
        Append {
            id: 1,
            body: " cli".into(),
        },
    );
    let (_, error) = result.unwrap_err();
    assert_eq!(
        error
            .downcast_ref::<rusqlite::Error>()
            .and_then(|e| e.sqlite_error_code()),
        Some(rusqlite::ErrorCode::DatabaseBusy)
    );
}

#[test]
fn reconnect_preserves_writer_lock() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let profile = storage::open(&dir.path().join("pages.sqlite"))?;
    let mut page = page_command(
        dir.path(),
        Create {
            parent: None,
            title: None,
            body: "before".into(),
        },
    )
    .unwrap();
    page["title"] = json!("Title");
    page["body"] = json!("desktop");
    let gate = Arc::new(Mutex::new(()));
    let reconnect = gate.clone();
    let observer = profile.clone();
    let (done, proof) = std::sync::mpsc::channel();
    PAUSE.set(Some(Box::new(move || {
        let skipped = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            let attempt = runtime.block_on(transport::subscribe(&observer, &reconnect));
            let output = Command::new(env::current_exe().unwrap())
                .env_clear()
                .env("TEST_APPEND_DIR", &observer.path)
                .args(["--exact", "page_tests::competing_append"])
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stdout)
            );
            attempt.is_err()
        })
        .join()
        .unwrap();
        done.send(skipped).unwrap();
    })));
    let save = serde_json::from_value(json!({"op":"save","page":page}))?;
    let receipt = dispatch(&gate, &profile, save).unwrap();
    assert!(proof.recv_timeout(Duration::from_secs(2))?);
    assert_eq!(receipt, json!({"status":"saved","revision":2}));
    page["revision"] = json!(2);
    assert_eq!(page_command(dir.path(), Read { id: 1 }).unwrap(), page);
    let appended = page_command(
        dir.path(),
        Append {
            id: 1,
            body: " cli".into(),
        },
    )
    .unwrap();
    assert_eq!(appended["body"], "desktop cli");
    assert_eq!(appended["revision"], 3);
    Ok(())
}
