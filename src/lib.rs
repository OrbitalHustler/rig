mod core;
mod wake;

use anyhow::{Result, bail};
use serde_json::{Value, json};
use std::{
    env,
    io::{self, Write},
    path::Path,
};

fn command(run: fn(&[&str]) -> Result<(i32, Value)>) -> i32 {
    let args: Vec<_> = env::args_os().skip(1).collect();
    let args: Vec<_> = args
        .iter()
        .map(|s| s.to_str().unwrap_or_default())
        .collect();
    let (code, output) = run(&args).unwrap_or_else(|e| (1, json!({"error":e.to_string()})));
    let mut out = io::stdout().lock();
    if writeln!(out, "{output}").and_then(|_| out.flush()).is_err() {
        return 2;
    }
    code
}

pub fn conversation_cli() -> i32 {
    rig_pages::conversation_cli(core::list::client)
}

pub fn cli() -> i32 {
    command(|args| match *args {
        ["wake", ref rest @ ..] => wake::watch(rest),
        ["core", "status", "--profile", dir] => core::status(Path::new(dir), None),
        ["core", "journal", rig, "--profile", dir] => core::status(Path::new(dir), Some(rig)),
        _ => bail!("rig core status --profile DIR"),
    })
}

pub fn core_main() -> i32 {
    command(|args| match *args {
        [mode @ ("verify-read" | "verify-write"), dev, ino] => {
            core::admission::verify([dev.parse()?, ino.parse()?], mode == "verify-write")?;
            Ok((0, Value::Null))
        }
        [mode @ ("serve" | "supervised"), "--profile", dir] => {
            let code = match core::serve(Path::new(dir), mode == "supervised")? {
                core::Exit::Stopped => 0,
                core::Exit::TrayQuit => 20, // Consumed by rig-deploy supervise.
            };
            Ok((code, json!({"status":"stopped"})))
        }
        _ => bail!("rig-core serve --profile DIR"),
    })
}
