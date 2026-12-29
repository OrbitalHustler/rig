use super::Attribution;
use anyhow::{Context, Result, bail};
use rig_rules::history::{Action, Body, Part, State, Voice};
use serde_json::Value;

fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name].as_str().with_context(|| format!("Missing {name}"))
}
fn array<'a>(v: &'a Value, name: &str) -> Result<&'a [Value]> {
    Ok(v[name]
        .as_array()
        .with_context(|| format!("Missing {name}"))?)
}
fn text(s: &str) -> Part {
    Part::Text { text: s.into() }
}
fn image() -> Part {
    Part::Image {
        label: "Image".into(),
        source: None,
    }
}
// Never fetch remote URLs or expose local paths. Bound both the decoder
// and the serialized preview returned with the conversation page.
pub(super) fn preview(url: &str) -> Option<String> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use image::{ImageFormat, ImageReader, Limits};
    use std::io::Cursor;
    const PREFIX: &str = "data:image/png;base64,";
    let data = url.strip_prefix(PREFIX)?;
    if data.len() > 24 * 1024 * 1024 {
        return None;
    }
    let mut reader =
        ImageReader::with_format(Cursor::new(STANDARD.decode(data).ok()?), ImageFormat::Png);
    let mut limits = Limits::default();
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let img = reader.decode().ok()?.thumbnail(240, 150);
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, ImageFormat::Png).ok()?;
    Some(format!("{PREFIX}{}", STANDARD.encode(out.into_inner())))
}
fn input(p: &Value) -> Result<Part> {
    Ok(match field(p, "type")? {
        "text" => text(field(p, "text")?),
        "mention" | "skill" => text(field(p, "name")?),
        "image" => Part::Image {
            label: "Image".into(),
            source: p["url"].as_str().and_then(preview),
        },
        "localImage" => image(),
        _ => text("Unsupported attachment"),
    })
}
fn command(v: &Value) -> Result<Action> {
    Ok(match array(v, "commandActions")? {
        [a] => match field(a, "type")? {
            "read" => Action::Read,
            "listFiles" | "search" => Action::Search,
            _ => Action::Command,
        },
        _ => Action::Command,
    })
}

pub(super) fn body(v: &Value, known: Option<Attribution>, running: bool) -> Result<Body> {
    let kind = field(v, "type")?;
    let (action, label) = match kind {
        "userMessage" | "agentMessage" => {
            let agent = kind == "agentMessage";
            let parts = if agent {
                vec![text(field(v, "text")?)]
            } else {
                array(v, "content")?
                    .iter()
                    .map(input)
                    .collect::<Result<_>>()?
            };
            let plain = if agent { Voice::Agent } else { Voice::User };
            let (from, to) = match known {
                Some(Attribution::From(p)) => (Voice::Peer(p), None),
                Some(Attribution::To(p)) => (plain, Some(p)),
                _ => (plain, None),
            };
            return Ok(Body::Message { from, to, parts });
        }
        "contextCompaction" => {
            return Ok(Body::Notice {
                text: "Context compacted".into(),
                error: false,
            });
        }
        "enteredReviewMode" | "exitedReviewMode" => {
            let what = if kind == "enteredReviewMode" {
                "Review started"
            } else {
                "Review ended"
            };
            return Ok(Body::Notice {
                text: format!("{what} · {}", field(v, "review")?),
                error: false,
            });
        }
        "commandExecution" => (command(v)?, field(v, "command")?.into()),
        "fileChange" => (
            Action::Change,
            array(v, "changes")?
                .iter()
                .map(|c| field(c, "path"))
                .collect::<Result<Vec<_>>>()?
                .join(", "),
        ),
        "webSearch" => (Action::Search, field(v, "query")?.into()),
        "reasoning" => (Action::Thinking, "Thinking".into()),
        "plan" => (Action::Other, "Plan".into()),
        "hookPrompt" => (Action::Other, "Hook prompt".into()),
        "sleep" => (Action::Other, "Sleep".into()),
        "imageView" => (Action::Tool, "View image".into()),
        "imageGeneration" => (Action::Tool, "Generate image".into()),
        "mcpToolCall" => (
            Action::Tool,
            format!("{} · {}", field(v, "server")?, field(v, "tool")?),
        ),
        "dynamicToolCall" | "collabAgentToolCall" => (Action::Tool, field(v, "tool")?.into()),
        "functionCallOutput" => (Action::Tool, field(v, "name")?.into()),
        "subAgentActivity" => (Action::Tool, format!("Agent {}", field(v, "kind")?)),
        _ => {
            return Ok(Body::Notice {
                text: format!("Unsupported item · {kind}"),
                error: false,
            });
        }
    };
    let state = match v["status"].as_str() {
        Some("inProgress" | "in_progress") if running => Some(State::Running),
        Some("interrupted" | "inProgress" | "in_progress") => Some(State::Interrupted),
        Some("completed") => Some(State::Completed),
        Some("failed") => Some(State::Failed),
        Some("declined") => Some(State::Declined),
        _ => None,
    };
    Ok(Body::Step {
        action,
        label: if kind == "commandExecution" && label.chars().count() > 200 {
            format!("{}…", label.chars().take(200).collect::<String>())
        } else {
            label
        },
        state,
        duration_ms: v["durationMs"].as_u64(),
        exit_code: v["exitCode"].as_i64().map(i32::try_from).transpose()?,
        peer: match known {
            Some(Attribution::Tool(p)) => Some(p),
            _ => None,
        },
    })
}

pub(super) fn detail(v: &Value) -> Result<Vec<Part>> {
    let mut out = vec![];
    let fields: &[&str] = match field(v, "type")? {
        "commandExecution" => {
            if let Some(command) = v["command"].as_str().filter(|s| s.chars().count() > 200) {
                out.push(text(command));
            }
            if v["status"] == "inProgress" {
                out.push(text("Running…"));
                return Ok(out);
            }
            let output = match v.get("aggregatedOutput") {
                Some(Value::String(s)) if !s.is_empty() => s,
                Some(Value::String(_) | Value::Null) => "No output",
                _ => bail!("Missing or invalid command output"),
            };
            out.push(text(output));
            return Ok(out);
        }
        "fileChange" => {
            for c in array(v, "changes")? {
                out.push(text(field(c, "path")?));
                out.push(text(field(c, "diff")?))
            }
            &[]
        }
        "reasoning" | "hookPrompt" => {
            let hook = v["type"] == "hookPrompt";
            for p in array(v, if hook { "fragments" } else { "summary" })? {
                out.push(text(if hook {
                    field(p, "text")?
                } else {
                    p.as_str().context("Invalid summary")?
                }));
            }
            &[]
        }
        "sleep" => {
            out.push(text(&format!(
                "{} ms",
                v["durationMs"].as_u64().context("Missing duration")?
            )));
            &[]
        }
        "imageView" | "imageGeneration" => {
            out.push(image());
            &["revisedPrompt", "failure"]
        }
        "plan" => &["text"],
        "functionCallOutput" => &["output"],
        "webSearch" => &["query", "action", "results"],
        "mcpToolCall" => &["arguments", "result", "error"],
        "dynamicToolCall" => &["arguments", "contentItems"],
        "collabAgentToolCall" => &["tool", "prompt", "agentsStates"],
        "subAgentActivity" => &["kind", "agentPath", "model"],
        _ => bail!("Not a saved step"),
    };
    for &key in fields {
        match &v[key] {
            Value::Null => {}
            Value::String(s) => out.push(text(s)),
            data => out.push(text(&serde_json::to_string_pretty(data)?)),
        }
    }
    Ok(out)
}
