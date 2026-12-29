use anyhow::{Context, Result, bail, ensure};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use std::{fs::File, os::unix::fs::FileExt};

const LIMIT: u64 = 8 * 1024 * 1024;

#[derive(Deserialize)]
struct Record<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(borrow)]
    payload: &'a RawValue,
}

#[derive(Deserialize)]
struct Event<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
}

#[derive(Deserialize)]
struct TokenCount<'a> {
    #[serde(borrow)]
    info: &'a RawValue,
}

#[derive(Deserialize)]
struct Info {
    model_context_window: Option<u64>,
    last_token_usage: Option<LastUsage>,
    total_token_usage: Counts,
}

#[derive(Deserialize)]
struct Counts {
    input_tokens: u64,
    cached_input_tokens: Option<u64>,
    output_tokens: u64,
    reasoning_output_tokens: Option<u64>,
    total_tokens: u64,
}

#[derive(Deserialize)]
struct LastUsage {
    total_tokens: Option<u64>,
}

pub(in crate::conversations::codex) fn context(
    path: &std::path::Path,
) -> Result<(Option<u64>, Option<u64>)> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let info = latest(&file)?;
    Ok((
        info.model_context_window,
        info.last_token_usage.and_then(|c| c.total_tokens),
    ))
}

fn latest(file: &File) -> Result<Info> {
    let end = file.metadata()?.len();
    let start = end.saturating_sub(LIMIT);
    let mut tail = vec![0; (end - start) as usize];
    file.read_exact_at(&mut tail, start)?;
    let mut lines = tail
        .strip_suffix(b"\n")
        .context("Incomplete rollout")?
        .split(|b| *b == b'\n');
    if start != 0 {
        lines.next(); // The first record may be cut.
    }
    for line in lines.rev() {
        let record: Record = serde_json::from_slice(line)?;
        if record.kind != "event_msg" {
            continue;
        }
        let event: Event = serde_json::from_str(record.payload.get())?;
        if event.kind != "token_count" {
            continue;
        }
        let token: TokenCount = serde_json::from_str(record.payload.get())?;
        let Some(info) = serde_json::from_str::<Option<Info>>(token.info.get())? else {
            continue; // Rate limits alone carry no new measurement.
        };
        return Ok(info);
    }
    bail!("No saved measurement")
}

pub(super) fn snapshot(file: &File) -> Result<Value> {
    let c = latest(file)?.total_token_usage;
    ensure!(
        c.total_tokens < 1 << 53
            && c.input_tokens.checked_add(c.output_tokens) == Some(c.total_tokens)
            && c.cached_input_tokens.is_none_or(|v| v <= c.input_tokens)
            && c.reasoning_output_tokens
                .is_none_or(|v| v <= c.output_tokens),
        "Invalid token counts"
    );
    Ok(json!({
        "input": c.input_tokens, "cached": c.cached_input_tokens,
        "output": c.output_tokens, "reasoning": c.reasoning_output_tokens,
        "total": c.total_tokens
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn saved(data: &str) -> Result<Value> {
        let mut file = tempfile::tempfile()?;
        file.write_all(data.as_bytes())?;
        snapshot(&file)
    }

    fn event(counts: Value) -> String {
        format!(
            "{}\n",
            json!({"type":"event_msg","payload":{"type":"token_count","info":{
                "total_token_usage":counts,"last_token_usage":{"total_tokens":1}
            }}})
        )
    }

    #[test]
    fn latest_cumulative_even_after_reset() {
        let older = event(
            json!({"input_tokens":20,"output_tokens":10,"total_tokens":30,"cached_input_tokens":1,"reasoning_output_tokens":1}),
        );
        let last = event(json!({"input_tokens":0,"output_tokens":0,"total_tokens":0}));
        let limits = r#"{"type":"event_msg","payload":{"type":"token_count","info":null}}"#;
        assert_eq!(
            saved(&format!("{older}{older}{last}{last}{limits}\n")).unwrap(),
            json!({"input":0,"output":0,"total":0,"cached":null,"reasoning":null})
        );
    }

    #[test]
    fn invalid_measurement_never_falls_back() {
        let counts = json!({"input_tokens":10,"output_tokens":3,"total_tokens":13});
        let prior = event(counts.clone());
        for (key, v) in [
            ("cached_input_tokens", 11),
            ("reasoning_output_tokens", 4),
            ("output_tokens", -1),
            ("total_tokens", 14),
        ] {
            let mut bad = counts.clone();
            bad[key] = json!(v);
            assert!(saved(&format!("{prior}{}", event(bad))).is_err());
        }
        for suffix in [
            "{",
            "invalid\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\"}}\n",
        ] {
            assert!(saved(&format!("{prior}{suffix}")).is_err());
        }
        assert!(
            saved(&event(
                json!({"input_tokens":1_u64<<53,"output_tokens":0,"total_tokens":1_u64<<53})
            ))
            .is_err()
        );
    }

    #[test]
    fn only_complete_records_in_tail() {
        let report = event(json!({"input_tokens":10,"output_tokens":3,"total_tokens":13}));
        let large = format!(
            "{}\n",
            json!({"type":"response_item","payload":"x".repeat(LIMIT as usize)})
        );
        assert!(saved(&format!("{report}{large}")).is_err());
        assert_eq!(saved(&format!("{large}{report}")).unwrap()["total"], 13);
    }
}
