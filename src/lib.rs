mod core;
mod page_cli;
mod upgrade;

use anyhow::{Context, Result, bail};
use rig_pages::{Outcome, transport::Failure};
use serde_json::{Value, json};
use std::{
    env,
    fmt::Display,
    io::{self, Write},
    path::Path,
};

const USAGE: &str = "rig page|app|conversation|whoami|core|machine|connect [ARGS]\nRun rig COMMAND --help for usage.";
const CORE_USAGE: &str = "rig core status --profile DIR";

enum Reply {
    Success(Value),
    Failed(Failure, Value),
    Help(&'static str),
}

// Attach at the point where an I/O error can no longer prove nothing happened.
#[derive(Debug)]
struct Unconfirmed(&'static str);

impl Display for Unconfirmed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl Reply {
    fn error(outcome: Failure, error: impl Display) -> Self {
        Self::Failed(outcome, json!({"error":error.to_string()}))
    }

    fn print(self) -> i32 {
        match self {
            Self::Help(usage) => write_stdout(0, usage),
            Self::Success(value) => write_stdout(0, value),
            Self::Failed(outcome, mut value) => {
                let code = match outcome {
                    Failure::Unknown => 2,
                    Failure::NotDispatched | Failure::Rejected => 1,
                };
                value["outcome"] = json!(outcome);
                write_stdout(code, value)
            }
        }
    }
}

fn write_stdout(code: i32, line: impl Display) -> i32 {
    let mut out = io::stdout().lock();
    if writeln!(out, "{line}").and_then(|_| out.flush()).is_err() {
        return 2;
    }
    code
}

pub fn startup_result(result: Result<Value>) -> i32 {
    report(result.map(Reply::Success))
}

fn report(result: Result<Reply>) -> i32 {
    match result {
        Ok(reply) => reply,
        Err(error) if error.is::<Unconfirmed>() => {
            Reply::error(Failure::Unknown, format!("{error:#}"))
        }
        Err(error) => Reply::error(Failure::NotDispatched, error),
    }
    .print()
}

fn command(run: fn(&[&str]) -> Result<Reply>) -> i32 {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let args = args
        .iter()
        .map(|s| s.to_str().context("Expected UTF-8 arguments"))
        .collect::<Result<Vec<_>>>();
    report(args.and_then(|args| run(&args)))
}

const WAIT_USAGE: &str =
    "rig conversation wait WHO [WHO...] [--in 20m] from the pilot’s running turn.";

pub fn cli() -> i32 {
    // Core health probes are part of activation itself.
    let _admission = match env::args_os().nth(1) {
        Some(verb) if verb != "core" && verb != "--help" => match upgrade::admit() {
            Ok(lock) => lock,
            Err(error) => return Reply::error(Failure::NotDispatched, error).print(),
        },
        _ => None,
    };
    command(|args| match *args {
        ["--help"] => Ok(Reply::Help(USAGE)),
        ["page" | "node", "--help"] | ["page" | "node", _, "--help"] => {
            Ok(Reply::Help(page_cli::USAGE))
        }
        ["conversation", "--help"] | ["conversation", _, "--help"] => {
            Ok(Reply::Help(rig_pages::CONVERSATION_USAGE))
        }
        ["whoami", "--help"] => Ok(Reply::Help(rig_pages::WHOAMI_USAGE)),
        ["wake", "--help"] | ["wake", _, "--help"] => Ok(Reply::Help(WAIT_USAGE)),
        ["core", "--help"] | ["core", "status", "--help"] => Ok(Reply::Help(CORE_USAGE)),
        ["app", "--help"] | ["app", _, "--help"] => Ok(Reply::Help(rig_pages::APP_USAGE)),
        ["app", ref rest @ ..] => Ok(match rig_pages::app_cli(rest)? {
            Ok(value) => Reply::Success(value),
            Err((outcome, error)) => Reply::error(outcome, error),
        }),
        ["page" | "node", ref rest @ ..] => {
            let page_cli::Input {
                profile,
                command,
                reason,
                request,
            } = page_cli::parse(rest)?;
            Ok(
                match rig_pages::publish_page(&profile, command, reason, request.clone()) {
                    Ok(value) => Reply::Success(value),
                    Err((Failure::Unknown, error)) if request.is_some() => Reply::Failed(
                        Failure::Unknown,
                        json!({"error":error.to_string(),"requestId":request}),
                    ),
                    Err((outcome, error)) => Reply::error(outcome, error),
                },
            )
        }
        ["conversation" | "whoami", ..] => Ok(
            match rig_pages::conversation_cli(args, core::list::client)? {
                Outcome::Success(value) => Reply::Success(value),
                Outcome::Uncertain(mut value) => {
                    value["error"] = value.get("message").cloned().unwrap_or_else(|| {
                        json!("Could not confirm delivery. Check the queue and history before retrying.")
                    });
                    Reply::Failed(Failure::Unknown, value)
                }
            },
        ),
        ["wake", ..] => bail!(WAIT_USAGE),
        ["core", "status", "--profile", dir] if !dir.is_empty() => {
            core::status(Path::new(dir)).map(Reply::Success)
        }
        ["core", ..] => bail!(CORE_USAGE),
        _ => bail!(USAGE),
    })
}

pub fn core_main() -> i32 {
    command(|args| match *args {
        ["--sidebar"] => rig_pages::sidebar(None).map(Reply::Success),
        ["--sidebar", db] => rig_pages::sidebar(Some(db)).map(Reply::Success),
        ["verify-read", dev, ino, ref rest @ ..] => {
            let grant = match rest {
                [] => None,
                [dev, ino] => Some([dev.parse()?, ino.parse()?]),
                _ => bail!("Invalid descriptor proof"),
            };
            core::admission::verify([dev.parse()?, ino.parse()?], grant)?;
            Ok(Reply::Success(Value::Null))
        }
        ["serve", "--profile", dir, ref tail @ ..] => {
            let (parent, tail) = match tail {
                ["--parent", pid, rest @ ..] => (Some(pid.parse()?), rest),
                _ => (None, tail),
            };
            let mode = match tail {
                [] => core::Start::Foreground,
                ["--headless"] => core::Start::Headless,
                ["--session", generation] => core::Start::Session(generation),
                ["--trial"] => core::Start::Trial,
                _ => bail!("rig-core serve --profile DIR"),
            };
            core::serve(Path::new(dir), mode, parent)?;
            Ok(Reply::Success(json!({"status":"stopped"})))
        }
        _ => bail!("rig-core serve --profile DIR"),
    })
}
