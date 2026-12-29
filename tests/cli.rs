use serde_json::Value;
use std::{
    ffi::OsStr,
    fs,
    os::unix::{ffi::OsStrExt, fs::PermissionsExt},
    process::{Command, Output},
};

const RIG: &str = env!("CARGO_BIN_EXE_rig");

fn refused(output: Output) -> String {
    assert_eq!(output.status.code(), Some(1), "{output:?}");
    assert!(output.stderr.is_empty(), "{output:?}");
    let result: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(result["outcome"], "notDispatched");
    let message = result["error"].as_str().unwrap();
    assert!(!message.is_empty());
    message.to_owned()
}

#[test]
fn runtime_setup_failures_are_definite_refusals() {
    for limit in ["--nofile=5:5", "--nofile=6:6", "--nofile=8:8"] {
        for args in [
            &["conversation", "list", "--profile", "/dev/null/missing"][..],
            &[],
        ] {
            let output = Command::new("prlimit")
                .args([limit, RIG])
                .args(args)
                .env_clear()
                .env("RIG_DATA", "/dev/null/missing")
                .output()
                .unwrap();
            refused(output);
        }
    }
}

#[test]
fn invalid_scratch_paths_are_rejected_before_agent_launch() {
    let home = tempfile::tempdir().unwrap();
    let invalid = home.path().join(OsStr::from_bytes(b"bad-\xff"));
    fs::create_dir(&invalid).unwrap();
    let agent = home.path().join("agent");
    fs::write(&agent, "#!/bin/sh\ntouch launched\n").unwrap();
    fs::set_permissions(&agent, fs::Permissions::from_mode(0o700)).unwrap();
    for setting in ["RIG_DATA", "RIG_WORKSPACE"] {
        let output = Command::new(RIG)
            .env_clear()
            .env("RIG_AGENT", &agent)
            .env("RIG_DATA", home.path())
            .env("RIG_WORKSPACE", home.path().join("workspace"))
            .env(setting, &invalid)
            .output()
            .unwrap();
        assert!(refused(output).contains("UTF-8"));
        assert!(invalid.read_dir().unwrap().next().is_none());
        assert!(!home.path().join("workspace/launched").exists());
    }
}

#[test]
fn only_explicit_help_is_plain_text() {
    let home = tempfile::tempdir().unwrap();
    // A typo or --help must not launch the demo. Its scratch space must be empty.
    fs::write(home.path().join("occupied"), "").unwrap();
    let rig = || {
        let mut cmd = Command::new(RIG);
        cmd.env_clear()
            .env("HOME", home.path())
            .env("RIG_WORKSPACE", home.path())
            .current_dir(home.path());
        cmd
    };
    for group in [
        "",
        "page",
        "page tree",
        "app",
        "app attach",
        "conversation",
        "conversation send",
        "whoami",
        "core",
        "core status",
        "wake",
        "wake submit",
    ] {
        let output = rig()
            .args(group.split_whitespace())
            .arg("--help")
            .output()
            .unwrap();
        assert!(output.status.success(), "{group} {output:?}");
        assert!(output.stderr.is_empty());
        assert!(output.stdout.starts_with(b"rig "));
    }
    for failure in [
        "",
        "--live",
        "typo",
        "page append",
        "app approve",
        "app detach 1 --profile /tmp --revision 1",
        "app status bad --profile /tmp",
        "conversation send",
        "whoami",
        "core status",
        "wake submit",
        "wake serve --profile missing",
    ] {
        refused(rig().args(failure.split_whitespace()).output().unwrap());
    }
    let invalid = rig().arg(OsStr::from_bytes(&[0xff])).output().unwrap();
    assert!(refused(invalid).contains("UTF-8"));
}

#[test]
fn retired_commands_point_to_the_replacement_without_dispatching() {
    for args in [
        "wake",
        "wake list",
        "wake serve",
        "wake submit",
        "conversation delegate",
    ] {
        let error = refused(
            Command::new(RIG)
                .args(args.split_whitespace())
                .env_clear()
                .output()
                .unwrap(),
        );
        assert!(error.contains("rig conversation wait"));
        if args == "conversation delegate" {
            assert!(error.contains("rig conversation send"));
        }
    }
}
