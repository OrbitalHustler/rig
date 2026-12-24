//! The old desktop renamed a synced temporary to .chat-UUID.json.
//! Only these final names are published. The schema version is the receipt.
use super::*;
use std::{fs, path::Path};

fn published(dir: &Path, mut visit: impl FnMut(&Path, &str) -> Result<()>) -> Result<()> {
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        if let Some(rig) = path
            .file_name()
            .and_then(|n| n.to_str())
            .and_then(|n| n.strip_prefix(".chat-"))
            .and_then(|n| n.strip_suffix(".json"))
            .filter(|id| valid_uuid(id))
        {
            visit(&path, rig)?;
        }
    }
    Ok(())
}

pub(crate) fn import(db: &Connection) -> Result<()> {
    let Some(dir) = db
        .path()
        .and_then(|p| Path::new(p).parent())
        .filter(|p| !p.as_os_str().is_empty())
    else {
        return Ok(());
    };
    published(dir, |path, rig| {
        let copy: Value = serde_json::from_reader(fs::File::open(path)?)?;
        let text = copy["text"].as_str().context("Missing recovery text")?;
        let b = lane::binding(db, rig)?;
        if copy["state"] == "editing" {
            return save(db, rig, text);
        }
        let request = Send {
            rig: rig.into(),
            client: copy["client"]
                .as_str()
                .context("Missing recovery client")?
                .into(),
            source: Source::Window,
            reply_to: None,
            mode: Mode::Later,
            text: text.into(),
        };
        request.validate()?;
        let view = lane::observed(db, rig)?.current.view;
        db.execute(
            "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
                    VALUES(?,?,?,?,?,unixepoch(),'unknown')",
            params![
                request.client,
                rig,
                serde_json::to_string(&b)?,
                serde_json::to_string(&request)?,
                serde_json::to_string(&view)?
            ],
        )?;
        Ok(())
    })
    .context("Cannot import a saved Codex reply")
}

// Run under the profile lock after commit, also after a crash during retirement.
// Keep the originals out of the old writer's namespace on a later downgrade.
pub(crate) fn retire(dir: &Path) -> Result<()> {
    published(dir, |path, _| {
        fs::rename(path, path.with_extension("imported"))?;
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    })
}
