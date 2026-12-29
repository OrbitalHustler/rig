use anyhow::{Result, ensure};
use serde_json::{Value, json};
use std::{
    fs,
    os::unix::fs::symlink,
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

struct Core(Child);
impl Drop for Core {
    fn drop(&mut self) {
        let _ = self.0.kill();
        self.0.wait().unwrap();
    }
}

fn cli(profile: &Path, args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_rig"));
    command
        .env_clear()
        .args(args)
        .arg("--profile")
        .arg(profile)
        .stdin(Stdio::null());
    command
}

fn start(profile: &Path) -> Result<Core> {
    let mut core = Core(
        Command::new(env!("CARGO_BIN_EXE_rig-core"))
            .env_clear()
            .args(["serve", "--profile"])
            .arg(profile)
            .arg("--trial")
            .stdout(Stdio::null())
            .spawn()?,
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while !cli(profile, &["core", "status"]).output()?.status.success() {
        ensure!(
            core.0.try_wait()?.is_none() && Instant::now() < deadline,
            "Isolated Core did not start"
        );
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(core)
}

fn call(profile: &Path, args: &[&str], code: i32) -> Result<Value> {
    let out = cli(profile, args).output()?;
    assert_eq!(out.status.code(), Some(code), "{out:?}");
    Ok(serde_json::from_slice(&out.stdout)?)
}

#[test]
fn local_registration_is_immutable_and_competing_clients_get_one_durable_receipt() -> Result<()> {
    let profile = tempfile::tempdir()?;
    let dir = profile.path();
    let core = start(dir)?;
    call(dir, &["page", "create", "--title", "Work"], 0)?;
    call(dir, &["page", "create", "--title", "Kitchen"], 0)?;
    let tree = call(dir, &["page", "tree"], 0)?;
    let source = tempfile::tempdir()?;
    let src = source.path();
    let install = ["app", "install", src.to_str().unwrap()];
    let list = ["app", "list"];
    fs::create_dir(src.join("frontend"))?;
    let index = src.join("frontend/index.html");
    fs::write(&index, b"first")?;
    for bad in [
        json!({"id":"../escape","version":"1","format":1}),
        json!({"id":"demo","version":"..","format":1}),
        json!({"id":"demo","version":"1","format":1,"command":null}),
    ] {
        fs::write(src.join("rig.json"), bad.to_string())?;
        assert_eq!(call(dir, &install, 1)?["outcome"], "rejected");
    }
    fs::write(
        src.join("rig.json"),
        r#"{"id":"demo","version":"1","format":1}"#,
    )?;
    let extra = src.join("extra");
    symlink(&index, &extra)?;
    assert_eq!(call(dir, &install, 1)?["outcome"], "notDispatched");
    fs::remove_file(&extra)?;
    fs::File::create(&extra)?.set_len(16 * 1024 * 1024)?;
    assert_eq!(call(dir, &install, 1)?["outcome"], "notDispatched");
    fs::remove_file(&extra)?;
    assert_eq!(call(dir, &list, 0)?["releases"], json!([]));
    let registered = call(dir, &install, 0)?;
    assert_eq!(call(dir, &install, 0)?, registered);
    fs::write(&index, b"second")?;
    assert_eq!(call(dir, &install, 1)?["outcome"], "rejected");
    let state = call(dir, &list, 0)?;
    assert_eq!(
        state["releases"],
        json!([{"id":"demo","name":"demo","version":"1",
        "format":1,"command":null,"approved":false}])
    );
    let root = dir.join("apps").join(state["generation"].as_str().unwrap());
    assert_eq!(
        fs::read(root.join("versions/demo/1/frontend/index.html"))?,
        b"first"
    );

    let keys = [rig_pages::uuid()?, rig_pages::uuid()?];
    let attach = |node: &str, key: &str| {
        cli(
            dir,
            &[
                "app",
                "attach",
                node,
                "demo",
                "1",
                "--default",
                "notes",
                "--revision",
                "0",
                "--request-id",
                key,
            ],
        )
    };
    let clients = keys
        .each_ref()
        .map(|key| attach("1", key).stdout(Stdio::piped()).spawn().unwrap());
    let mut replies = Vec::new();
    for child in clients {
        let out = child.wait_with_output()?;
        replies.push((
            out.status.code(),
            serde_json::from_slice::<Value>(&out.stdout)?,
        ));
    }
    replies.sort_by_key(|reply| reply.0);
    let (code, receipt) = &replies[0];
    assert_eq!(*code, Some(0));
    assert_eq!(receipt["status"], "pending");
    assert_eq!(replies[1].0, Some(1));
    assert_eq!(replies[1].1["outcome"], "rejected");
    let key = receipt["requestId"].as_str().unwrap();
    // Break the CLI reply pipe before dispatch. Only the caller's saved key
    // survives, so the next process must recover the exact receipt from Core.
    let lost = rig_pages::uuid()?;
    let (read, write) = std::io::pipe()?;
    drop(read);
    assert_eq!(attach("2", &lost).stdout(write).status()?.code(), Some(2));
    drop(core);
    let _reopened = start(dir)?;
    assert_eq!(&call(dir, &["app", "status", key], 0)?, receipt);
    assert_eq!(
        &serde_json::from_slice::<Value>(&attach("1", key).output()?.stdout)?,
        receipt
    );
    let recovered = call(dir, &["app", "status", &lost], 0)?;
    assert_eq!(recovered["node"], 2);
    assert_ne!(recovered["id"], receipt["id"]);
    assert_eq!(
        serde_json::from_slice::<Value>(&attach("2", &lost).output()?.stdout)?,
        recovered
    );
    let reopened = call(dir, &list, 0)?;
    assert_eq!(reopened["pending"].as_array().unwrap().len(), 2);
    assert_eq!(reopened["pending"][0]["id"], receipt["id"]);
    assert_eq!(reopened["pending"][0]["default"], "notes");
    assert_eq!(reopened["instances"], json!([]));
    assert!(!root.join("instances").exists());
    assert_eq!(call(dir, &["page", "tree"], 0)?, tree);
    Ok(())
}
