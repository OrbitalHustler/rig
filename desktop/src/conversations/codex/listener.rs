//! Passive reader. Notifications invalidate a snapshot, never supply its contents.
use super::{Budget, Client, Purpose, ThreadKind, verify_history};
use anyhow::{Result, bail, ensure};
use futures_util::{SinkExt, StreamExt};
use rig_rules::{Snapshot, Time, Turn, TurnId, Watch};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, VecDeque},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio_tungstenite::tungstenite::Message;

pub(super) mod facts;
pub(crate) mod history;
#[cfg(test)]
mod proof;

pub(crate) struct Target {
    pub(crate) key: String,
    pub(crate) thread: String,
    pub(crate) cwd: String,
    pub(crate) imported: bool,
    // Advanced only by the writer, after its observation commits.
    pub(crate) previous: std::cell::Cell<Option<Option<TurnId>>>,
}

#[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", content = "text", rename_all = "camelCase")]
pub(crate) enum TurnLine {
    Task(String),
    Goal(String),
    Reply(String),
}

pub(crate) fn now() -> Time {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) struct Reading {
    pub snapshot: Snapshot,
    pub started: Option<Time>,
    pub activity: Option<Time>,
    pub line: Option<TurnLine>,
    // Only needed until See knows whether this is Rig's own envelope.
    pub input: Option<Box<(String, String)>>,
    pub earlier: Vec<(Turn, Option<TurnLine>)>,
    /// Includes the latest turn. A new request closes the preceding run,
    /// whereas a goal continuation has no initiating user message.
    pub requests: std::collections::HashSet<TurnId>,
    pub goal_started: Option<Time>,
    pub gap: bool,
}

pub(crate) enum Update {
    ToolFinished(String),
    Book {
        compact: bool,
        window: Option<u64>,
        used: Option<u64>,
    },
    Checking,
    Lost,
    Read(Reading),
    GoalChanged {
        paused: bool,
    },
    Input {
        client: Option<String>,
    },
}

impl Update {
    pub fn watch(&self, previous: Watch) -> Watch {
        match self {
            Self::Read(_) => Watch::Current,
            Self::ToolFinished(_) | Self::Book { .. } => previous,
            _ if matches!(previous, Watch::NotWatching { .. }) => previous,
            Self::Checking | Self::Input { .. } | Self::GoalChanged { .. } => Watch::CatchingUp,
            Self::Lost => Watch::NotWatching { since: now() },
        }
    }
}

const TICK: Duration = Duration::from_millis(200);
pub(crate) const REPAIR: Duration = Duration::from_secs(10);
const DEADLINE: Duration = Duration::from_secs(5);
// Private Codex rejected simultaneous reads at 200. Keep room for other
// clients and let stalled replies occupy only their own places in the queue.
const MAX_PENDING: usize = 32;

/// Core drives this on a dedicated blocking worker. Bindings are immutable.
/// A newly bound thread joins the existing socket without disturbing other reads.
#[derive(Default)]
pub(crate) struct Listener {
    threads: BTreeMap<String, Target>,
    session: Option<Session>,
}

impl Listener {
    pub fn add(&mut self, target: Target) {
        if let std::collections::btree_map::Entry::Vacant(slot) =
            self.threads.entry(target.thread.clone())
        {
            if let Some(session) = &mut self.session {
                session.ready.push_back(target.thread.clone());
            }
            slot.insert(target);
        }
    }

    pub(crate) fn invalidate(&mut self, thread: &str) {
        if let Some(s) = &mut self.session
            && self.threads.contains_key(thread)
        {
            s.invalidate(thread);
        }
    }

    pub fn poll(&mut self, root: &str, mut emit: impl FnMut(&Target, Update)) {
        if self.threads.is_empty() {
            std::thread::sleep(TICK);
            return;
        }
        let result = (|| -> Result<()> {
            if self.session.is_none() {
                self.session = Some(Session::open(root)?);
            }
            self.session
                .as_mut()
                .unwrap()
                .step(root, &self.threads, &mut emit)
        })();
        if result.is_err() {
            self.session = None;
            for t in self.threads.values() {
                emit(t, Update::Lost);
            }
            std::thread::sleep(TICK);
        }
    }
}

