use anyhow::{Result, ensure};
use std::{fs, os::unix::fs::MetadataExt, path::Path};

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

pub(crate) fn validate_root(root: &Path) -> Result<fs::Metadata> {
    let meta = root.metadata()?;
    ensure!(
        meta.is_dir() && root.canonicalize()?.as_os_str() == root.as_os_str(),
        "Expected physical profile"
    );

    Ok(meta)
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
    use crate::storage;
    use std::os::unix::fs::symlink;

    #[test]
    fn database_must_belong_to_only_one_profile() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().canonicalize()?;
        let other = root.join("other");
        fs::create_dir(&other)?;
        let db = root.join("pages.sqlite");
        let second = other.join("pages.sqlite");
        storage::open(&db)?;
        fs::hard_link(&db, &second)?;
        assert!(storage::open(&second).is_err());
        assert!(validate_profile(&root).is_err());
        fs::remove_file(&second)?;
        storage::open(&db)?;
        Ok(())
    }

    #[test]
    fn verify_physical_profile_before_creating_sqlite() -> Result<()> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("current");
        let link = temp.path().join("link");
        fs::create_dir(&root)?;
        symlink(&root, &link)?;
        for bad in [&link, &root.join("../current"), &link.join("../current")] {
            assert!(storage::open(&bad.join("pages.sqlite")).is_err());
        }
        assert!(!root.join("pages.sqlite").exists());
        storage::open(&root.join("pages.sqlite"))?;
        Ok(())
    }
}
