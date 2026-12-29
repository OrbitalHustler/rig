use super::generation;
use crate::transport::Refusal;
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::{Connection, params};
use rustix::fs::{CWD, Dir, Mode, OFlags, RenameFlags, ResolveFlags, openat2, renameat_with};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs::{self, File},
    io::{Read, Write},
    os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    path::Path,
};

// Leave ample room under the storage frame limit, even with JSON escapes.
const BYTES: usize = 16 * 1024 * 1024;
const ENTRIES: usize = 2048;
const PATH_BYTES: usize = 1024;

#[derive(Deserialize)]
struct Manifest {
    id: String,
    version: String,
    name: Option<String>,
    format: i64,
    #[serde(default, deserialize_with = "command")]
    command: Option<Vec<String>>,
}

fn command<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Vec<String>>, D::Error> {
    Vec::deserialize(deserializer).map(Some)
}

#[derive(Deserialize, Serialize, PartialEq)]
struct Entry {
    bytes: String,
    executable: bool,
}

#[derive(Deserialize, Serialize, PartialEq, Default)]
pub struct Bundle {
    files: BTreeMap<String, Entry>,
}

fn release_key(s: &str) -> bool {
    s.len() <= 255
        && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._+-".contains(&b))
}

impl Bundle {
    pub(super) fn read(source: &Path) -> Result<Self> {
        let root = File::from(
            openat2(
                CWD,
                source,
                OFlags::DIRECTORY | OFlags::CLOEXEC,
                Mode::empty(),
                ResolveFlags::NO_SYMLINKS,
            )
            .context("Expected a local bundle directory without links")?,
        );
        let mut bundle = Self::default();
        let mut entries = ENTRIES;
        let mut remaining = BYTES;
        bundle.collect(root, "", &mut entries, &mut remaining)?;
        Ok(bundle)
    }

    fn collect(
        &mut self,
        dir: File,
        prefix: &str,
        entries: &mut usize,
        remaining: &mut usize,
    ) -> Result<()> {
        for child in Dir::read_from(&dir)? {
            let child = child?;
            let name = child.file_name().to_str()?;
            if matches!(name, "." | "..") {
                continue;
            }
            *entries = entries
                .checked_sub(1)
                .context("Too many app bundle entries")?;
            let path = format!("{prefix}{name}");
            ensure!(
                path.len() <= PATH_BYTES
                    && !name.contains('\\')
                    && !name.chars().any(char::is_control),
                "Invalid app bundle path"
            );
            let file = File::from(
                openat2(
                    &dir,
                    name,
                    OFlags::CLOEXEC | OFlags::NONBLOCK | OFlags::NOCTTY,
                    Mode::empty(),
                    ResolveFlags::NO_SYMLINKS,
                )
                .context("App bundles cannot contain links or special files")?,
            );
            let meta = file.metadata()?;
            if meta.is_dir() {
                ensure!(
                    path.matches('/').count() < 32,
                    "App bundle is too deeply nested"
                );
                self.collect(file, &format!("{path}/"), entries, remaining)?;
            } else {
                ensure!(
                    meta.is_file() && meta.nlink() == 1,
                    "Expected regular files without links"
                );
                let mut bytes = Vec::new();
                file.take((*remaining + 1) as u64).read_to_end(&mut bytes)?;
                *remaining = remaining
                    .checked_sub(bytes.len())
                    .context("App bundle exceeds 16 MiB")?;
                self.files.insert(
                    path,
                    Entry {
                        bytes: STANDARD.encode(bytes),
                        executable: meta.mode() & 0o111 != 0,
                    },
                );
            }
        }
        Ok(())
    }

    fn manifest(&self) -> Result<Manifest> {
        ensure!(
            self.files.contains_key("frontend/index.html"),
            "Missing frontend/index.html"
        );
        let file = self.files.get("rig.json").context("Missing rig.json")?;
        let m: Manifest =
            serde_json::from_slice(&STANDARD.decode(&file.bytes)?).context("Invalid rig.json")?;
        ensure!(
            release_key(&m.id)
                && release_key(&m.version)
                && m.format.unsigned_abs() <= 9_007_199_254_740_991,
            "Invalid app ID, version or format"
        );
        if let Some(name) = &m.name {
            ensure!(
                !name.trim().is_empty() && !name.chars().any(char::is_control),
                "Invalid app name"
            );
        }
        if let Some(command) = &m.command {
            ensure!(
                command.first().is_some_and(|s| !s.is_empty())
                    && command.iter().all(|s| !s.contains('\0')),
                "Invalid app command"
            );
        }
        Ok(m)
    }

