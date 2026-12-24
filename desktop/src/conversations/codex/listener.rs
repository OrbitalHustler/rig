//! Passive reader. Notifications invalidate a snapshot, never supply its contents.
#![allow(dead_code)] // Core integration follows the isolated listener proof.
use super::{Budget, Client, Purpose};
use anyhow::{Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use rig_rules::{Input, Time, Watch};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio_tungstenite::tungstenite::Message;

mod facts;
pub(crate) mod history;
#[cfg(test)]
mod proof;

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub(crate) enum TurnLine {
    Task(String),
    Goal(String),
    Reply(String),
}

fn now() -> Time {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

struct Session<'a> {
    budget: Budget,
    client: Client,
    threads: &'a BTreeSet<String>,
    dirty: &'a mut VecDeque<String>,
}

impl<'a> Session<'a> {
    fn open(
        root: &str,
        threads: &'a BTreeSet<String>,
        dirty: &'a mut VecDeque<String>,
    ) -> Result<Self> {
        // Bound each operation independently, not the lifetime of the reader.
        let budget =
            Budget::with_limits(Duration::from_secs(u32::MAX.into()), Duration::from_secs(5))?;
        let client = Client::open(&budget, root, Purpose::Messaging)?;
        Ok(Self {
            budget,
            client,
            threads,
            dirty,
        })
    }

    // Client::call skips notifications. Here coalesce them even during a read.
    fn read(&mut self, method: &str, params: Value) -> Result<Value> {
        let client = &mut self.client;
        client.next += 1;
        let id = client.next;
        let request = json!({"id":id,"method":method,"params":params});
        self.budget.wait(async {
            client
                .socket
                .send(Message::text(request.to_string()))
                .await?;
            loop {
                let mut msg = receive(client).await?;
                if msg["method"].is_string() {
                    invalidate(&msg, self.threads, self.dirty);
                    continue;
                }
                ensure!(msg["id"] == id, "Unexpected reply");
                return Ok(msg["result"].take());
            }
        })
    }

    fn follow(
        &mut self,
        emit: &mut impl FnMut(&str, Input, Option<TurnLine>),
        stop: &impl Fn() -> bool,
        failed: &mut BTreeMap<String, Time>,
    ) -> Result<()> {
        let mut refresh = Instant::now();
        while !stop() {
            if Instant::now() >= refresh {
                for t in self.threads {
                    enqueue(self.dirty, t);
                }
                refresh = Instant::now() + Duration::from_secs(10);
            }
            if self.dirty.is_empty() {
                let event = self.budget.wait(async {
                    tokio::time::timeout(Duration::from_millis(250), receive(&mut self.client))
                        .await
                        .ok()
                        .transpose()
                })?;
                if let Some(msg) = event {
                    invalidate(&msg, self.threads, self.dirty);
                }
            }
            // Pop before I/O. On reconnect unfinished peers remain ahead
            // of the timed-out thread when we enqueue the full set again.
            if let Some(t) = self.dirty.pop_front() {
                let metadata = self.read("thread/read", json!({"threadId":t}))?;
                let goal = self.read("thread/goal/get", json!({"threadId":t}))?;
                // The first message can appear just after the active notification.
                let history = self.read(
                    "thread/turns/list",
                    json!({"threadId":t,"sortDirection":"desc","limit":1,"itemsView":"summary"}),
                )?;
                // Discard a mixed snapshot if Codex changed during any of the three reads.
                if self.dirty.contains(&t) {
                    continue;
                }
                match facts::snapshot(&t, metadata, history, goal) {
                    Ok((snapshot, words)) => {
                        emit(&t, Input::Read(snapshot), words);
                        failed.remove(&t);
                        emit(&t, Input::Observe(Watch::Current), None);
                    }
                    Err(_) => {
                        let since = *failed.entry(t.clone()).or_insert_with(now);
                        emit(&t, Input::Observe(Watch::NotWatching { since }), None);
                    }
                }
            }
        }
        Ok(())
    }
}

fn enqueue(dirty: &mut VecDeque<String>, t: &str) {
    if !dirty.iter().any(|queued| queued == t) {
        dirty.push_back(t.to_owned());
    }
}

fn invalidate(msg: &Value, threads: &BTreeSet<String>, dirty: &mut VecDeque<String>) {
    if matches!(
        msg["method"].as_str(),
        Some("thread/status/changed" | "thread/goal/updated" | "thread/goal/cleared")
    ) && let Some(t) = msg["params"]["threadId"].as_str()
        && threads.contains(t)
    {
        enqueue(dirty, t);
    }
}

async fn receive(client: &mut Client) -> Result<Value> {
    while let Some(frame) = client.socket.next().await {
        match frame? {
            Message::Text(text) => return Ok(serde_json::from_str(&text)?),
            Message::Close(_) => break,
            _ => (),
        }
    }
    bail!("Codex disconnected")
}

/// Run on a dedicated blocking worker. The caller routes each thread to its Rig
/// conversation and consumes inputs synchronously in the order supplied. Replace the
/// line on each Read (including None). Observe changes only watch status.
pub(crate) fn listen(
    root: &str,
    threads: &BTreeSet<String>,
    mut connected: impl FnMut(u32, &str),
    mut emit: impl FnMut(&str, Input, Option<TurnLine>),
    stop: impl Fn() -> bool,
) {
    let mut failed = BTreeMap::new();
    let mut dirty = VecDeque::new();
    let mut peer = None;
    while !stop() {
        if let Ok(mut session) = Session::open(root, threads, &mut dirty) {
            if peer.as_ref() != Some(&session.client.daemon) {
                connected(session.client.daemon.pid, &session.client.daemon.start);
                peer = Some(session.client.daemon.clone());
            }
            for t in threads {
                if !failed.contains_key(t) {
                    emit(t, Input::Observe(Watch::CatchingUp), None);
                }
            }
            let _ = session.follow(&mut emit, &stop, &mut failed);
        }
        if stop() {
            return;
        }
        for t in threads {
            if !failed.contains_key(t) {
                let since = now();
                failed.insert(t.clone(), since);
                emit(t, Input::Observe(Watch::NotWatching { since }), None);
            }
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}
