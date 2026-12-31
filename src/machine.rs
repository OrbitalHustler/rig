//! Laptop machine registry and SSH staging. The relay replaces this process.
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::process::CommandExt,
    process::{Command, Stdio},
};

fn alias(name: &str) -> bool {
    name.len() <= 128
        && name
            .as_bytes()
            .first()
            .is_some_and(u8::is_ascii_alphanumeric)
        && name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        && !name.eq_ignore_ascii_case("local")
}

fn ssh(name: &str) -> Command {
    let mut cmd = Command::new("ssh");
    cmd.args([
        "-T",
        "-oBatchMode=yes",
        "-oConnectTimeout=6",
        "-oServerAliveInterval=10",
        "-oServerAliveCountMax=2",
        "--",
        name,
    ]);
    cmd
}

fn prepare(name: &str, expected: &str, status: bool) -> Result<Value> {
    let exe = env::current_exe()?;
    let target = exe.ancestors().nth(2).context("Missing release")?;
    let bundle = |arch: &str| -> Result<_> {
        let path = target.join(format!("rig-server-linux-{arch}.tar.gz"));
        let data = fs::read(&path).context("Missing server package. Run mise run server-build")?;
        Ok((hex::encode(Sha256::digest(data)), path))
    };
    let (x86, x) = bundle("x86_64")?;
    let (arm, a) = bundle("aarch64")?;
    let action = if status { "status" } else { "prepare" };
    let script = format!(
        "x86={x86} arm={arm} expected={expected} action={action}\n{}",
        include_str!("../deploy/bootstrap.sh")
    );
    let mut cmd = ssh(name);
    cmd.arg(script);
    if status {
        let output = cmd.stdin(Stdio::null()).stderr(Stdio::inherit()).output()?;
        ensure!(output.status.success(), "Cannot read server status");
        let mut record: Value = serde_json::from_slice(&output.stdout)?;
        record["name"] = json!(name);
        return Ok(record);
    }
    let mut child = cmd.stdin(Stdio::piped()).stdout(Stdio::piped()).spawn()?;
    let transfer = (|| -> Result<()> {
        let mut input = child.stdin.take().context("Missing SSH input")?;
        let mut line = String::new();
        BufReader::new(child.stdout.take().context("Missing SSH output")?)
            .take(80)
            .read_line(&mut line)?;
        let digest = line.trim_end();
        if digest != "present" {
            let path = if digest == x86 {
                x
            } else if digest == arm {
                a
            } else {
                bail!("Unexpected server response")
            };
            io::copy(&mut fs::File::open(path)?, &mut input)?;
        }
        Ok(())
    })();
    let exit = child.wait()?;
    transfer?;
    ensure!(exit.success(), "Failed to prepare Rig server");
    Ok(Value::Null)
}

fn run(args: &[String]) -> Result<Value> {
    let registry = env::home_dir()
        .context("Missing home")?
        .join(".config/rig/machines");
    if args == ["ls"] {
        let mut machines = Vec::new();
        if registry.try_exists()? {
            for entry in fs::read_dir(registry)? {
                let filename = entry?.file_name();
                if let Some(name) = filename
                    .to_str()
                    .and_then(|s| s.strip_prefix(".ssh-"))
                    .and_then(|s| s.strip_suffix(".json"))
                    .filter(|s| alias(s))
                {
                    machines.push(name.to_owned());
                }
            }
        }
        machines.sort();
        return Ok(json!({"machines":machines}));
    }
    let [op, name] = args else {
        bail!("Expected machine operation and SSH alias")
    };
    ensure!(
        alias(name) && matches!(op.as_str(), "add" | "update" | "connect" | "status"),
        "Invalid machine command"
    );
    fs::create_dir_all(&registry)?;
    let path = registry.join(format!(".ssh-{name}.json"));
    let expected: String = if path.try_exists()? {
        let id: String = serde_json::from_slice(&fs::read(&path)?)?;
        ensure!(rig_pages::valid_uuid(&id), "Invalid machine registration");
        id
    } else {
        ensure!(op == "add", "Register the SSH alias first");
        "-".into()
    };
    let result = prepare(name, &expected, op == "status")?;
    if op == "status" {
        return Ok(result);
    }
    let mut cmd = ssh(name);
    let client = if op == "connect" {
        let path = registry.join(".client-id");
        if !path.try_exists()? {
            let mut file = tempfile::NamedTempFile::new_in(&registry)?;
            file.write_all(rig_pages::uuid()?.as_bytes())?;
            file.as_file().sync_all()?;
            if let Err(e) = file.persist_noclobber(&path)
                && e.error.kind() != io::ErrorKind::AlreadyExists
            {
                return Err(e.into());
            }
        }
        fs::read_to_string(path)?
    } else {
        rig_pages::uuid()?
    };
    ensure!(rig_pages::valid_uuid(&client));
    cmd.arg(format!(r#"RIG_RELAY_CLIENT={client} exec "$HOME/.local/share/rig-server/current/target/debug/rig" connect --profile "$HOME/.local/share/rig-server/profile""#));
    if op == "connect" {
        return Err(cmd.exec().into());
    }
    let hello = cmd.stdin(Stdio::null()).stderr(Stdio::inherit()).output()?;
    ensure!(
        hello.status.success() && hello.stdout.starts_with(b"RIG1"),
        "Rig handshake failed"
    );
    let id = std::str::from_utf8(&hello.stdout[4..])?;
    ensure!(rig_pages::valid_uuid(id), "Invalid server identity");
    if expected == "-" {
        let mut file = tempfile::NamedTempFile::new_in(&registry)?;
        file.write_all(&serde_json::to_vec(id)?)?;
        file.as_file().sync_all()?;
        file.persist_noclobber(&path)?;
        fs::File::open(&registry)?.sync_all()?;
    }
    ensure!(
        serde_json::from_slice::<String>(&fs::read(path)?)? == id
            && (expected == "-" || expected == id),
        "Rig profile identity changed"
    );
    Ok(json!({"name":name,"identity":id}))
}

pub fn main(args: Vec<String>) -> i32 {
    if args == ["--help"] {
        println!("rig machine add|status|update SSH_ALIAS | rig machine ls");
        return 0;
    }
    match run(&args) {
        Ok(value) => {
            println!("{value}");
            0
        }
        Err(e) => {
            if args.first().is_some_and(|a| a == "connect") {
                return 1;
            }
            let changed = args.first().is_some_and(|a| a == "update" || a == "add");
            println!(
                "{}",
                json!({"error":format!("{e:#}"),"outcome":if changed{"unknown"}else{"notDispatched"}})
            );
            if changed { 2 } else { 1 }
        }
    }
}