// One RPC at a time per conversation. Request IDs, not turn IDs, order replies.
// A revert can legitimately make an earlier turn the latest again.
enum Stage {
    Metadata,
    Goal(Value),
    Latest(Value, Value),
    Earlier(Box<CatchUp>),
    Invalidated,
}

struct CatchUp {
    read: Reading,
    through: Option<TurnId>,
    cursor: String,
}

fn first_user(header: &Value) -> Option<&Value> {
    header["items"]
        .as_array()?
        .iter()
        .find(|item| item["type"] == "userMessage")
}

impl CatchUp {
    fn begin(target: &Target, mut read: Reading, next: &Value) -> Result<StageResult> {
        // Enrollment settles historical work. An enrolled empty conversation,
        // by contrast, owes us all the turns since it was created.
        if let Some(through) = target.previous.get()
            && through != read.snapshot.turn.map(|t| t.id)
        {
            if let Some(cursor) = next.as_str() {
                return Ok(StageResult::More(Box::new(Self {
                    read,
                    through,
                    cursor: cursor.into(),
                })));
            }
            read.gap = through.is_some();
        }
        Ok(StageResult::Ready(Box::new(read)))
    }

    fn page(mut self: Box<Self>, result: Value) -> Result<StageResult> {
        let turns = result["data"]
            .as_array()
            .ok_or_else(|| anyhow::anyhow!("Missing turns"))?;
        for value in turns {
            let turn = facts::turn(value, None)?;
            if first_user(value).is_some() {
                self.read.requests.insert(turn.id);
            }
            self.read
                .earlier
                .push((turn, facts::turn_line(value, &Value::Null)));
            if Some(turn.id) == self.through {
                self.read.earlier.reverse();
                return Ok(StageResult::Ready(Box::new(self.read)));
            }
        }
        if let Some(next) = result["nextCursor"].as_str() {
            ensure!(
                !turns.is_empty() && self.cursor != next,
                "Stuck history cursor"
            );
            self.cursor = next.to_owned();
            return Ok(StageResult::More(self));
        }
        if let Some(through) = self.through {
            // A revert removed our boundary. Keep work started since then,
            // even if more than one turn finished before we reconnected.
            self.read
                .earlier
                .retain(|(t, _)| super::turn_millis(t.id) > super::turn_millis(through));
            self.read.gap = true;
        }
        self.read.earlier.reverse();
        Ok(StageResult::Ready(Box::new(self.read)))
    }
}

enum StageResult {
    More(Box<CatchUp>),
    Ready(Box<Reading>),
}

struct Pending {
    thread: String,
    stage: Stage,
    deadline: Instant,
}

struct Session {
    budget: Budget,
    client: Client,
    pending: BTreeMap<u32, Pending>,
    ready: VecDeque<String>,
    repair: Instant,
}

impl Session {
    fn open(root: &str) -> Result<Self> {
        // Bound the local handshake and socket writes separately from provider replies.
        let budget =
            Budget::with_limits(Duration::from_secs(u32::MAX.into()), Duration::from_secs(1))?;
        let client = Client::open(&budget, root, Purpose::Messaging)?;
        Ok(Self {
            budget,
            client,
            pending: BTreeMap::new(),
            ready: VecDeque::new(),
            repair: Instant::now(),
        })
    }

    fn send(&mut self, thread: String, stage: Stage) -> Result<()> {
        let (method, params) = match &stage {
            Stage::Metadata => ("thread/read", json!({"threadId":thread})),
            Stage::Goal(_) => ("thread/goal/get", json!({"threadId":thread})),
            Stage::Latest(..) => (
                "thread/turns/list",
                json!({"threadId":thread,"sortDirection":"desc","limit":1,"itemsView":"summary"}),
            ),
            Stage::Earlier(page) => (
                "thread/turns/list",
                json!({"threadId":thread,"sortDirection":"desc","limit":12,"itemsView":"summary","cursor":page.cursor}),
            ),
            Stage::Invalidated => unreachable!(),
        };
        let client = &mut self.client;
        client.next += 1;
        let id = client.next;
        let request = json!({"id":id,"method":method,"params":params});
        self.budget.wait(async {
            client
                .socket
                .send(Message::text(request.to_string()))
                .await?;
            Ok(())
        })?;
        self.pending.insert(
            id,
            Pending {
                thread,
                stage,
                deadline: Instant::now() + DEADLINE,
            },
        );
        Ok(())
    }

