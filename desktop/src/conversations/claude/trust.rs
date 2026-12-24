// Claude Code 2.1.353 uses a sibling lock directory and atomic replacement.
// Only edit the three objects on the trust path. Keep unrelated values verbatim.
use super::Profile;
use anyhow::{Context, Result, ensure};
use serde::de::{Deserializer, MapAccess, Visitor};
use serde_json::value::{RawValue, to_raw_value};
use std::{collections::BTreeMap, fs, io::ErrorKind, os::unix::fs::MetadataExt, path::Path};

const MAX_BYTES: u64 = 16 * 1024 * 1024;
type Object = BTreeMap<String, Box<RawValue>>;

fn object(bytes: &[u8]) -> Result<Object> {
    struct Unique;
    impl<'de> Visitor<'de> for Unique {
        type Value = Object;
        fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
            f.write_str("a JSON object")
        }
        fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Object, A::Error> {
            let mut fields = Object::new();
            while let Some((key, value)) = map.next_entry()? {
                if fields.insert(key, value).is_some() {
                    return Err(serde::de::Error::custom("duplicate config field"));
                }
            }
            Ok(fields)
        }
    }
    let mut parser = serde_json::Deserializer::from_slice(bytes);
    let result = parser.deserialize_map(Unique)?;
    parser.end()?;
    Ok(result)
}

fn nested(parent: &Object, key: &str) -> Result<Object> {
    parent
        .get(key)
        .map_or_else(|| Ok(Object::new()), |v| object(v.get().as_bytes()))
}

fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    let meta = match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        result => result?,
    };
    ensure!(
        meta.is_file() && meta.nlink() == 1 && meta.len() <= MAX_BYTES,
        "Invalid config file"
    );
    Ok(Some(fs::read(path)?))
}

fn merge(path: &Path, trust_root: &str) -> Result<()> {
    let original = read(path)?;
    let mut config = object(original.as_deref().unwrap_or(b"{}"))?;
    let mut projects = nested(&config, "projects")?;
    let mut project = nested(&projects, trust_root)?;
    const TRUST: &str = "hasTrustDialogAccepted";
    if let Some(flag) = project.get(TRUST)
        && serde_json::from_str::<bool>(flag.get())?
    {
        return Ok(());
    }
    project.insert(TRUST.into(), to_raw_value(&true)?);
    projects.insert(trust_root.into(), to_raw_value(&project)?);
    config.insert("projects".into(), to_raw_value(&projects)?);

    let directory = path.parent().context("Missing account directory")?;
    let mut temp = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(&mut temp, &config)?;
    ensure!(
        temp.as_file().metadata()?.len() <= MAX_BYTES,
        "Config too large"
    );
    temp.as_file().sync_all()?;
    ensure!(read(path)? == original, "Config changed");
    if original.is_some() {
        // Rename only needs directory access. Require actual write access
        // to the original personal file as well, without truncating it.
        let existing = fs::OpenOptions::new().write(true).open(path)?.metadata()?;
        ensure!(
            existing.uid() == temp.as_file().metadata()?.uid() && existing.mode() & 0o200 != 0,
            "Config must be writable by its owner"
        );
        temp.persist(path)?;
    } else {
        temp.persist_noclobber(path)?;
    }
    fs::File::open(directory)?.sync_all()?;
    Ok(())
}

pub(crate) fn ensure_trust(profile: &Profile, trust_root: &str) -> Result<()> {
    let root = Path::new(&profile.root);
    let filename = match root.join(".config.json").symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => ".claude.json",
        result => {
            result?;
            ".config.json"
        }
    };
    let lock = root.join(format!("{filename}.lock"));
    fs::create_dir(&lock)?;
    let result = merge(&root.join(filename), trust_root);
    fs::remove_dir(lock)?;
    result
}
