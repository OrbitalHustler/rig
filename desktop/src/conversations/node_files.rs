//! The window supplies a visible page ID and relative paths only. Never use a
//! conversation cwd, a Git association or a renderer-provided absolute root.
use super::RollbackReader;
use anyhow::{Context, Result, ensure};
use rustix::{
    fs::{Dir, FileType, Mode, OFlags, ResolveFlags, mkdirat, openat2},
    io::Errno,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::Read,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt},
    },
};

const PREVIEW: u64 = 256 * 1024;
const DIRECTORY: OFlags = OFlags::DIRECTORY.union(OFlags::RDONLY);
const RESOLVE: ResolveFlags = ResolveFlags::BENEATH
    .union(ResolveFlags::NO_SYMLINKS)
    .union(ResolveFlags::NO_XDEV);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    node: i64,
    expanded: Vec<String>,
    selected: Option<String>,
    prepare: bool,
}

fn relative(path: &str) -> bool {
    path.len() <= 4095
        && !path.contains('\0')
        && path.split('/').count() <= 32
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | "..") && part.len() <= 255)
}

fn beneath(parent: &File, path: &str, flags: OFlags) -> rustix::io::Result<File> {
    openat2(
        parent,
        path,
        flags | OFlags::CLOEXEC,
        Mode::empty(),
        RESOLVE,
    )
    .map(File::from)
}

fn folder(parent: &File, name: &str, prepare: bool) -> rustix::io::Result<File> {
    if prepare {
        match mkdirat(parent, name, Mode::RWXU) {
            Ok(()) | Err(Errno::EXIST) => (),
            Err(e) => return Err(e),
        }
    }
    let child = beneath(parent, name, DIRECTORY)?;
    // As in launch, even EEXIST may race a creator that has not synced yet.
    if prepare {
        rustix::fs::fsync(parent)?;
    }
    Ok(child)
}

impl Request {
    pub(crate) fn read(self, reader: &RollbackReader) -> Result<Value> {
        ensure!(
            self.node > 0
                && self.expanded.len() <= 32
                && self
                    .expanded
                    .iter()
                    .chain(&self.selected)
                    .all(|p| relative(p)),
            "Invalid files request"
        );
        ensure!(
            crate::pages::visible(&reader.connection()?, self.node)?,
            "Missing node"
        );
        let profile = reader.path.parent().context("Missing profile")?;
        let id = self.node.to_string();
        let path = profile.join("nodes").join(&id);
        let nodes = folder(&File::open(profile)?, "nodes", self.prepare);
        let root = match nodes.and_then(|nodes| folder(&nodes, &id, self.prepare)) {
            Err(Errno::NOENT) if !self.prepare => {
                return Ok(json!({"path":path,"missing":true,"folders":[]}));
            }
            Err(e) => return Err(e.into()),
            Ok(root) => root,
        };
        let mut remaining = 2048usize;
        let mut folders = vec![listing(&root, "", &mut remaining)?];
        for name in self.expanded {
            let list = beneath(&root, &name, DIRECTORY)
                .map_err(anyhow::Error::from)
                .and_then(|dir| listing(&dir, &name, &mut remaining));
            folders.push(list.unwrap_or_else(
                |_| json!({"path":name,"entries":[],"error":"Cannot open folder"}),
            ));
        }
        let preview = self.selected.map(|path| {
            preview(&root, &path)
                .unwrap_or_else(|_| json!({"unavailable":"File unavailable. Retrying…"}))
        });
        Ok(json!({"path":path,"folders":folders,"preview":preview}))
    }
}

fn listing(dir: &File, path: &str, remaining: &mut usize) -> Result<Value> {
    let mut entries = Vec::new();
    let mut partial = false;
    let mut budget = (*remaining).min(512);
    for entry in Dir::read_from(dir)? {
        let entry = entry?;
        if budget == 0 {
            partial = true;
            break;
        }
        *remaining -= 1;
        budget -= 1;
        let Ok(name) = entry.file_name().to_str() else {
            partial = true;
            continue;
        };
        if matches!(name, "." | "..") {
            continue;
        }
        let size = if path.is_empty() { 0 } else { path.len() + 1 };
        if size + name.len() > 4095 || path.split('/').count() >= 32 {
            partial = true;
            continue;
        }
        let directory = entry.file_type() == FileType::Directory;
        entries.push((!directory, name.to_owned()));
    }
    entries.sort_unstable();
    let rows: Vec<_> = entries
        .into_iter()
        .map(|(file, name)| json!({"name":name,"directory":!file}))
        .collect();
    Ok(json!({"path":path,"entries":rows,"partial":partial}))
}

