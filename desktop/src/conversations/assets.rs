//! Headless windows transfer bounded assets through Core. A client path
//! never selects the profile or authorizes following a link outside it.
use super::node_files::{beneath, folder, relative};
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rustix::fs::{Mode, OFlags, openat};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Write},
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum Asset {
    Screenshot { key: String, png: Option<String> },
    PreviewFile { path: PathBuf, content: bool },
}

impl Asset {
    pub fn execute(self, profile: &Path) -> Result<Value> {
        let root = File::open(profile)?;
        match self {
            Self::PreviewFile { path, content } => {
                let rel = path.strip_prefix(profile)?.to_str().unwrap_or_default();
                ensure!(
                    relative(rel)
                        && matches!(rel.split('/').next(), Some("nodes" | "conversations"))
                );
                let f = beneath(&root, rel, OFlags::RDONLY | OFlags::NONBLOCK)?;
                let m = f.metadata()?;
                ensure!(m.is_file() && m.nlink() == 1);
                let version = format!("{}:{}:{}:{}", m.ino(), m.ctime(), m.ctime_nsec(), m.len());
                let data = content
                    .then(|| bytes(f, 16 << 20))
                    .transpose()?
                    .map(|v| STANDARD.encode(v));
                Ok(json!({ "version":version,"data":data }))
            }
            Self::Screenshot { key, png } => {
                ensure!(key.len() == 96 && key.bytes().all(|b| b.is_ascii_hexdigit()));
                let dir = folder(&root, "screenshots", png.is_some())?;
                let name = format!("{key}.png");
                let data = match &png {
                    Some(s) => STANDARD.decode(s)?,
                    None => bytes(
                        beneath(&dir, &name, OFlags::RDONLY | OFlags::NONBLOCK)?,
                        8 << 20,
                    )?,
                };
                ensure!(
                    data.len() <= 8 << 20
                        && data.starts_with(b"\x89PNG\r\n\x1a\n")
                        && hex_digest(&data) == key[32..]
                );
                if png.is_some() {
                    let mut out = File::from(openat(
                        &dir,
                        name,
                        OFlags::CREATE | OFlags::EXCL | OFlags::WRONLY | OFlags::CLOEXEC,
                        Mode::RUSR | Mode::WUSR,
                    )?);
                    out.write_all(&data)?;
                    out.sync_all()?;
                    dir.sync_all()?;
                    Ok(Value::Null)
                } else {
                    Ok(json!(STANDARD.encode(data)))
                }
            }
        }
    }
}
fn hex_digest(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
pub(super) fn bytes(f: File, max: u64) -> Result<Vec<u8>> {
    ensure!(f.metadata()?.is_file());
    let mut v = Vec::new();
    f.take(max + 1).read_to_end(&mut v)?;
    ensure!(v.len() as u64 <= max);
    Ok(v)
}