    fn invalidate(&mut self, thread: &str) {
        if let Some(read) = self.pending.values_mut().find(|read| read.thread == thread) {
            read.stage = Stage::Invalidated;
        } else if !self.ready.iter().any(|other| other == thread) {
            self.ready.push_back(thread.to_owned());
        }
    }

    fn step(
        &mut self,
        root: &str,
        threads: &BTreeMap<String, Target>,
        emit: &mut impl FnMut(&Target, Update),
    ) -> Result<()> {
        let now = Instant::now();
        // Deadlines and repairs run even if other chats send events continuously.
        self.pending.retain(|_, read| {
            if now < read.deadline {
                return true;
            }
            emit(&threads[&read.thread], Update::Lost);
            false
        });
        if now >= self.repair {
            for thread in threads.keys() {
                if !self.pending.values().any(|read| &read.thread == thread)
                    && !self.ready.contains(thread)
                {
                    self.ready.push_back(thread.clone());
                }
            }
            self.repair = now + REPAIR;
        }
        while self.pending.len() < MAX_PENDING
            && let Some(t) = self.ready.pop_front()
        {
            self.send(t, Stage::Metadata)?;
        }
        let Some(msg) = self.budget.wait(async {
            tokio::time::timeout(TICK, receive(&mut self.client))
                .await
                .ok()
                .transpose()
        })?
        else {
            return Ok(());
        };
        if let Some(method) = msg["method"].as_str() {
            let params = &msg["params"];
            if let Some(turn) = finished_tool(&msg)
                && let Some(target) = params["threadId"].as_str().and_then(|id| threads.get(id))
            {
                emit(target, Update::ToolFinished(turn.to_owned()));
            }
            let compact = method == "item/started" && params["item"]["type"] == "contextCompaction";
            let window = params["tokenUsage"]["modelContextWindow"].as_u64();
            if (compact
                || window.is_some()
                || (method == "item/completed"
                    && matches!(
                        params["item"]["type"].as_str(),
                        Some("agentMessage" | "userMessage")
                    )))
                && let Some(target) = params["threadId"].as_str().and_then(|id| threads.get(id))
            {
                let used = params["tokenUsage"]["last"]["totalTokens"].as_u64();
                emit(
                    target,
                    Update::Book {
                        compact,
                        window,
                        used,
                    },
                );
            }
            let message =
                method == "item/completed" && msg["params"]["item"]["type"] == "userMessage";
            if (message
                || matches!(
                    method,
                    "thread/status/changed"
                        | "thread/goal/updated"
                        | "thread/goal/cleared"
                        | "thread/queue/changed"
                        | "turn/completed"
                ))
                && let Some(t) = msg["params"]["threadId"].as_str()
                && let Some(target) = threads.get(t)
            {
                let update = if message {
                    Update::Input {
                        client: msg["params"]["item"]["clientId"].as_str().map(String::from),
                    }
                } else if matches!(method, "thread/goal/updated" | "thread/goal/cleared") {
                    Update::GoalChanged {
                        paused: msg["params"]["goal"]["status"] == "paused",
                    }
                } else {
                    Update::Checking
                };
                emit(target, update);
                self.invalidate(t);
            }
            return Ok(());
        }
        self.reply(root, threads, emit, msg)
    }

