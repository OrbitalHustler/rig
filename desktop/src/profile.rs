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
}

// Only absence denotes an unmarked profile. An invalid record must also
// block access to canonical external sessions that survive a database copy.
pub fn validate_profile(root: &Path) -> Result<()> {
    validate_root(root)?;
    database_metadata(&root.join("pages.sqlite"))?;
    Ok(())
}

pub(crate) fn database_metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    let meta = match path.symlink_metadata() {
        Ok(meta) => meta,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    ensure!(
        meta.is_file() && meta.nlink() == 1,
        "Expected a private database"
    );
    Ok(Some(meta))
}

pub(crate) fn validate_root(root: &Path) -> Result<Option<String>> {
    ensure!(
        root.is_dir() && root.canonicalize()?.as_os_str() == root.as_os_str(),
        "Expected physical profile"
    );

    let file = match fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(root.join(".rig-profile.json"))
    {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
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
            && crate::valid_uuid(&m.id)
            && m.id.as_bytes()[14] == b'4'
            && matches!(m.id.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
            && m.id == m.id.to_ascii_lowercase()
            && m.inode == root.metadata()?.ino().to_string(),
        "Invalid profile identity"
    );
    Ok(Some(m.id))
}

// SQLite checks the file itself with NOFOLLOW. Reject redirects in its
// parent before opening or creating anything.
pub(crate) fn database(path: &Path) -> Result<PathBuf> {
    let path = std::path::absolute(path)?;
    validate_root(path.parent().context("Missing profile directory")?)?;
    database_metadata(&path)?;
    Ok(path)
}

pub(super) fn directory(cwd: &str) -> bool {
    let path = Path::new(cwd);
    path.is_absolute()
        && path.is_dir()
        && path.canonicalize().is_ok_and(|p| p.to_str() == Some(cwd))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pages::Pages;
    use std::os::unix::fs::{PermissionsExt, symlink};

    #[test]
    fn database_must_belong_to_only_one_profile() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let other = root.join("other");
        fs::create_dir(&other)?;
        let db = root.join("pages.sqlite");
        let second = other.join("pages.sqlite");
        Pages::open(&db)?;
        fs::hard_link(&db, &second)?;
        assert!(Pages::open(&second).is_err());
        assert!(validate_profile(&root).is_err());
        fs::remove_file(&second)?;
        Pages::open(&db)?;
        Ok(())
    }

    #[test]
    fn verify_physical_profile_before_creating_sqlite() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("current");
        let copy = temp.path().join("copy");
        let link = temp.path().join("link");
        fs::create_dir(&root)?;
        fs::create_dir(&copy)?;
        symlink(&root, &link)?;
        let record = root.join(".rig-profile.json");
        let mut marker = serde_json::json!({"version":1,"id":crate::uuid()?,
            "inode":root.metadata()?.ino().to_string()});
        fs::write(&record, marker.to_string())?;
        fs::set_permissions(&record, fs::Permissions::from_mode(0o600))?;
        fs::copy(&record, copy.join(".rig-profile.json"))?;
        for bad in [
            &copy,
            &link,
            &root.join("../current"),
            &link.join("../current"),
        ] {
            assert!(Pages::open(&bad.join("pages.sqlite")).is_err());
        }
        assert!(!copy.join("pages.sqlite").exists());
        assert!(!root.join("pages.sqlite").exists());
        Pages::open(&root.join("pages.sqlite"))?;
        marker["aliases"] = serde_json::json!([link]);
        fs::write(&record, marker.to_string())?;
        assert!(validate_profile(&root).is_err());
        fs::remove_file(&record)?;
        symlink("missing", &record)?;
        assert!(validate_profile(&root).is_err());
        Ok(())
    }
}
