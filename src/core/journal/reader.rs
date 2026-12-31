//! Run the isolated summary and title reader without a desktop runtime.
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{env, path::PathBuf, process::Stdio, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Lines, Take},
    process::{ChildStdin, ChildStdout, Command},
    time::timeout,
};

struct Reader {
    input: ChildStdin,
    lines: Lines<BufReader<Take<ChildStdout>>>,
}

impl Reader {
    async fn next(&mut self) -> Result<Value> {
        let line = self
            .lines
            .next_line()
            .await?
            .context("Incomplete reader response")?;
        ensure!(
            self.lines.get_ref().get_ref().limit() > 0,
            "Reader output too large"
        );
        Ok(serde_json::from_str(&line)?)
    }

    async fn request(&mut self, id: u32, method: &str, params: Value) -> Result<Value> {
        let mut request = serde_json::to_vec(&json!({ "id":id,"method":method,"params":params }))?;
        request.push(b'\n');
        self.input.write_all(&request).await?;
        loop {
            let mut m = self.next().await?;
            if m.get("id").is_none() {
                let event = m["method"].as_str().context("Invalid reader message")?;
                ensure!(event != "error" && !event.ends_with("/completed"));
                continue;
            }
            ensure!(
                m["id"] == id
                    && m["error"].is_null()
                    && m["method"].is_null()
                    && m["result"].is_object()
            );
            return Ok(m["result"].take());
        }
    }

    async fn generate(&mut self, prompt: &Value, input: &str) -> Result<Value> {
        let init=self.request(1,"initialize",json!({"clientInfo":{"name":"rig_keeper","version":"1"},"capabilities":{"experimentalApi":true}})).await?;
        ensure!(
            init["codexHome"] == "/native"
                && init["userAgent"]
                    .as_str()
                    .is_some_and(|s| s.starts_with("rig_keeper/0.179.0 "))
        );
        let start=self.request(2,"thread/start",json!({
            "ephemeral":true,"isolatedDynamicTools":true,"dynamicTools":[],"environments":[],
            "approvalPolicy":"never","sandbox":"read-only","model":prompt["model"],
            "baseInstructions":prompt["baseInstructions"],"developerInstructions":prompt["developerInstructions"]
        })).await?;
        let thread = &start["thread"];
        ensure!(
            start["model"] == prompt["model"]
                && start["isolatedDynamicTools"] == true
                && start["instructionSources"] == json!([])
                && start["modelProvider"] == "openai"
                && start["approvalPolicy"] == "never"
                && start["sandbox"]["type"] == "readOnly"
                && thread["ephemeral"] == true
                && thread["cwd"] == "/work"
                && thread.get("path") == Some(&Value::Null)
                && thread["turns"] == json!([])
        );
        let id = thread["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Missing thread")?;
        let turn = self
            .request(
                3,
                "turn/start",
                json!({"threadId":id,"input":[{"type":"text","text":input}],
            "outputSchema":prompt["outputSchema"],"effort":prompt["effort"]}),
            )
            .await?;
        let turn = turn["turn"]["id"]
            .as_str()
            .filter(|s| !s.is_empty())
            .context("Missing turn")?;
        let mut answer = None;
        let mut usage = Value::Null;
        loop {
            let m = self.next().await?;
            ensure!(m.get("id").is_none());
            let p = &m["params"];
            let matches = p["threadId"] == id && p["turnId"] == turn;
            match m["method"].as_str().context("Missing event")? {
                "error" => ensure!(p["willRetry"] == true),
                "thread/tokenUsage/updated" if matches => usage = p["tokenUsage"]["last"].clone(),
                "item/completed" => {
                    ensure!(matches);
                    let item = &p["item"];
                    if matches!(item["type"].as_str(), Some("userMessage" | "reasoning")) {
                        continue;
                    }
                    ensure!(
                        item["type"] == "agentMessage"
                            && item["phase"] == "final_answer"
                            && answer.is_none()
                    );
                    answer = Some(
                        serde_json::from_str::<Value>(item["text"].as_str().unwrap_or_default())
                            .unwrap_or_default(),
                    );
                }
                "turn/completed" => {
                    ensure!(
                        p["threadId"] == id
                            && p["turn"]["id"] == turn
                            && p["turn"]["status"] == "completed"
                            && p["turn"]["error"].is_null()
                            && answer.is_some()
                    );
                    return Ok(json!({"answer":answer,"usage":usage}));
                }
                _ => (),
            }
        }
    }
}

