//! A saved transcript, independent of See's notification socket. Core supplies
//! the verified thread binding and records, never a renderer-supplied cursor.
use super::{Budget, Client, facts};
use anyhow::{Context, Result, ensure};
use rig_rules::{
    Phase,
    history::{Body, Part, Peer, Person, SavedItem, Turn},
};
use serde_json::{Value, json};
use std::collections::HashSet;

mod project;
#[cfg(test)]
mod tests;

#[allow(dead_code)] // Peer links follow team settlement.
pub(crate) enum Attribution {
    From(Person),
    To(Person),
    Tool(Peer),
}

pub(crate) struct Reader<'a> {
    pub root: &'a str,
    pub thread: &'a str,
    // Exact (thread, turn, item) evidence owned by Rig.
    pub known: &'a dyn Fn(&str, &str, &str) -> Option<Attribution>,
}

#[derive(Clone)]
pub(crate) struct Earlier {
    thread: String,
    cursor: String,
    revision: Value,
}

#[derive(Clone, Default)]
pub(crate) struct Edge {
    pub turn: String,
    pub item: Option<String>,
    pub forward: bool,
    pub around: bool,
    pub open: Vec<String>,
}

#[derive(Default)]
pub(in crate::conversations::codex) struct Slice {
    pub revision: Value,
    pub earlier: Option<Edge>,
    pub more: bool,
    pub reset: bool,
}

pub(crate) struct Page {
    pub turns: Vec<Turn>,
    pub folders: Vec<Use>,
    pub(in crate::conversations::codex) slice: Slice,
    pub users: Vec<Value>,
    pub running: Option<String>,
}

fn data(reply: &Value) -> Result<&[Value]> {
    Ok(reply["data"].as_array().context("Missing history")?)
}
fn cursor(reply: &Value) -> Result<Option<&str>> {
    match reply.get("nextCursor") {
        Some(Value::Null) => Ok(None),
        Some(Value::String(s)) if !s.is_empty() => Ok(Some(s)),
        _ => anyhow::bail!("Invalid history cursor"),
    }
}
fn id(v: &Value) -> Result<&str> {
    v["id"]
        .as_str()
        .filter(|x| !x.is_empty())
        .context("Missing history ID")
}

/// Excerpts and folder indexing need whole turns.
pub(in crate::conversations::codex) fn visit(
    thread: &str,
    earlier: Option<&Earlier>,
    call: impl FnMut(&str, Value) -> Result<Value>,
    project: impl FnMut(&Value, Vec<Value>, bool) -> Result<()>,
) -> Result<(Value, Option<Earlier>)> {
    filtered(thread, earlier, false, call, |_| true, project)
}
fn filtered(
    thread: &str,
    earlier: Option<&Earlier>,
    first: bool,
    mut call: impl FnMut(&str, Value) -> Result<Value>,
    include: impl Fn(&str) -> bool,
    mut project: impl FnMut(&Value, Vec<Value>, bool) -> Result<()>,
) -> Result<(Value, Option<Earlier>)> {
    if let Some(old) = earlier {
        ensure!(old.thread == thread, "Wrong conversation")
    }
    let params = json!({"threadId":thread,"itemsView":"notLoaded","sortDirection":if first{"asc"}else{"desc"},"limit":if first{1}else{12},"cursor":earlier.map(|x|&x.cursor)});
    let headers = call("thread/turns/list", params.clone())?;
    let revision = &headers["itemsRevision"];
    ensure!(
        revision.is_string() || revision.is_null(),
        "Invalid history revision"
    );
    if let Some(old) = earlier {
        ensure!(old.revision == *revision, "History changed")
    }
    let next = cursor(&headers)?;
    let mut seen = HashSet::new();
    for header in data(&headers)?.iter().rev() {
        let turn = id(header)?;
        ensure!(seen.insert(turn), "Duplicate turn");
        if !include(turn) {
            continue;
        }
        let mut entries = vec![];
        let mut ids = HashSet::new();
        let mut cursors = HashSet::new();
        let mut after = None;
        loop {
            let mut result = call(
                "thread/items/list",
                json!({
                    "threadId":thread,"turnId":turn,"cursor":after,"sortDirection":"asc","limit":64,
                    "deferImages":true,"deferOutput":crate::conversations::codex::deferred_output()
                }),
            )?;
            for entry in result["data"].as_array_mut().context("Missing items")? {
                ensure!(entry["turnId"] == turn, "Wrong turn");
                let item = &entry["item"];
                let key = id(item)?;
                ensure!(ids.insert(key.to_owned()), "Duplicate item");
                entries.push(entry.take());
            }
            let Some(c) = cursor(&result)? else { break };
            ensure!(cursors.insert(c.to_owned()), "Repeated item cursor");
            after = Some(c.to_owned());
        }
        project(
            header,
            entries,
            earlier.is_none() && data(&headers)?.first() == Some(header),
        )?;
    }
    let check = call("thread/turns/list", params)?;
    ensure!(
        check["itemsRevision"] == *revision && data(&check)? == data(&headers)?,
        "History changed while reading"
    );
    if let Some(c) = next {
        ensure!(
            !seen.is_empty() && earlier.is_none_or(|old| old.cursor != c),
            "Invalid earlier page"
        );
    }
    Ok((
        revision.clone(),
        next.map(|c| Earlier {
            cursor: c.into(),
            thread: thread.into(),
            revision: revision.clone(),
        }),
    ))
}