fn preview(root: &File, path: &str) -> Result<Value> {
    // Pin and check type before any open that could talk to a device or pipe.
    let pinned = beneath(root, path, OFlags::PATH)?;
    let meta = pinned.metadata()?;
    ensure!(meta.is_file() && meta.nlink() == 1, "Expected regular file");
    let large = || json!({"unavailable":"File exceeds the 256 KiB preview limit."});
    if meta.len() > PREVIEW {
        return Ok(large());
    }
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
    let mut bytes = Vec::new();
    file.take(PREVIEW + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > PREVIEW {
        return Ok(large());
    }
    Ok(match String::from_utf8(bytes) {
        Ok(text) if !text.contains('\0') => json!({"text":text}),
        _ => json!({"unavailable":"Binary or non-UTF-8 file. No preview available."}),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CoreStore, PageOperation, transport::StoragePeer};
    use std::{fs, os::unix::fs::symlink};

    #[test]
    fn files_require_a_window_and_a_visible_node() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        crate::pages::Pages::open(&dir.join("pages.sqlite"))?;
        let store = CoreStore::open(dir, File::open(dir)?)?;
        let call = |role, node, prepare| {
            PageOperation::NodeFiles {
                request: Request {
                    node,
                    prepare,
                    expanded: vec![],
                    selected: None,
                },
            }
            .execute(&store, role, &|_, _| panic!("published a page change"))
        };
        let db = store.writer()?;
        db.0.execute(
            "INSERT INTO pages(id,token,title,body,position) VALUES(1,'a','First','',1)",
            [],
        )?;
        for role in [StoragePeer::Cli, StoragePeer::Bridge] {
            assert!(call(role, 1, true).is_err());
        }
        assert!(call(StoragePeer::Window, 2, true).is_err());
        assert_eq!(call(StoragePeer::Window, 1, false)?["missing"], true);
        assert!(!dir.join("nodes").exists());
        let root = dir.join("nodes/1");
        assert_eq!(call(StoragePeer::Window, 1, true)?["path"], json!(root));
        assert!(root.is_dir());
        db.0.execute("UPDATE pages SET deleted=1 WHERE id=1", [])?;
        assert!(call(StoragePeer::Window, 1, false).is_err());
        Ok(())
    }

    #[test]
    fn preparation_reports_sync_failure_even_for_an_existing_folder() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let parent = File::open(tmp.path())?;
        // O_PATH supports relative lookup and mkdirat, but cannot be synced.
        let unsyncable = beneath(&parent, ".", OFlags::PATH | OFlags::DIRECTORY)?;
        for name in ["nodes", "1"] {
            assert!(folder(&unsyncable, name, true).is_err());
            assert!(folder(&unsyncable, name, false).is_ok());
            assert!(folder(&unsyncable, name, true).is_err());
            assert!(folder(&parent, name, true).is_ok());
        }
        Ok(())
    }

    #[test]
    fn reads_only_regular_files_beneath_root() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = tmp.path().join("node");
        fs::create_dir_all(root.join("docs"))?;
        let dir = File::open(&root)?;
        for path in [
            "", ".", "..", "/etc", "a/../b", "a/./b", "a/", "b//c", "a\0b",
        ] {
            assert!(!relative(path));
        }
        fs::write(root.join("docs/a.md"), "## One")?;
        assert_eq!(preview(&dir, "docs/a.md")?["text"], "## One");
        let outside = tmp.path().join("private");
        fs::write(&outside, "outside")?;
        symlink(&outside, root.join("link"))?;
        symlink("..", root.join("parent"))?;
        fs::hard_link(&outside, root.join("hard"))?;
        rustix::fs::mkfifoat(&dir, "pipe", Mode::RWXU)?;
        for name in [
            "link",
            "parent/private",
            "hard",
            "pipe",
            "../private",
            "docs",
        ] {
            assert!(preview(&dir, name).is_err(), "{name}");
        }
        assert!(beneath(&dir, "parent", DIRECTORY).is_err());
        fs::write(root.join("bin"), [0, 1, 2])?;
        assert!(preview(&dir, "bin")?["unavailable"].is_string());
        let big = File::create(root.join("big"))?;
        big.set_len(PREVIEW + 1)?;
        assert!(
            preview(&dir, "big")?["unavailable"]
                .as_str()
                .unwrap()
                .contains("256")
        );
        assert_eq!(listing(&dir, "", &mut 3)?["partial"], true);
        Ok(())
    }
}
