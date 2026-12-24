//! Local inspection only. Even a checkout's configured helpers run without
//! network access or writable files. Never fall back to unsandboxed Git.
use super::*;
use crate::conversations::command::Budget;
use std::process::{Command, Output};

fn run(b: &Budget, path: &str, args: &[&str]) -> Result<Output> {
    let mut command = Command::new("/usr/bin/bwrap");
    command
        .env_clear()
        .env("PATH", "/usr/bin")
        .env("LC_ALL", "C")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .env("GIT_TERMINAL_PROMPT", "0")
        .args([
            "--die-with-parent",
            "--unshare-pid",
            "--unshare-net",
            "--ro-bind",
            "/",
            "/",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--chdir",
            path,
            "--",
            "/usr/bin/git",
            "--no-optional-locks",
            "--no-lazy-fetch",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.untrackedCache=false",
        ])
        .args(args);
    b.dispatch_with_diagnostics(command)?
}
fn budget() -> Result<Budget> {
    let limit = Duration::from_secs(2);
    Budget::with_limits(limit, limit)
}
pub(super) fn root(path: &str) -> Result<Option<String>> {
    locate(&budget()?, path)
}
fn locate(b: &Budget, path: &str) -> Result<Option<String>> {
    let out = run(b, path, &["rev-parse", "--show-toplevel"])?;
    if !out.status.success()
        && String::from_utf8_lossy(&out.stderr).contains("not a git repository")
    {
        return Ok(None);
    }
    ensure!(out.status.success(), "Cannot locate checkout");
    let root = String::from_utf8(out.stdout)?;
    let root = root.strip_suffix('\n').context("Invalid root")?;
    ensure!(Path::new(root).is_absolute(), "Invalid checkout");
    Ok(Some(root.into()))
}
pub(super) fn status(path: &str) -> Result<Value> {
    let b = budget()?;
    ensure!(locate(&b, path)?.as_deref() == Some(path), "Checkout moved");
    let out = run(
        &b,
        path,
        &[
            "status",
            "--porcelain=v2",
            "--branch",
            "-z",
            "--no-ahead-behind",
            "--untracked-files=normal",
        ],
    )?;
    ensure!(out.status.success(), "Cannot read checkout");
    let mut oid = None;
    let mut branch = None;
    let mut dirty = false;
    for record in out.stdout.split(|&c| c == 0).filter(|s| !s.is_empty()) {
        if let Some(v) = record.strip_prefix(b"# branch.oid ") {
            oid = Some(std::str::from_utf8(v)?)
        } else if let Some(v) = record.strip_prefix(b"# branch.head ") {
            branch = Some(std::str::from_utf8(v)?)
        } else if !record.starts_with(b"# ") {
            dirty = true;
            break;
        }
    }
    let oid = oid.context("Missing HEAD")?;
    let branch = branch.context("Missing branch")?;
    let common = run(
        &b,
        path,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )?;
    ensure!(common.status.success(), "Unknown repository");
    let common = String::from_utf8(common.stdout)?;
    let repo = Path::new(common.trim_end())
        .parent()
        .and_then(Path::file_name)
        .and_then(|s| s.to_str());
    // Resolve the named local integration branch. A negative result requires
    // complete ancestry, which a shallow checkout cannot promise.
    let merged = if branch == "main" && oid != "(initial)" {
        Some(true)
    } else if oid == "(initial)" {
        None
    } else {
        let r = run(
            &b,
            path,
            &["merge-base", "--is-ancestor", oid, "refs/heads/main"],
        )?;
        match r.status.code() {
            Some(0) => Some(true),
            Some(1)
                if run(&b, path, &["rev-parse", "--is-shallow-repository"])?.stdout
                    == b"false\n" =>
            {
                Some(false)
            }
            _ => None,
        }
    };
    Ok(
        json!({"repo":repo,"branch":if branch=="(detached)"{format!("Detached {}",oid.chars().take(8).collect::<String>())}else{branch.to_owned()},"dirty":dirty,"merged":merged}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    #[test]
    fn independent_checkout_and_merge_state() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let repo = tmp.path().join("source");
        let topic = tmp.path().join("task");
        fs::create_dir(&repo)?;
        let cmd = |dir: &Path, args: &[&str]| {
            assert!(
                Command::new("/usr/bin/git")
                    .env_clear()
                    .env("PATH", "/usr/bin")
                    .env("HOME", tmp.path())
                    .current_dir(dir)
                    .args([
                        "-c",
                        "user.name=Fixture",
                        "-c",
                        "user.email=example@example.invalid"
                    ])
                    .args(args)
                    .output()
                    .unwrap()
                    .status
                    .success()
            );
        };
        cmd(&repo, &["init", "-b", "main"]);
        cmd(&repo, &["commit", "--allow-empty", "-m", "one"]);
        cmd(&repo, &["worktree", "add", "-b", "test", "../task"]);
        let path = topic.to_str().unwrap();
        assert_eq!(root(tmp.path().to_str().unwrap())?, None);
        assert_eq!(root(path)?.as_deref(), Some(path));
        let clean = status(path)?;
        assert_eq!(
            clean,
            json!({"repo":"source","branch":"test","dirty":false,"merged":true})
        );
        fs::write(topic.join("note"), "draft")?;
        assert_eq!(status(path)?["dirty"], true);
        cmd(&topic, &["add", "note"]);
        assert_eq!(status(path)?["dirty"], true);
        cmd(&topic, &["commit", "-m", "two"]);
        assert_eq!(status(path)?["merged"], false);
        cmd(&repo, &["merge", "--ff-only", "test"]);
        assert_eq!(status(path)?, clean);
        cmd(&topic, &["checkout", "--detach"]);
        assert!(
            status(path)?["branch"]
                .as_str()
                .unwrap()
                .starts_with("Detached")
        );
        fs::write(topic.join(".gitattributes"), "note filter=proof\n")?;
        cmd(
            &topic,
            &["config", "filter.proof.clean", "touch marker && cat"],
        );
        cmd(&topic, &["config", "filter.proof.required", "true"]);
        fs::write(topic.join("note"), "other")?;
        assert!(status(path).is_err());
        assert!(!topic.join("marker").exists());
        Ok(())
    }
}