// Seek by visible IDs, not saved Codex cursors. itemsRevision changes even
// on append. It must agree across calls WITHIN a page.
const LIMIT: usize = 48;
pub(in crate::conversations::codex) fn slice(
    thread: &str,
    edge: Option<&Edge>,
    mut call: impl FnMut(&str, Value) -> Result<Value>,
    mut project: impl FnMut(&Value, Vec<Value>, bool, bool, bool) -> Result<()>,
) -> Result<Slice> {
    let params = json!({"threadId":thread,"itemsView":"notLoaded","sortDirection":"desc","limit":if edge.is_some(){100}else{12}});
    let head = call("thread/turns/list", params.clone())?;
    let revision = &head["itemsRevision"];
    ensure!(
        revision.is_string() || revision.is_null(),
        "Invalid history revision"
    );
    let mut slice = Slice {
        revision: revision.clone(),
        ..Slice::default()
    };
    let mut headers = data(&head)?.to_vec();
    let mut next = cursor(&head)?.map(str::to_owned);
    let mut seen = HashSet::new();
    let mut index = 0;
    if let Some(edge) = edge {
        index = loop {
            if let Some(n) = headers.iter().position(|t| t["id"] == edge.turn)
                && (edge.forward || n + 12 < headers.len() || next.is_none())
            {
                break n;
            }
            let Some(c) = next.take() else {
                return Ok(Slice {
                    reset: true,
                    ..Slice::default()
                });
            };
            ensure!(seen.insert(c.clone()), "Repeated cursor");
            let mut query = params.clone();
            query["cursor"] = json!(c);
            let page = call("thread/turns/list", query)?;
            ensure!(page["itemsRevision"] == *revision, "History changed");
            headers.extend_from_slice(data(&page)?);
            next = cursor(&page)?.map(str::to_owned);
        };
    }
    // The two halves of a seek use the same exclusive walks as scrolling.
    // A turn-level action points at the end of the turn. Fetch its last
    // page directly, keeping the normal forward cursor for newer turns.
    let edge = if edge.is_some_and(|e| e.around && e.item.is_none()) {
        slice.more = index > 0;
        None
    } else {
        edge
    };
    let around = edge.is_some_and(|e| e.around);
    let forward = edge.is_some_and(|e| e.forward);
    let mut pages = vec![];
    let mut center = vec![];
    for asc in [false, true] {
        if !around && asc != forward {
            continue;
        }
        let start = index + usize::from(!asc && edge.is_some_and(|e| e.item.is_none()));
        let count = if asc {
            index + 1
        } else {
            headers.len() - start
        };
        let mut remaining = if around { LIMIT / 2 } else { LIMIT };
        let mut turns = HashSet::new();
        for n in 0..count.min(12) {
            let header = &headers[if asc { index - n } else { start + n }];
            let turn = id(header)?;
            ensure!(turns.insert(turn), "Duplicate turn");
            let boundary = edge.filter(|e| e.turn == turn);
            let anchor = boundary
                .and_then(|e| e.item.as_ref())
                .map(|item| json!({"type":"item","itemId":item}));
            let mut request = json!({"threadId":thread,"turnId":turn,"deferImages":true,"deferOutput":crate::conversations::codex::deferred_output()});
            let mut entries = vec![];
            let mut query = request.clone();
            request["sortDirection"] = json!(if asc { "asc" } else { "desc" });
            request["limit"] = json!(remaining);
            request["cursor"] = json!(anchor);
            let result = match call("thread/items/list", request) {
                Err(err) if anchor.is_some() && err.is::<super::super::MissingAnchor>() => {
                    return Ok(Slice {
                        reset: true,
                        ..Slice::default()
                    });
                }
                other => other?,
            };
            let rows = data(&result)?;
            let partial = cursor(&result)?.is_some();
            ensure!(
                rows.len() <= remaining && (!partial || !rows.is_empty()),
                "Invalid item page"
            );
            remaining -= rows.len();
            if asc && let Some(e) = boundary {
                if around {
                    entries = std::mem::take(&mut center);
                    let key = e.item.as_ref().context("Missing saved item")?;
                    query["itemIds"] = json!([key]);
                    let reply = call("thread/items/read", query)?;
                    let [entry] = data(&reply)? else {
                        anyhow::bail!("Missing saved item")
                    };
                    ensure!(id(&entry["item"])? == key, "Wrong saved item");
                    entries.push(entry.clone());
                } else {
                    for chunk in e.open.chunks(100) {
                        query["itemIds"] = json!(chunk);
                        let reply = call("thread/items/read", query.clone())?;
                        ensure!(data(&reply)?.len() == chunk.len(), "Missing open item");
                        entries.extend_from_slice(data(&reply)?);
                    }
                }
            }
            entries.extend_from_slice(rows);
            let mut ids = HashSet::new();
            for entry in &entries {
                ensure!(
                    entry["turnId"] == turn && ids.insert(id(&entry["item"])?),
                    "Invalid history item"
                );
            }
            if !asc {
                entries.reverse();
            }
            let end = if asc { !partial } else { boundary.is_none() };
            let latest = data(&head)?.first() == Some(header);
            let stop = partial || remaining == 0 || n == 11 || n + 1 == count;
            if stop && (partial || n + 1 < count || (!asc && next.is_some())) {
                if asc {
                    slice.more = true;
                } else {
                    slice.earlier = Some(Edge {
                        turn: turn.into(),
                        item: if partial {
                            Some(id(&entries[0]["item"])?.into())
                        } else {
                            None
                        },
                        ..Edge::default()
                    });
                }
            }
            if around && !asc && boundary.is_some() {
                center = entries;
            } else if end || !entries.is_empty() {
                pages.push((header, entries, latest, end, !partial && boundary.is_none()));
            }
            if stop {
                break;
            }
        }
        if !asc {
            pages.reverse();
        }
    }
    let check = call("thread/turns/list", params)?;
    ensure!(
        check["itemsRevision"] == *revision && data(&check)? == data(&head)?,
        "History changed while reading"
    );

    for (header, entries, latest, end, complete) in pages {
        project(header, entries, latest, end, complete)?;
    }
    Ok(slice)
}

