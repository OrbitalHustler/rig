use anyhow::{Context, Result, bail, ensure};
use rig_pages::PageCommand;
use std::{io, path::PathBuf};

pub(super) const USAGE: &str = "rig page VERB [ID] --profile DIR [OPTIONS]
  tree [--root ID [--depth N]]  (IDs, titles and parents, depth 0 is the root)
  read ID  (includes body and revision)
  history ID [--before REV]
  version ID --revision N
  revert ID --to N --revision CURRENT
  create [--parent ID] [--title TEXT]
  append ID
  write ID --revision N [--title TEXT]
  move ID --tree-version N [--parent ID] [--before ID]
  delete ID --tree-version N
  restore ID --tree-version N
Create, append and write read UTF-8 stdin through EOF, including empty input.
Use rig node as an alias. Add --reason TEXT to create, append, write or revert (required for Rig agents).
Use --request-id UUID on mutations to recover a lost reply with identical arguments and input.
Use revision from read, treeVersion and undo ID from tree.";

fn number(text: &str, name: &str, minimum: i64) -> Result<i64> {
    text.parse::<i64>()
        .ok()
        .filter(|n| (minimum..=9_007_199_254_740_991).contains(n))
        .with_context(|| format!("Invalid {name}"))
}

pub(super) struct Input {
    pub profile: PathBuf,
    pub command: PageCommand,
    pub reason: Option<String>,
    pub request: Option<String>,
}
pub(super) fn parse(args: &[&str]) -> Result<Input> {
    let mut args = args.iter().copied();
    let verb = args.next().context(USAGE)?;
    let id = match verb {
        "tree" | "create" => None,
        "history" | "version" | "revert" | "read" | "append" | "write" | "move" | "delete"
        | "restore" => Some(number(args.next().context(USAGE)?, "page ID", 1)?),
        _ => bail!(USAGE),
    };
    let mut request = None;
    let mutation = matches!(
        verb,
        "create" | "append" | "write" | "revert" | "move" | "delete" | "restore"
    );
    let mut profile = None;
    let mut root = None;
    let mut depth = None;
    let mut parent = None;
    let mut title = None;
    let mut before = None;
    let mut reason = None;
    let mut to = None;
    let mut revision = None;
    let mut tree_version = None;
    while let Some(flag) = args.next() {
        let value = args
            .next()
            .with_context(|| format!("Missing value for {flag}"))?;
        match (verb, flag) {
            (_, "--request-id")
                if mutation && request.is_none() && rig_pages::valid_uuid(value) =>
            {
                request = Some(value.to_owned())
            }
            (_, "--profile") if profile.is_none() && !value.is_empty() => {
                profile = Some(PathBuf::from(value))
            }
            ("tree", "--root") if root.is_none() => root = Some(number(value, "root ID", 1)?),
            ("tree", "--depth") if depth.is_none() => depth = Some(number(value, "depth", 0)?),
            ("create" | "move", "--parent") if parent.is_none() => {
                parent = Some(number(value, "parent ID", 1)?)
            }
            ("create" | "write", "--title") if title.is_none() => title = Some(value.to_owned()),
            ("move", "--before") if before.is_none() => {
                before = Some(number(value, "sibling ID", 1)?)
            }
            ("create" | "append" | "write" | "revert", "--reason") if reason.is_none() => {
                reason = Some(value.to_owned())
            }
            ("history", "--before") if before.is_none() => {
                before = Some(number(value, "revision", 1)?)
            }
            ("revert", "--to") if to.is_none() => to = Some(number(value, "revision", 1)?),
            ("write" | "version" | "revert", "--revision") if revision.is_none() => {
                revision = Some(number(value, "revision", 1)?)
            }
            ("move" | "delete" | "restore", "--tree-version") if tree_version.is_none() => {
                tree_version = Some(number(value, "tree version", 0)?)
            }
            _ => bail!("Invalid or repeated option {flag}\n{USAGE}"),
        }
    }
    let profile = profile.context("Missing --profile DIR")?;
    ensure!(profile.is_absolute(), "Expected absolute --profile DIR");
    let body = || io::read_to_string(io::stdin().lock()).context("Cannot read UTF-8 page body");
    let version = || tree_version.context("Missing --tree-version N");
    let command = match (verb, id) {
        ("tree", None) => match root {
            Some(root) => PageCommand::Subtree { root, depth },
            None => {
                ensure!(depth.is_none(), "--depth requires --root ID");
                PageCommand::Tree
            }
        },
        ("history", Some(id)) => PageCommand::History { id, before },
        ("version", Some(id)) => PageCommand::Version {
            id,
            revision: revision.context("Missing --revision N")?,
        },
        ("revert", Some(id)) => PageCommand::Revert {
            id,
            to: to.context("Missing --to N")?,
            revision: revision.context("Missing --revision N")?,
        },
        ("read", Some(id)) => PageCommand::Read { id },
        ("create", None) => PageCommand::Create {
            parent,
            title,
            body: body()?,
        },
        ("append", Some(id)) => PageCommand::Append { id, body: body()? },
        ("write", Some(id)) => PageCommand::Write {
            id,
            revision: revision.context("Missing --revision N")?,
            title,
            body: body()?,
        },
        ("move", Some(id)) => PageCommand::Move {
            id,
            parent,
            before,
            tree_version: version()?,
        },
        ("delete", Some(id)) => PageCommand::Delete {
            id,
            tree_version: version()?,
        },
        ("restore", Some(id)) => PageCommand::Restore {
            id,
            tree_version: version()?,
        },
        _ => bail!(USAGE),
    };
    if mutation && request.is_none() {
        request = Some(rig_pages::uuid()?);
    }
    Ok(Input {
        profile,
        command,
        reason,
        request,
    })
}
