use super::{Budget, Client, Purpose, ThreadKind, rollout_path, verify_file};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

pub(crate) mod act;
mod history;

pub(super) mod usage;

pub enum Operation<'a> {
    Status,
    Read,
    Usage,
    Turns,
    Range {
        first: &'a str,
        last: &'a str,
        fingerprint: Option<&'a str>,
    },
}

pub enum Outcome {
    Success(Value),
    Uncertain(Value),
}

pub(crate) fn execute(
    root: &str,
    cwd: &str,
    id: &str,
    thread: &str,
    kind: ThreadKind,
    op: Operation,
) -> Result<Outcome> {
    let b = Budget::new()?;
    let mut daemon =
        Client::open(&b, root, Purpose::Messaging).context("Cannot verify Codex daemon")?;
    let metadata = daemon.metadata(&b, root, cwd, thread, kind)?;
    let status = &metadata["status"];
    status["type"].as_str().context("Missing thread status")?;
    let mut output = json!({"id":id,"threadId":thread});
    match op {
        Operation::Status => {
            output["status"] = status.clone();
            output["queue"] = b
                .wait(daemon.queue(thread))
                .context("Cannot read Codex queue")?;
        }
        Operation::Read => {
            let mut turns = vec![];
            let slice = super::listener::history::slice(
                thread,
                None,
                |method, args| b.wait(daemon.call(method, args)),
                |header, entries, _, _, complete| {
                    let items = entries
                        .into_iter()
                        .map(|mut entry| entry["item"].take())
                        .collect::<Vec<_>>();
                    let mut turn = project(
                        header["id"].as_str().context("Missing turn ID")?,
                        header["status"].as_str().context("Missing status")?,
                        &items,
                    )?;
                    if !complete {
                        turn["answered"] = json!(false);
                    }
                    turns.push(turn);
                    Ok(())
                },
            )
            .context("Cannot read Codex history")?;
            verify_file(rollout_path(root, thread, &metadata)?)?;
            output["turns"] = Value::Array(turns);
            output["earlier"] = json!(slice.earlier.is_some());
        }
        Operation::Usage | Operation::Turns | Operation::Range { .. } => {
            let source = history::Source::open(rollout_path(root, thread, &metadata)?)?;
            if matches!(op, Operation::Usage) {
                output["usage"] = source.usage()?;
            } else {
                let index = daemon.index(&b, thread)?;
                if let Operation::Range {
                    first,
                    last,
                    fingerprint,
                } = op
                {
                    output["turns"] = daemon.range(&b, thread, index, first, last)?;
                    let actual = history::fingerprint(&output)?;
                    ensure!(
                        fingerprint.is_none_or(|saved| saved == actual),
                        "Range fingerprint changed"
                    );
                    output["fingerprint"] = Value::String(actual);
                } else {
                    output["turns"] = Value::Array(index.turns);
                }
            }
            let current = daemon.metadata(&b, root, cwd, thread, kind)?;
            ensure!(current["path"] == metadata["path"], "Thread changed");
            source.verify(rollout_path(root, thread, &current)?)?;
        }
    }
    Ok(Outcome::Success(output))
}