impl Reader<'_> {
    #[allow(dead_code)] // Also usable without an existing provider session.
    pub(crate) fn page(&self, earlier: Option<&Edge>) -> Result<Page> {
        let b = Budget::new()?;
        let mut client = Client::open(&b, self.root, super::Purpose::Messaging)?;
        self.read(earlier, |method, params| {
            b.wait(client.call(method, params))
        })
    }

    pub(in crate::conversations::codex) fn read(
        &self,
        earlier: Option<&Edge>,
        mut call: impl FnMut(&str, Value) -> Result<Value>,
    ) -> Result<Page> {
        let mut images = vec![];
        let mut folders = vec![];
        let mut users = Vec::new();
        let mut running = None;
        let mut turns = vec![];
        let slice = slice(
            self.thread,
            earlier,
            &mut call,
            |header, entries, latest, at_end, complete| {
                let turn = id(header)?;
                let phase = facts::turn(header, None)?.phase;
                if complete && let Some(u) = directories(header, &entries)? {
                    folders.push(u)
                }
                if latest && matches!(phase, Phase::Running(_)) {
                    running = Some(turn.to_owned());
                }
                let mut items = vec![];
                for entry in entries {
                    let item = &entry["item"];
                    let key = id(item)?;
                    if item["type"] == "userMessage" {
                        for (index, part) in item["content"]
                            .as_array()
                            .context("Missing content")?
                            .iter()
                            .enumerate()
                        {
                            if part["type"] == "image"
                                && let Some(reference) = part.get("imageRef")
                            {
                                images.push((
                                    turns.len(),
                                    items.len(),
                                    index,
                                    reference["sourceKey"].clone(),
                                ));
                            }
                        }
                        users.push(json!({"turn":turn,"item":key,"client":item["clientId"],
                         "texts":item["content"].as_array().context("Invalid input")?.iter()
                           .filter(|p|p["type"]=="text").map(|p| &p["text"]).collect::<Vec<_>>()}));
                    }
                    items.push(SavedItem {
                        id: key.to_owned(),
                        at_ms: entry["startedAtMs"]
                            .as_u64()
                            .or_else(|| entry["completedAtMs"].as_u64()),
                        body: project::body(
                            item,
                            (self.known)(self.thread, turn, key),
                            matches!(phase, Phase::Running(_)),
                        )?,
                    });
                }
                let end = match phase {
                    Phase::Abandoned => Some(("Cut off", true)),
                    Phase::Interrupted(_) => Some(("Stopped by you", false)),
                    Phase::Failed(_) | Phase::UsageLimited => Some((
                        header["error"]["message"].as_str().unwrap_or("Failed"),
                        true,
                    )),
                    _ => None,
                };
                if at_end && let Some((text, error)) = end {
                    // Codex item IDs are nonempty. This local notice is never fetchable.
                    items.push(SavedItem {
                        id: String::new(),
                        at_ms: header["completedAt"]
                            .as_u64()
                            .and_then(|s| s.checked_mul(1000)),
                        body: Body::Notice {
                            text: text.into(),
                            error,
                        },
                    });
                }
                turns.push(Turn {
                    id: turn.to_owned(),
                    items,
                });
                Ok(())
            },
        )?;
        // Keep the page request small. Fetch only the saved user images on
        // this page, using trusted turn and item IDs. A missing image must
        // not prevent the rest of the transcript from being read.
        for (t, i, index, source_key) in images {
            let turn = &mut turns[t];
            let item = &mut turn.items[i];
            if let Body::Message { parts, .. } = &mut item.body
                && let Some(Part::Image { source, .. }) = parts.get_mut(index)
                && let Ok(reply) = call(
                    "thread/images/read",
                    json!({"threadId":self.thread,"turnId":turn.id,"itemId":item.id,"index":index,"sourceKey":source_key}),
                )
            {
                *source = reply["url"].as_str().and_then(project::preview);
            }
        }
        Ok(Page {
            folders,
            turns,
            users,
            running,
            slice,
        })
    }

    #[cfg(test)]
    pub(crate) fn detail(&self, turn: &str, item: &str) -> Result<Vec<Part>> {
        let b = Budget::new()?;
        let mut client = Client::open(&b, self.root, super::Purpose::Messaging)?;
        self.output(&b, &mut client, turn, item)
    }

    pub(in crate::conversations::codex) fn output(
        &self,
        b: &Budget,
        client: &mut Client,
        turn: &str,
        item: &str,
    ) -> Result<Vec<Part>> {
        let reply = b.wait(client.call(
            "thread/items/read",
            json!({"threadId":self.thread,"turnId":turn,"itemIds":[item],"deferImages":true}),
        ))?;
        detail(&reply, turn, item)
    }
}

