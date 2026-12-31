//! Local inspection only. Even a checkout's configured helpers run without
//! network access or writable files. Never fall back to unsandboxed Git.
use super::*;
use crate::conversations::command::Budget;
use std::process::{Command, Output};

fn run(b: &Budget, path: &str, args: &[&str]) -> Result<Output> {
    let mut command = Command::new(crate::bubblewrap());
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

pub(super) fn changes(path: &str, committed: bool, file: Option<&str>) -> Result<Value> {
    let b = budget()?;
    ensure!(locate(&b, path)?.as_deref() == Some(path), "Checkout moved");
    let base = if committed {
        "refs/heads/main...HEAD"
    } else {
        "HEAD"
    };
    let diff = |format: &str, files: &[&str]| -> Result<Vec<u8>> {
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--ignore-submodules=all",
            "--no-renames",
            format,
            "-z",
            base,
            "--",
        ];
        args.extend_from_slice(files);
        let out = run(&b, path, &args)?;
        ensure!(out.status.success(), "Comparison unavailable");
        Ok(out.stdout)
    };
    let names = diff("--name-status", &[])?;
    let mut fields = names.split(|&c| c == 0);
    let mut entries = Vec::new();
    while let Some(code) = fields.next().filter(|s| !s.is_empty()) {
        let name = fields.next().context("Missing path")?;
        entries.push((std::str::from_utf8(code)?, std::str::from_utf8(name)?));
    }
    let others;
    if !committed {
        others = run(
            &b,
            path,
            &["ls-files", "--others", "--exclude-standard", "-z"],
        )?;
        ensure!(others.status.success(), "Cannot list untracked files");
        for name in others.stdout.split(|&c| c == 0).filter(|s| !s.is_empty()) {
            entries.push(("?", std::str::from_utf8(name)?));
        }
    }
    let limited = entries.len() > 500;
    entries.truncate(500);
    let patch = if let Some(name) = file {
        ensure!(
            entries.iter().any(|&(code, p)| p == name && code != "?"),
            "Change unavailable"
        );
        let bytes = diff("--patch", &[name])?;
        ensure!(bytes.len() <= 256 * 1024, "Large patch");
        Some(String::from_utf8_lossy(&bytes).into_owned())
    } else {
        None
    };
    Ok(json!({"entries":entries,"limited":limited,"patch":patch}))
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
        fs::write(topic.join("note"), "revision")?;
        fs::write(topic.join("extra"), "untracked")?;
        assert_eq!(
            changes(path, false, None)?["entries"],
            json!([["M", "note"], ["?", "extra"]])
        );
        assert!(changes(path, false, Some("extra")).is_err());
        assert!(changes(path, false, Some(":(glob)*")).is_err());
        assert!(
            changes(path, false, Some("note"))?["patch"]
                .as_str()
                .unwrap()
                .contains("+revision")
        );
        let branch = changes(path, true, Some("note"))?;
        assert_eq!(branch["entries"], json!([["A", "note"]]));
        assert!(branch["patch"].as_str().unwrap().contains("+draft"));
        fs::write(topic.join("note"), "draft")?;
        fs::remove_file(topic.join("extra"))?;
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
