// Core authenticates OSC 7577 against the reporting process. Only the
// verified helper writes it, immediately before exec preserves that PID.
use super::Pin;
use anyhow::{Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use sha2::{Digest, Sha256};
use std::{
    env,
    io::{self, IsTerminal, Write},
    time::{SystemTime, UNIX_EPOCH},
};

fn frame(pid: u32, time: u64, args: &[&str], cwd: &str, token: &str) -> Option<String> {
    if !(22..=64).contains(&token.len())
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        || args
            .iter()
            .copied()
            .chain([cwd])
            .any(|s| s.chars().any(char::is_control))
    {
        return None;
    }
    let argv = args
        .iter()
        .map(|s| STANDARD.encode(s))
        .collect::<Vec<_>>()
        .join(",");
    let body = format!(
        "pid={pid}:time={time}:argv={argv}:cwd={}",
        STANDARD.encode(cwd)
    );
    let mac = Sha256::new()
        .chain_update(&body)
        .chain_update(b":")
        .chain_update(token)
        .finalize();
    let mac: String = mac.iter().map(|b| format!("{b:02x}")).collect();
    let report = format!("\x1b]7577;{body}:mac={mac}\x1b\\");
    (report.len() <= 2048).then_some(report)
}

impl Pin {
    pub(crate) fn report(
        &mut self,
        path: &str,
        key: &str,
        nonce: &str,
        cwd: &str,
    ) -> Result<Option<String>> {
        let Ok(token) = env::var("OSC7577_TOKEN") else {
            return Ok(None);
        };
        ensure!(io::stdout().is_terminal(), "No terminal");
        let ticket = super::super::uuid()?;
        // A terminal can outlive the release that created it.
        let mut exe = env::current_exe()?;
        if crate::installed_release(&exe)?.is_some() {
            exe = super::super::command::binary("rig")?;
        }
        let args = [
            exe.to_str()
                .ok_or_else(|| anyhow::anyhow!("Executable path"))?,
            "--restore-codex",
            path,
            key,
            nonce,
            &ticket,
        ];
        let report = frame(
            self.pid,
            SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs(),
            &args,
            cwd,
            &token,
        );
        if report.is_some() {
            self.ticket = Some(ticket);
        }
        Ok(report)
    }
}
pub(crate) fn emit(report: Option<String>) -> Result<()> {
    let mut out = io::stdout().lock();
    if let Some(frame) = report {
        out.write_all(frame.as_bytes())?;
    } else {
        writeln!(
            out,
            "Rig could not register terminal recovery. Use Open after restart."
        )?;
    }
    out.flush()?;
    Ok(())
}

#[test]
fn published_osc_7577_vector_and_bounds() {
    let token = "dummy-token-replace-me";
    assert_eq!(
        frame(
            74877,
            1795543200,
            &["lazygit"],
            "/home/user/src/project",
            token
        )
        .unwrap(),
        "\x1b]7577;pid=74877:time=1795543200:argv=bGF6eWdpdA==:cwd=L2hvbWUvdXNlci9zcmMvcHJvamVjdA==:mac=35cb909805c380336efd3689a125acc774a9dec8422a1d21492ebec06ca758e1\x1b\\"
    );
    assert!(frame(1, 2, &["x"], "/", "").is_none());
    assert!(frame(1, 2, &["x"], "/\n", token).is_none());
    assert!(frame(1, 2, &[&"x".repeat(2048)], "/", token).is_none());
}
