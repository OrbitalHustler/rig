// Keep the exact draft text for client-id reconciliation. Only personal
// messages can supply images, even when a wake combines several authors.
use super::{Send, Source};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::path::Path;

const PNG: &str = "data:image/png;base64,";

fn ids(text: &str) -> impl Iterator<Item = &str> {
    text.split("[Screenshot ").skip(1).filter_map(|s| {
        let (id, _) = s.split_once(']')?;
        (id.len() == 96 && id.bytes().all(|c| c.is_ascii_hexdigit())).then_some(id)
    })
}

pub(crate) fn caption(text: &str) -> String {
    let mut output = text.to_owned();
    for id in ids(text) {
        output = output.replace(&format!("[Screenshot {id}]"), "[Screenshot]");
    }
    output
}

pub(super) fn input(db: &Connection, request: &Send) -> Result<Vec<Value>> {
    let mut parts = vec![json!({"type":"text","text":caption(&request.text)})];
    if !request.text.contains("[Screenshot ") {
        return Ok(parts);
    }
    let mut append = |text: &str| -> Result<()> {
        for id in ids(text) {
            let root = Path::new(db.path().context("Missing database")?)
                .parent()
                .context("Missing profile")?;
            let path = root.join("screenshots").join(format!("{id}.png"));
            parts.push(json!({"type":"localImage","path":path}));
        }
        Ok(())
    };
    match request.source {
        Source::Window | Source::Again { .. } => append(&request.text)?,
        Source::Wake { .. } => {
            let mut stmt =
                db.prepare("SELECT words FROM team_mail WHERE client=? AND personal ORDER BY id")?;
            for row in stmt.query_map([&request.client], |r| r.get::<_, String>(0))? {
                append(&row?)?;
            }
        }
        _ => {}
    }
    Ok(parts)
}

// A localImage can remain a path for start and steer. Send the bytes
// instead so restarting Codex never requires a Rig staging file.
pub(super) fn inline(expected: &[Value]) -> Result<Vec<Value>> {
    let mut input = vec![expected[0].clone()];
    for image in &expected[1..] {
        let path = image["path"].as_str().context("Invalid screenshot")?;
        let bytes =
            std::fs::read(path).context("Screenshot unavailable. Remove it and paste again.")?;
        ensure!(intact(image, &bytes), "Screenshot changed. Paste again.");
        input.push(json!({"type":"image","url":format!("{PNG}{}",STANDARD.encode(bytes))}));
    }
    Ok(input)
}

fn intact(expected: &Value, bytes: &[u8]) -> bool {
    let digest = Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<String>();
    expected["path"]
        .as_str()
        .is_some_and(|path| path.ends_with(&format!("{digest}.png")))
}

// Queue receipts include bytes. Deferred history identifies the attachment
// by the provider's client message ID and zero-based image position.
pub(in crate::conversations::codex::messaging) fn matches(
    actual: &Value,
    expected: &[Value],
    history_client: Option<&str>,
) -> bool {
    let Some(parts) = actual.as_array() else {
        return false;
    };
    parts.len() == expected.len()
        && parts[0]["type"] == "text"
        && parts[0]["text"] == expected[0]["text"]
        && parts[1..]
            .iter()
            .zip(&expected[1..])
            .enumerate()
            .all(|(index, (part, want))| {
                if part["type"] != "image" {
                    return false;
                }
                if let Some(client) = history_client
                    && let Some(reference) = part.get("imageRef")
                {
                    return reference["sourceKey"] == format!("{client}:{index}")
                        && reference["index"] == index + 1;
                }
                part["url"]
                    .as_str()
                    .and_then(|url| url.strip_prefix(PNG))
                    .and_then(|data| STANDARD.decode(data).ok())
                    .is_some_and(|bytes| intact(want, &bytes))
            })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_ordered_images_from_this_client_prove_delivery() {
        let expected = vec![
            json!({"type":"text","text":"look"}),
            json!({"path":"a"}),
            json!({"path":"b"}),
        ];
        let reference = |n: usize| json!({"type":"image","imageRef":{"index":n+1,"sourceKey":format!("client:{n}")}});
        let mut content = json!([expected[0], reference(0), reference(1)]);
        assert!(matches(&content, &expected, Some("client")));
        assert!(!matches(&content, &expected, Some("other")));
        assert!(!matches(&content, &expected, None));
        content[1] = reference(1);
        assert!(!matches(&content, &expected, Some("client")));
    }
}
