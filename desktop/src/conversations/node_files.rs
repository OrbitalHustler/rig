//! The window supplies a visible page ID and relative paths only. Never use a
//! conversation cwd, a Git association or a renderer-provided absolute root.
use super::RollbackReader;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use image::ImageFormat;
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
    known: Option<String>,
    transfer: Option<Transfer>,
}

pub(super) fn relative(path: &str) -> bool {
    path.len() <= 4095
        && !path.contains('\0')
        && path.split('/').count() <= 32
        && path
            .split('/')
            .all(|part| !matches!(part, "" | "." | "..") && part.len() <= 255)
}

pub(super) fn beneath(parent: &File, path: &str, flags: OFlags) -> rustix::io::Result<File> {
    openat2(
        parent,
        path,
        flags | OFlags::CLOEXEC,
        Mode::empty(),
        RESOLVE,
    )
    .map(File::from)
}

pub(super) fn folder(parent: &File, name: &str, prepare: bool) -> rustix::io::Result<File> {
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

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Transfer {
    Upload { name: String, data: String },
    Download { path: String },
}

impl Transfer {
    fn run(self, root: &File) -> Result<Value> {
        const LIMIT: u64 = 16 << 20;
        match self {
            Self::Upload { name, data } => {
                use std::io::Write;
                ensure!(
                    relative(&name)
                        && !name.contains('/')
                        && !name.starts_with('.')
                        && !name.chars().any(char::is_control)
                );
                let bytes = STANDARD.decode(data)?;
                ensure!(bytes.len() as u64 <= LIMIT);
                // Keep creation relative to the pinned folder across renames.
                let dir = std::path::PathBuf::from(format!("/proc/self/fd/{}", root.as_raw_fd()));
                let mut stage = tempfile::NamedTempFile::new_in(&dir)?;
                stage.write_all(&bytes)?;
                stage.as_file().sync_all()?;
                stage.persist_noclobber(dir.join(name))?;
                root.sync_all()?;
                Ok(Value::Null)
            }
            Self::Download { path } => {
                ensure!(relative(&path));
                let f = beneath(root, &path, OFlags::RDONLY | OFlags::NONBLOCK)?;
                let meta = f.metadata()?;
                ensure!(meta.is_file() && meta.nlink() == 1);
                Ok(json!(STANDARD.encode(super::assets::bytes(f, LIMIT)?)))
            }
        }
    }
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
            Err(Errno::NOENT) if !self.prepare && self.transfer.is_none() => {
                return Ok(json!({"path":path,"missing":true,"folders":[]}));
            }
            Err(e) => return Err(e.into()),
            Ok(root) => root,
        };
        if let Some(transfer) = self.transfer {
            return transfer.run(&root);
        }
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
            preview(&root, &path, self.known.as_deref())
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

fn preview(root: &File, path: &str, known: Option<&str>) -> Result<Value> {
    // Pin and check type before any open that could talk to a device or pipe.
    let pinned = beneath(root, path, OFlags::PATH)?;
    let meta = pinned.metadata()?;
    ensure!(meta.is_file() && meta.nlink() == 1, "Expected regular file");
    // Polls still check visibility, containment and the pinned file on each read.
    let version = format!(
        "{}:{}:{}:{}",
        meta.ino(),
        meta.ctime(),
        meta.ctime_nsec(),
        meta.len()
    );
    if known == Some(&version) {
        return Ok(json!({"unchanged":true}));
    }
    let mut file = File::options()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(format!("/proc/self/fd/{}", pinned.as_raw_fd()))?;
    // Inspect only the signature before granting the larger raster budget.
    let mut bytes = Vec::new();
    file.by_ref().take(32).read_to_end(&mut bytes)?;
    let image = image::guess_format(&bytes).ok().filter(|format| {
        // A two-byte BM prefix alone also matches ordinary text.
        if *format == ImageFormat::Bmp {
            return bytes.get(6..10) == Some(&[0; 4]);
        }
        matches!(
            format,
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::Gif
                | ImageFormat::WebP
                | ImageFormat::Avif
        )
    });
    let limit = if image.is_some() {
        4 * 1024 * 1024
    } else {
        PREVIEW
    };
    let large =
        || json!({"unavailable":format!("File exceeds the {} KiB preview limit.",limit/1024)});
    if meta.len() > limit {
        return Ok(large());
    }
    file.take(limit + 1 - bytes.len() as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Ok(large());
    }
    if let Some(format) = image {
        return Ok(
            json!({"image":format!("data:{};base64,{}",format.to_mime_type(),STANDARD.encode(bytes)), "version":version}),
        );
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
    fn explicit_transfers_pin_the_folder_and_never_overwrite() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let root = File::open(tmp.path())?;
        let upload = |name: &str| {
            Transfer::Upload {
                name: name.into(),
                data: STANDARD.encode(b"remote"),
            }
            .run(&root)
        };
        let download = |path: &str| Transfer::Download { path: path.into() }.run(&root);
        upload("example.txt")?;
        assert_eq!(download("example.txt")?, STANDARD.encode(b"remote"));
        assert!(upload("example.txt").is_err());
        assert!(upload("../escape").is_err());
        symlink("example.txt", tmp.path().join("link"))?;
        assert!(download("link").is_err());
        Ok(())
    }

    #[test]
    fn files_require_a_window_and_a_visible_node() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path();
        crate::pages::Pages::open(&dir.join("pages.sqlite"))?;
        let store = CoreStore::open(dir, File::open(dir)?)?;
        let call = |role, node, prepare| {
            PageOperation::NodeFiles {
                request: Request {
                    known: None,
                    transfer: None,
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
        assert_eq!(preview(&dir, "docs/a.md", None)?["text"], "## One");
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
            assert!(preview(&dir, name, None).is_err(), "{name}");
        }
        assert!(beneath(&dir, "parent", DIRECTORY).is_err());
        fs::write(root.join("bin"), [0, 1, 2])?;
        assert!(preview(&dir, "bin", None)?["unavailable"].is_string());
        fs::write(root.join("notes"), "BMP file notes")?;
        assert_eq!(preview(&dir, "notes", None)?["text"], "BMP file notes");
        let png = root.join("photo");
        fs::write(&png, b"\x89PNG\r\n\x1a\n")?;
        File::options()
            .write(true)
            .open(&png)?
            .set_len(PREVIEW + 1)?;
        let first = preview(&dir, "photo", None)?;
        assert!(
            first["image"]
                .as_str()
                .unwrap()
                .starts_with("data:image/png;base64,")
        );
        let known = first["version"].as_str();
        assert_eq!(preview(&dir, "photo", known)?["unchanged"], true);
        fs::write(png, "changed")?;
        assert_eq!(preview(&dir, "photo", known)?["text"], "changed");
        let oversized = File::create(root.join("large.png"))?;
        std::io::Write::write_all(&mut &oversized, b"\x89PNG\r\n\x1a\n")?;
        oversized.set_len(4 * 1024 * 1024 + 1)?;
        assert!(preview(&dir, "large.png", None)?["unavailable"].is_string());
        let big = File::create(root.join("big"))?;
        big.set_len(PREVIEW + 1)?;
        assert!(
            preview(&dir, "big", None)?["unavailable"]
                .as_str()
                .unwrap()
                .contains("256")
        );
        assert_eq!(listing(&dir, "", &mut 3)?["partial"], true);
        Ok(())
    }
}