fn detail(reply: &Value, turn: &str, item: &str) -> Result<Vec<Part>> {
    let [entry] = data(reply)? else {
        anyhow::bail!("Missing or ambiguous output")
    };
    ensure!(
        entry["turnId"] == turn
            && id(&entry["item"])? == item
            && matches!(entry.get("outputDeferred"), None | Some(Value::Bool(false))),
        "Wrong or incomplete output"
    );
    project::detail(&entry["item"])
}

pub(crate) struct Use {
    pub turn: String,
    pub dirs: HashSet<String>,
    pub ended: bool,
}
fn directories(header: &Value, entries: &[Value]) -> Result<Option<Use>> {
    let t = facts::turn(header, None)?;
    if matches!(t.phase, Phase::Running(_)) {
        return Ok(None);
    }
    let dirs = entries
        .iter()
        .map(|e| &e["item"])
        .filter(|i| {
            i["type"] == "commandExecution"
                && matches!(i["status"].as_str(), Some("completed" | "failed"))
        })
        .filter_map(|i| i["cwd"].as_str())
        .filter(|p| std::path::Path::new(p).is_absolute())
        .map(str::to_owned)
        .collect();
    Ok(Some(Use {
        turn: t.id.to_string(),
        ended: t.phase != Phase::Abandoned,
        dirs,
    }))
}
impl Reader<'_> {
    pub(crate) fn checkout_page(
        &self,
        cwd: &str,
        imported: bool,
        earlier: Option<&Earlier>,
        include: impl Fn(&str) -> bool,
        foreground: tokio::sync::watch::Receiver<u64>,
    ) -> Result<(Vec<Use>, Option<Earlier>)> {
        let mut b = Budget::new()?;
        ensure!(*foreground.borrow() == 0, "Foreground request");
        b.selection = Some(foreground);
        let mut c = Client::open(&b, self.root, super::Purpose::Messaging)?;
        c.metadata(
            &b,
            self.root,
            cwd,
            self.thread,
            super::ThreadKind::for_link(imported),
        )?;
        let mut uses = vec![];
        let (_, next) = filtered(
            self.thread,
            earlier,
            false,
            |method, p| b.wait(c.call(method, p)),
            include,
            |h, items, _| {
                if let Some(row) = directories(h, &items)? {
                    uses.push(row)
                }
                Ok(())
            },
        )?;
        Ok((uses, next))
    }
}

