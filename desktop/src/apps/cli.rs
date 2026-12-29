use super::{AppOperation, Change, Kind, Opening, bundle::Bundle};
use crate::{
    PageOperation, storage,
    transport::{Failure, Outcome, Profile, Refusal},
};
use anyhow::{Context, Result, bail, ensure};
use serde_json::Value;
use std::path::Path;

pub const USAGE: &str = "rig app VERB [ARGS] --profile DIR [OPTIONS]
  install DIR                         Register a local bundle without running it
  list                                Show releases, instances and pending changes
  status UUID                         Check a change after a lost reply
  attach NODE APP VERSION [--default app|notes]
  switch NODE VERSION                 Update or roll back the attached app
  default NODE app|notes              Choose what opens on this node
  detach NODE                         Keep the instance and its data
Attach, switch, default and detach also require --revision N --request-id UUID.
Use revisions[NODE] from list, or 0 if absent. Attach defaults to app.
Changes stay pending until the desktop applies them. Each new release needs
desktop approval before it can run with your local permissions.";

fn opening(s: &str) -> Result<Opening> {
    match s {
        "app" => Ok(Opening::App),
        "notes" => Ok(Opening::Notes),
        _ => bail!("Expected app or notes"),
    }
}

fn request_id(s: &str) -> Result<String> {
    ensure!(crate::valid_uuid(s), "Expected a request UUID");
    Ok(s.to_ascii_lowercase())
}

fn parse<'a>(args: &[&'a str]) -> Result<(&'a Path, AppOperation)> {
    let (verb, rest) = args.split_first().context(USAGE)?;
    let n = match *verb {
        "list" => 0,
        "install" | "status" | "detach" => 1,
        "switch" | "default" => 2,
        "attach" => 3,
        _ => bail!(USAGE),
    };
    let (pos, options) = rest.split_at_checked(n).context(USAGE)?;
    let change = matches!(*verb, "attach" | "switch" | "default" | "detach");
    let mut profile = None;
    let mut revision = None;
    let mut request = None;
    let mut default = None;
    for pair in options.chunks(2) {
        let &[flag, value] = pair else { bail!(USAGE) };
        match flag {
            "--profile" if profile.is_none() && Path::new(value).is_absolute() => {
                profile = Some(Path::new(value))
            }
            "--revision" if change && revision.is_none() => {
                let r = value.parse::<i64>().context("Invalid revision")?;
                ensure!((0..=9_007_199_254_740_991).contains(&r), "Invalid revision");
                revision = Some(r);
            }
            "--request-id" if change && request.is_none() => request = Some(request_id(value)?),
            "--default" if *verb == "attach" && default.is_none() => {
                default = Some(opening(value)?)
            }
            _ => bail!("Invalid or repeated option {flag}\n{USAGE}"),
        }
    }
    let profile = profile.context("Expected --profile with an absolute directory")?;
    let operation = match *verb {
        "list" => AppOperation::List,
        "install" => AppOperation::Install(Bundle::read(Path::new(pos[0]))?),
        "status" => AppOperation::Status {
            request_id: request_id(pos[0])?,
        },
        _ => {
            let node = pos[0].parse::<i64>().context("Invalid node ID")?;
            ensure!(
                (1..=9_007_199_254_740_991).contains(&node),
                "Invalid node ID"
            );
            let (kind, app, version, default) = match *verb {
                "attach" => (
                    Kind::Attach,
                    Some(pos[1].into()),
                    Some(pos[2].into()),
                    default,
                ),
                "switch" => (Kind::Switch, None, Some(pos[1].into()), None),
                "default" => (Kind::Default, None, None, Some(opening(pos[1])?)),
                "detach" => (Kind::Detach, None, None, None),
                _ => unreachable!(),
            };
            AppOperation::Request(Change {
                request_id: request.context("Missing --request-id UUID")?,
                node,
                kind,
                app,
                version,
                default,
                revision: revision.context("Missing --revision N")?,
            })
        }
    };
    Ok((profile, operation))
}

pub fn app_cli(args: &[&str]) -> Result<Outcome<Value>> {
    let (dir, operation) = parse(args)?;
    // A typed refusal in a verified receipt is definitive. Preserve the
    // transport phase for a missing receipt, including after a lost write.
    Ok(
        match storage::request(&Profile::open(dir)?, PageOperation::App(operation)) {
            Err((Failure::Unknown, error)) if error.is::<Refusal>() => {
                Err((Failure::Rejected, error))
            }
            result => result,
        },
    )
}
