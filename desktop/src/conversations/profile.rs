// The mover owns the ordered list. A copied marker or an arbitrary symlink
// cannot establish continuity. Local paths must stay stable during a request.
use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use std::{
    fs,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Marker {
    version: u8,
    id: String,
    inode: String,
    aliases: Vec<PathBuf>,
}

// Only absence denotes an unmoved profile. An invalid record must also
// block access to canonical external sessions that survive a database copy.
fn aliases(root: &Path) -> Result<Vec<PathBuf>> {
    let file = match fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(root.join(".rig-profile.json"))
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let meta = file.metadata()?;
    ensure!(
        meta.is_file()
            && meta.nlink() == 1
            && meta.uid() == unsafe { libc::getuid() }
            && meta.mode() & 0o7777 == 0o600
            && meta.len() <= 65536,
        "Invalid profile marker"
    );
    let m: Marker = serde_json::from_reader(std::io::BufReader::new(file))?;
    ensure!(
        m.version == 1
            && super::valid_uuid(&m.id)
            && m.id.as_bytes()[14] == b'4'
            && matches!(m.id.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
            && m.id == m.id.to_ascii_lowercase()
            && m.inode == root.metadata()?.ino().to_string()
            && (1..=16).contains(&m.aliases.len()),
        "Invalid profile identity"
    );
    let paths = m.aliases;
    let mut target = root;
    for path in paths.iter().rev() {
        let parent = path.parent().context("Missing alias parent")?;
        ensure!(
            parent
                .canonicalize()?
                .join(path.file_name().context("Invalid alias")?)
                .as_os_str()
                == path.as_os_str()
                && path.read_link()?.as_os_str() == target.as_os_str()
                && path.canonicalize()?.as_os_str() == root.as_os_str(),
            "Broken profile alias"
        );
        target = path;
    }
    Ok(paths)
}

pub fn profile_alias(root: &Path, old: &Path) -> bool {
    aliases(root).is_ok_and(|paths| paths.iter().any(|a| a.as_os_str() == old.as_os_str()))
}

// Only translate the registered profile component. In particular never
// canonicalize the SQLite file itself, which must still pass NOFOLLOW.
pub(super) fn database(path: &Path) -> Result<PathBuf> {
    let dir = path.parent().context("Missing profile directory")?;
    let root = if dir.as_os_str().is_empty() {
        std::env::current_dir()?
    } else {
        dir.canonicalize()?
    };
    if !dir.is_symlink() {
        aliases(&root)?;
        return Ok(path.into());
    }
    ensure!(
        profile_alias(&root, dir) && dir.join("pages.sqlite").as_os_str() == path.as_os_str(),
        "Unverified profile alias"
    );
    Ok(root.join("pages.sqlite"))
}

fn spellings(root: &Path, physical: &Path) -> Result<Vec<PathBuf>> {
    let suffix = physical.strip_prefix(root)?;
    let mut paths = aliases(root)?;
    if !suffix.as_os_str().is_empty() {
        for path in &mut paths {
            path.push(suffix);
        }
    }
    Ok(paths)
}

pub(super) fn directory(db: &rusqlite::Connection, saved: &str) -> Result<String> {
    let path = Path::new(saved);
    let physical = path.canonicalize()?;
    ensure!(physical.is_dir(), "Missing directory");
    let root = super::profile_directory(Path::new(db.path().context("Missing database")?))?;
    if path.as_os_str() != physical.as_os_str() {
        ensure!(
            spellings(&root, &physical)?
                .iter()
                .any(|p| p.to_str() == Some(saved)),
            "Directory changed"
        );
    }
    Ok(physical.to_str().context("Invalid directory")?.into())
}

// Only a verified moved link can gain another native spelling. Cold Codex
// turns may publish an intermediate location after a subsequent move.
pub(super) fn matches_cwd(saved: &str, observed: &str) -> bool {
    if saved == observed {
        return true;
    }
    let path = Path::new(saved);
    let Some(alias) = path.ancestors().find(|a| a.is_symlink()) else {
        return false;
    };
    let (Ok(root), Ok(physical)) = (alias.canonicalize(), path.canonicalize()) else {
        return false;
    };
    let Ok(paths) = spellings(&root, &physical) else {
        return false;
    };
    paths.iter().any(|p| p.to_str() == Some(saved))
        && (physical.to_str() == Some(observed)
            || paths.iter().any(|p| p.to_str() == Some(observed)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn only_the_registered_node_survives_multiple_moves() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("current");
        let first = temp.path().join("first");
        let second = temp.path().join("second");
        let extra = temp.path().join("other");
        let dbpath = root.join("pages.sqlite");
        let node = root.join("nodes/1");
        fs::create_dir_all(&node)?;
        let db = rusqlite::Connection::open(&dbpath)?;
        symlink(&root, &second)?;
        symlink(&second, &first)?;
        symlink(&root, &extra)?;
        let saved = first.join("nodes/1");
        let saved = saved.to_str().unwrap();
        assert!(directory(&db, saved).is_err());
        let record = root.join(".rig-profile.json");
        fs::write(
            &record,
            serde_json::json!({"version":1,"id":super::super::uuid()?,
            "inode":root.metadata()?.ino().to_string(),"aliases":[first,second]})
            .to_string(),
        )?;
        fs::set_permissions(&record, fs::Permissions::from_mode(0o600))?;
        assert_eq!(directory(&db, saved)?, node.to_str().unwrap());
        assert_eq!(database(&first.join("pages.sqlite"))?, dbpath);
        for dir in [&root, &first, &second] {
            assert!(matches_cwd(saved, dir.join("nodes/1").to_str().unwrap()));
            assert!(!matches_cwd(saved, dir.join("nodes/2").to_str().unwrap()));
        }
        assert!(!matches_cwd(saved, extra.join("nodes/1").to_str().unwrap()));
        assert!(database(&extra.join("pages.sqlite")).is_err());
        assert!(directory(&db, &format!("{saved}/../1")).is_err());
        fs::rename(&node, root.join("nodes/2"))?;
        symlink("2", &node)?;
        assert!(directory(&db, saved).is_err());
        fs::remove_file(&first)?;
        symlink(&root, &first)?;
        assert!(!profile_alias(&root, &first));
        assert!(database(&dbpath).is_err());
        fs::remove_file(&record)?;
        symlink("missing", &record)?;
        assert!(database(&dbpath).is_err());
        Ok(())
    }
}