fn receipt(reply: Value, client: &str, expected: &[Value]) -> Result<String> {
    let q = &reply["queuedSubmission"];
    ensure!(
        q["clientUserMessageId"] == client
            && act::screenshots::matches(&q["input"], expected, None),
        "Mismatched receipt"
    );
    Ok(q["id"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .context("Missing queue ID")?
        .into())
}

#[derive(Deserialize, Serialize)]
struct Entry {
    #[serde(rename(serialize = "queueId"))]
    id: String,
    #[serde(rename(deserialize = "clientUserMessageId", serialize = "clientId"))]
    client: String,
}

#[derive(Deserialize)]
struct Queue {
    data: Vec<Entry>,
    #[serde(rename = "nextCursor")]
    next: Option<String>,
}

impl Client {
    pub(super) async fn queue(&mut self, thread: &str) -> Result<Value> {
        let mut cursor = None;
        let mut entries = Vec::new();
        for _ in 0..64 {
            let params = json!({"threadId":thread,"cursor":cursor,"limit":50});
            let page: Queue =
                serde_json::from_value(self.call("thread/queue/list", params).await?)?;
            ensure!(
                page.data
                    .iter()
                    .all(|q| !q.id.is_empty() && !q.client.is_empty()),
                "Invalid queue"
            );
            entries.extend(page.data);
            if page.next.is_none() {
                return Ok(json!(entries));
            }
            ensure!(page.next != cursor, "Repeated cursor");
            cursor = page.next;
        }
        anyhow::bail!("Too many queue pages")
    }
}

fn project(id: &str, status: &str, items: &[Value]) -> Result<Value> {
    let mut messages = Vec::new();
    let mut users = 0;
    for item in items {
        match item["type"].as_str().context("Missing item type")? {
            "userMessage" => {
                ensure!(
                    item["clientId"].is_null() || item["clientId"].is_string(),
                    "Invalid client ID"
                );
                users += 1;
                let mut texts = Vec::new();
                for part in item["content"].as_array().context("Missing content")? {
                    if part["type"] == "text" {
                        texts.push(part["text"].as_str().context("Missing text")?);
                    }
                }
                messages.push(json!({"role":"user","clientId":item["clientId"],"texts":texts}));
            }
            "agentMessage" => {
                ensure!(
                    item["phase"].is_null() || item["phase"].is_string(),
                    "Invalid phase"
                );
                let text = item["text"].as_str().context("Missing agent text")?;
                messages.push(json!({"role":"assistant","text":text,"phase":item["phase"]}));
            }
            _ => {}
        }
    }
    let answered = status == "completed"
        && users == 1
        && messages.last().is_some_and(|m| {
            m["phase"] == "final_answer" && m["text"].as_str().is_some_and(|s| !s.trim().is_empty())
        });
    Ok(json!({"id":id,"status":status,"messages":messages,"answered":answered}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn answer_requires_a_single_user_and_completed_final_text() -> Result<()> {
        let user = json!({"type":"userMessage","clientId":"same","content":[{"type":"text","text":"question"}]});
        let answer = json!({"type":"agentMessage","phase":"final_answer","text":"done"});
        let turn = json!({"id":"one","status":"completed","items":[user,answer]});
        let project = |t: &Value| -> Result<Value> {
            Ok(json!([super::project(
                "one",
                t["status"].as_str().unwrap(),
                t["items"].as_array().unwrap()
            )?]))
        };
        assert_eq!(project(&turn)?[0]["answered"], true);
        for status in ["failed", "interrupted", "inProgress"] {
            let mut t = turn.clone();
            t["status"] = json!(status);
            assert_eq!(project(&t)?[0]["answered"], false);
        }
        for phase in [json!("commentary"), json!("partial_answer"), Value::Null] {
            let mut t = turn.clone();
            t["items"][1]["phase"] = phase;
            let result = project(&t)?;
            assert_eq!(result[0]["answered"], false);
            assert_eq!(result[0]["messages"][1]["text"], "done");
        }
        let mut t = turn.clone();
        t["items"][1]["text"] = json!(" ");
        assert_eq!(project(&t)?[0]["answered"], false);
        t["items"] = json!([user]);
        assert_eq!(project(&t)?[0]["answered"], false);
        t["items"] = json!([user, user, answer]);
        let result = project(&t)?;
        assert_eq!(result[0]["answered"], false);
        assert_eq!(result[0]["messages"].as_array().unwrap().len(), 3);
        Ok(())
    }

    #[test]
    fn receipt_matches_the_submission() {
        let q = json!({"id":"queue","clientUserMessageId":"key","input":[{"type":"text","text":"hello"}]});
        let check = |entry: Value| {
            receipt(
                json!({"queuedSubmission":entry}),
                "key",
                &[json!({"type":"text","text":"hello"})],
            )
        };
        assert_eq!(check(q.clone()).unwrap(), "queue");
        for field in ["id", "clientUserMessageId", "input"] {
            let mut changed = q.clone();
            changed[field] = Value::Null;
            assert!(check(changed).is_err());
        }
        let mut changed = q;
        changed["input"][0]["text"] = json!("other");
        assert!(check(changed).is_err());
    }
}