async fn generate(prompt: &Value, input: &str) -> Result<Value> {
    ensure!(input.len() <= 128 * 1024);
    let home = PathBuf::from(env::var_os("HOME").context("Missing home")?);
    ensure!(home.is_absolute() && home.join(".codex").symlink_metadata()?.is_dir());
    let mut command = Command::new(rig_pages::bubblewrap());
    command
        .current_dir("/")
        .env_clear()
        .env("HOME", "/home")
        .env("CODEX_HOME", "/native")
        .env("CODEX_SQLITE_HOME", "/tmp")
        .env("PATH", "/usr/bin")
        .env("LANG", "C.UTF-8")
        .args([
            "--die-with-parent",
            "--unshare-pid",
            "--unshare-ipc",
            "--new-session",
            "--ro-bind",
            "/usr",
            "/usr",
            "--ro-bind",
            "/etc",
            "/etc",
            "--symlink",
            "usr/bin",
            "/bin",
            "--symlink",
            "usr/lib",
            "/lib",
            "--symlink",
            if std::path::Path::new("/usr/lib64").is_dir() {
                "usr/lib64"
            } else {
                "usr/lib"
            },
            "/lib64",
            "--dev",
            "/dev",
            "--proc",
            "/proc",
            "--tmpfs",
            "/tmp",
            "--dir",
            "/home",
            "--dir",
            "/work",
            "--chdir",
            "/work",
            "--tmpfs",
            "/native",
            "--ro-bind",
        ])
        .arg(home.join(".codex/auth.json"))
        .args(["/native/auth.json", "--ro-bind"])
        .arg(home.join(".local/bin/codex"))
        .args([
            "/codex",
            "/codex",
            "app-server",
            "--stdio",
            "--log-dir",
            "/tmp",
        ]);
    for option in [
        "hooks",
        "apps",
        "plugins",
        "memories",
        "multi_agent",
        "shell_snapshot",
    ] {
        command.args(["--disable", option]);
    }
    let mut child = command
        .args([
            "-c",
            "analytics.enabled=false",
            "-c",
            "model_provider=openai",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()?;
    let mut worker = Reader {
        input: child.stdin.take().context("Missing reader input")?,
        lines: BufReader::new(
            child
                .stdout
                .take()
                .context("Missing reader output")?
                .take(2 * 1024 * 1024 + 1),
        )
        .lines(),
    };
    let result = timeout(Duration::from_secs(60), worker.generate(prompt, input)).await;
    child.kill().await?;
    let receipt = result??;
    ensure!(serde_json::to_vec(&receipt)?.len() <= 8192);
    Ok(receipt)
}

pub(super) async fn read(input: Vec<u8>, summary: bool) -> Result<Value> {
    let prompts: Value =
        serde_json::from_str(include_str!("../../../desktop/reader-prompts.json"))?;
    if summary {
        return generate(&prompts["summary"], std::str::from_utf8(&input)?).await;
    }
    let request: Value = serde_json::from_slice(&input)?;
    let data = &request["data"];
    let review = request["op"] == "summarizeNode";
    let prompt = &prompts[if review { "review" } else { "titles" }];
    let result = generate(prompt, &serde_json::to_string(data)?).await?;
    let answer = &result["answer"];
    if review {
        let summary = answer["summary"].as_str().context("Missing summary")?;
        let title = answer["title"].as_str().filter(|_| data["locked"] != true);
        return Ok(json!({"summary":summary,"title":title}));
    }
    let mut titles = Vec::new();
    for raw in answer["titles"]
        .as_array()
        .context("Missing titles")?
        .iter()
        .filter_map(Value::as_str)
    {
        let title = raw.trim();
        if !title.is_empty()
            && title != data["evidence"]["title"]
            && raw.chars().count() <= 96
            && !raw
                .chars()
                .any(|c| c.is_control() || c.escape_debug().to_string().starts_with("\\u{"))
            && !titles.contains(&title)
        {
            titles.push(title);
            if titles.len() == 3 {
                break;
            }
        }
    }
    Ok(json!(titles))
}