    fn reply(
        &mut self,
        root: &str,
        threads: &BTreeMap<String, Target>,
        emit: &mut impl FnMut(&Target, Update),
        msg: Value,
    ) -> Result<()> {
        let Some(Pending {
            thread,
            stage,
            deadline,
        }) = msg["id"]
            .as_u64()
            .and_then(|id| u32::try_from(id).ok())
            .and_then(|id| self.pending.remove(&id))
        else {
            // Retired ID. Never let a late response complete a newer request.
            return Ok(());
        };
        let target = &threads[&thread];
        let Ok(mut result) = super::result(msg) else {
            emit(target, Update::Lost);
            return Ok(());
        };
        match stage {
            _ if Instant::now() >= deadline => emit(target, Update::Lost),
            Stage::Invalidated => self.ready.push_back(thread),
            Stage::Metadata if verify(root, target, &result["thread"]).is_ok() => {
                self.send(thread, Stage::Goal(result))?;
            }
            Stage::Metadata => emit(target, Update::Lost),
            Stage::Goal(meta) => self.send(thread, Stage::Latest(meta, result))?,
            Stage::Latest(..) | Stage::Earlier(_) => {
                let page = match stage {
                    Stage::Latest(meta, goal) => {
                        let started = result["data"][0]["startedAt"].as_u64();
                        let cursor = result["nextCursor"].take();
                        let head = &result["data"][0];
                        // An idle resume can change the metadata timestamp. Only a
                        // running turn needs it for steps omitted from the summary.
                        let activity = if head["status"] == "inProgress" {
                            meta["thread"]["updatedAt"].as_u64()
                        } else {
                            head["completedAt"].as_u64()
                        }
                        .max(started);
                        let user = first_user(head);
                        let request = user.is_some();
                        let input =
                            user.filter(|_| head["status"] == "inProgress")
                                .and_then(|item| {
                                    let [part] = item["content"].as_array()?.as_slice() else {
                                        return None;
                                    };
                                    Some(Box::new((
                                        item["clientId"].as_str()?.to_owned(),
                                        part["text"].as_str()?.to_owned(),
                                    )))
                                });
                        let goal_started = goal["goal"]["createdAt"].as_u64();
                        facts::snapshot(&thread, meta, result, goal).and_then(|(snapshot, line)| {
                            CatchUp::begin(
                                target,
                                Reading {
                                    snapshot,
                                    started,
                                    activity,
                                    line,
                                    input,
                                    earlier: vec![],
                                    requests: snapshot
                                        .turn
                                        .filter(|_| request)
                                        .map(|t| t.id)
                                        .into_iter()
                                        .collect(),
                                    goal_started,
                                    gap: false,
                                },
                                &cursor,
                            )
                        })
                    }
                    Stage::Earlier(page) => page.page(result),
                    _ => unreachable!(),
                };
                match page {
                    Ok(StageResult::Ready(read)) => emit(target, Update::Read(*read)),
                    Ok(StageResult::More(page)) => self.send(thread, Stage::Earlier(page))?,
                    Err(_) => emit(target, Update::Lost),
                }
            }
        }
        Ok(())
    }
}

fn verify(root: &str, target: &Target, metadata: &Value) -> Result<()> {
    let id = ThreadKind::for_link(target.imported).validate(metadata, &target.cwd)?;
    ensure!(id == target.thread, "Unexpected thread");
    verify_history(root, id, metadata)
}

pub(crate) fn finished_tool(msg: &Value) -> Option<&str> {
    let p = &msg["params"];
    if msg["method"] == "item/completed"
        && matches!(
            p["item"]["type"].as_str(),
            Some(
                "commandExecution"
                    | "fileChange"
                    | "mcpToolCall"
                    | "dynamicToolCall"
                    | "collabAgentToolCall"
                    | "webSearch"
                    | "imageView"
                    | "imageGeneration"
            )
        )
    {
        p["turnId"].as_str()
    } else {
        None
    }
}

pub(crate) async fn receive(client: &mut Client) -> Result<Value> {
    while let Some(frame) = client.socket.next().await {
        match frame? {
            Message::Text(text) => {
                if let Ok(msg) = serde_json::from_str(&text) {
                    return Ok(msg);
                }
            }
            Message::Close(_) => break,
            _ => (),
        }
    }
    bail!("Codex disconnected")
}
