// Provider helpers can make their own authenticated storage calls. Keep them
// outside Core's process and never accept a command line or path from a client.
use super::*;
use std::{env, process::Stdio};
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Job {
    Conversation { page: Option<i64>, request: Value },
    Usage { rig: String },
}

impl Job {
    pub(super) async fn run(self, profile: &Path) -> Result<Value> {
        let exe = env::current_exe()?;
        let mut command = Command::new(match self {
            Self::Conversation { .. } => exe,
            Self::Usage { .. } => exe.with_file_name("rig"),
        });
        command
            .env_clear()
            .env("HOME", env::var_os("HOME").context("Missing home")?)
            .process_group(0)
            .kill_on_drop(true)
            .stderr(Stdio::null())
            .stdout(Stdio::piped());
        let (input, seconds) = match &self {
            Self::Conversation { page, request } => {
                for name in [
                    "USER",
                    "LANG",
                    "SHELL",
                    "XDG_RUNTIME_DIR",
                    "XDG_CONFIG_HOME",
                    "XDG_STATE_HOME",
                    "XDG_DATA_HOME",
                    "DISPLAY",
                    "WAYLAND_DISPLAY",
                    "XAUTHORITY",
                    "DBUS_SESSION_BUS_ADDRESS",
                ] {
                    if let Some(value) = env::var_os(name) {
                        command.env(name, value);
                    }
                }
                command
                    .arg("bridge")
                    .arg(profile.join("pages.sqlite"))
                    .stdin(Stdio::piped());
                let input = serde_json::to_vec(
                    &json!({"id":1,"op":"conversation","page":page,"request":request}),
                )?;
                (
                    Some(input),
                    if request["action"] == "models" {
                        15
                    } else {
                        120
                    },
                )
            }
            Self::Usage { rig } => {
                ensure!(valid_uuid(rig));
                command
                    .args(["conversation", "usage", rig, "--profile"])
                    .arg(profile)
                    .stdin(Stdio::null());
                (None, 8)
            }
        };
        let mut child = command.spawn()?;
        let result = timeout(Duration::from_secs(seconds), async {
            if let Some(input) = input {
                child
                    .stdin
                    .take()
                    .context("Missing pipe")?
                    .write_all(&input)
                    .await?;
            }
            let mut bytes = Vec::new();
            let n = child
                .stdout
                .take()
                .context("Missing pipe")?
                .take(transport::READ_LIMIT as u64 + 1)
                .read_to_end(&mut bytes)
                .await?;
            ensure!(n <= transport::READ_LIMIT);
            ensure!(child.wait().await?.success());
            let mut reply: Value = serde_json::from_slice(&bytes)?;
            match self {
                Self::Conversation { .. } => {
                    ensure!(reply["id"] == 1 && reply.get("value").is_some());
                    Ok(reply["value"].take())
                }
                Self::Usage { rig } => {
                    ensure!(reply["id"] == rig);
                    Ok(json!({"usage": reply["usage"]}))
                }
            }
        })
        .await;
        if !matches!(result, Ok(Ok(_))) {
            let _ = child.kill().await;
        }
        result?
    }
}