pub(crate) type Excerpt = (Value, Vec<(String, u64)>);

pub(crate) fn excerpt(
    root: &str,
    cwd: &str,
    thread: &str,
    imported: bool,
    end: &str,
    phase: &str,
    unnamed: bool,
) -> Result<Excerpt> {
    let b = Budget::new()?;
    let mut c = Client::open(&b, root, super::Purpose::Messaging)?;
    c.metadata(&b, root, cwd, thread, super::ThreadKind::for_link(imported))?;
    let mut call = |method: &str, p| b.wait(c.call(method, p));
    let mut rows = Vec::new();
    let (revision, older) = visit(thread, None, &mut call, |h, items, latest| {
        let t = facts::turn(h, None)?;
        if latest {
            ensure!(
                id(h)? == end && serde_json::to_string(&t.phase)? == phase,
                "Ending changed"
            )
        }
        let at = h["completedAt"]
            .as_u64()
            .unwrap_or(super::super::turn_millis(t.id) / 1000);
        let status = if t.phase == Phase::Abandoned {
            "cut off"
        } else {
            field_status(h)?
        };
        rows.push((
            (id(h)?.to_string(), at),
            json!({"status":status,"messages":messages(items)}),
        ));
        Ok(())
    })?;
    ensure!(!rows.is_empty());
    let mut input = json!({});
    if older.is_some() && unnamed {
        let (first_revision, _) = filtered(
            thread,
            None,
            true,
            &mut call,
            |_| true,
            |_, items, _| {
                if let Some(text) = messages(items).iter().find_map(|m| m["user"].as_str()) {
                    input["topicOnly"] = json!(text.chars().take(320).collect::<String>());
                }
                Ok(())
            },
        )?;
        ensure!(first_revision == revision);
    }
    bounded(input, rows, older.is_some(), unnamed)
}

fn field_status(h: &Value) -> Result<&str> {
    h["status"].as_str().context("Missing turn status")
}

fn messages(items: Vec<Value>) -> Vec<Value> {
    items
        .iter()
        .filter_map(|entry| {
            let item = &entry["item"];
            match item["type"].as_str()? {
                "userMessage" => Some(json!({"user":item["content"].as_array()?.iter()
                .filter_map(|p|p["text"].as_str()).collect::<Vec<_>>().join("\n")})),
                "agentMessage" => Some(json!({"agent":item["text"].as_str()?})),
                _ => None,
            }
        })
        .collect()
}

fn bounded(
    mut input: Value,
    mut rows: Vec<((String, u64), Value)>,
    mut partial: bool,
    unnamed: bool,
) -> Result<Excerpt> {
    let mut room = 120 * 1024usize;
    let mut keep = 0;
    for (_, row) in rows.iter().rev() {
        let Some(left) = room.checked_sub(serde_json::to_vec(row)?.len()) else {
            break;
        };
        room = left;
        keep += 1;
    }
    if unnamed
        && keep < rows.len()
        && !partial
        && let Some(topic) = rows[0].1["messages"]
            .as_array()
            .and_then(|m| m.iter().find_map(|v| v["user"].as_str()))
    {
        input["topicOnly"] = json!(topic.chars().take(320).collect::<String>());
    }
    if keep == 0 {
        // Retain the ending of an oversized reply, never imply complete coverage.
        let last = &mut rows.last_mut().context("No ending")?.1;
        let messages = last["messages"]
            .as_array_mut()
            .context("Missing messages")?;
        let message = messages.pop().context("Missing message")?;
        let (role, text) = message
            .as_object()
            .and_then(|m| m.iter().next())
            .context("Missing text")?;
        let text = text.as_str().context("Not text")?;
        messages.clear();
        messages.push(
            json!({(role):&text[text.ceil_char_boundary(text.len().saturating_sub(16000))..]}),
        );
        keep = 1;
        partial = true;
    }
    partial |= rows.len() > keep;
    rows.drain(..rows.len() - keep);
    if partial {
        input["partial"] = json!(true)
    }
    for (i, (_, row)) in rows.iter_mut().enumerate() {
        row["turn"] = json!(i + 1)
    }
    let (sources, turns): (Vec<_>, Vec<_>) = rows.into_iter().unzip();
    input["turns"] = Value::Array(turns);
    Ok((input, sources))
}