    fn stage(&self, root: &Path) -> Result<()> {
        let mut directories = BTreeSet::new();
        for (name, entry) in &self.files {
            let path = root.join(name);
            let parent = path.parent().unwrap();
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)?;
            directories.extend(
                parent
                    .ancestors()
                    .take_while(|dir| dir.starts_with(root))
                    .map(Path::to_owned),
            );
            let mut file = File::options()
                .write(true)
                .create_new(true)
                .mode(if entry.executable { 0o700 } else { 0o600 })
                .open(path)?;
            file.write_all(&STANDARD.decode(&entry.bytes)?)?;
            file.sync_all()?;
        }
        for dir in directories.into_iter().rev() {
            File::open(dir)?.sync_all()?;
        }
        Ok(())
    }

    // Publish before registration. A retry after an interrupted rename must
    // compare the entire tree and sync its parents, even if no copy is needed.
    fn publish(&self, profile: &Path, generation: &str, m: &Manifest) -> Result<()> {
        let parent = profile
            .join("apps")
            .join(generation)
            .join("versions")
            .join(&m.id);
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&parent)?;
        let release = parent.join(&m.version);
        let stage = tempfile::Builder::new()
            .prefix(".install-")
            .tempdir_in(&parent)?;
        self.stage(stage.path())?;
        match renameat_with(CWD, stage.path(), CWD, &release, RenameFlags::NOREPLACE) {
            Ok(()) => {
                let _ = stage.keep();
            }
            Err(rustix::io::Errno::EXIST) => {
                ensure!(
                    Self::read(&release)? == *self,
                    "Different content already exists for this app version"
                );
            }
            Err(error) => return Err(error.into()),
        }
        for dir in parent.ancestors().take_while(|d| d.starts_with(profile)) {
            File::open(dir)?.sync_all()?;
        }
        Ok(())
    }

    pub(super) fn install(self, db: &Connection) -> Result<Value> {
        let m = self.manifest().map_err(|e| Refusal(e.to_string()))?;
        let profile = Path::new(db.path().context("Missing profile")?)
            .parent()
            .context("Missing profile")?;
        self.publish(profile, &generation(db)?, &m)
            .map_err(|e| Refusal(format!("Could not publish app release. {e}")))?;
        let command = m
            .command
            .map(|args| serde_json::to_string(&args))
            .transpose()?;
        db.execute(
            "INSERT INTO app_releases(id,version,name,format,command) VALUES(?,?,?,?,?)
                    ON CONFLICT(id,version) DO NOTHING",
            params![
                m.id,
                m.version,
                m.name.as_ref().unwrap_or(&m.id),
                m.format,
                command
            ],
        )?;
        Ok(json!({"id":m.id,"version":m.version,"status":"installed"}))
    }
}

#[test]
fn interrupted_install_cannot_register_a_different_tree() -> Result<()> {
    let source = tempfile::tempdir()?;
    let path = source.path();
    fs::write(
        path.join("rig.json"),
        r#"{"id":"static","version":"1","format":1}"#,
    )?;
    fs::create_dir(path.join("frontend"))?;
    fs::write(path.join("frontend/index.html"), b"first")?;
    let original = Bundle::read(path)?;
    let profile = tempfile::tempdir()?;
    let db_path = profile.path().join("pages.sqlite");
    let pages = crate::pages::Pages::open(&db_path)?;
    let selected = generation(&pages.0)?;
    // Stop at the publication boundary, before the SQLite insert.
    original.publish(profile.path(), &selected, &original.manifest()?)?;
    drop(pages);

    let db = crate::pages::Pages::open(&db_path)?.0;
    assert_eq!(generation(&db)?, selected);
    fs::write(path.join("extra"), b"second")?;
    let error = Bundle::read(path)?.install(&db).unwrap_err();
    assert!(error.is::<Refusal>());
    assert_eq!(super::catalog(&db)?["releases"], json!([]));
    original.install(&db)?;
    assert_eq!(super::catalog(&db)?["releases"][0]["approved"], false);
    Ok(())
}
