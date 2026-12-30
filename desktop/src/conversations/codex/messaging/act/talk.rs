//! Only the admitted window has a reader. Its live socket dies with it.
mod background;
use super::*;
use crate::conversations::{
    CoreStore,
    codex::listener::history::{Edge, Reader},
};
use futures_util::StreamExt;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::Message;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Transfers,
    Background,
    BackgroundOutput {
        item: String,
        turn: Option<String>,
    },
    StopBackground {
        thread: String,
        item: String,
        process: String,
    },
    Receipts {
        clients: Vec<String>,
    },
    Page {
        before: Option<String>,
        after: Option<String>,
        around: Option<String>,
        item: Option<String>,
        #[serde(default)]
        open: Vec<String>,
    },
    Detail {
        turn: String,
        item: String,
    },
    Follow {
        view: String,
        turn: Option<String>,
    },
}

pub struct Window {
    selections: Mutex<Option<HashMap<String, watch::Sender<u64>>>>,
    news: mpsc::Sender<Value>,
}

pub fn window() -> (Arc<Window>, mpsc::Receiver<Value>) {
    let (news, rx) = mpsc::channel(128);
    (
        Arc::new(Window {
            news,
            selections: Mutex::new(Some(HashMap::new())),
        }),
        rx,
    )
}

impl Window {
    pub fn close(&self) {
        self.selections.lock().unwrap().take();
    }

    // Retain the last sequence even on leave. An earlier follow can still
    // be queued on the window connection when the leave gets here.
    fn select(&self, rig: &str, seq: u64) -> Result<watch::Receiver<u64>> {
        let mut state = self.selections.lock().unwrap();
        let feeds = state.as_mut().context("Window closed")?;
        let feed = feeds
            .entry(rig.to_owned())
            .or_insert_with(|| watch::Sender::new(0));
        ensure!(seq > *feed.borrow(), "Selection changed");
        feed.send_replace(seq);
        Ok(feed.subscribe())
    }

    pub fn execute(
        &self,
        store: &CoreStore,
        seq: u64,
        rig: &str,
        request: Request,
    ) -> Result<Value> {
        let _foreground = store.folders.foreground();
        {
            let pages = store.writer()?;
            let db = &pages.0;
            if matches!(request, Request::Transfers) {
                return crate::conversations::work::transfers(db, rig);
            }
            if crate::conversations::bridge::is_claude(db, rig)? {
                return match request {
                    Request::Page { before, .. } => {
                        let link = crate::conversations::load(db, rig)?;
                        drop(pages);
                        let mut page =
                            crate::conversations::bridge::history(link, before.as_deref())?;
                        if before.is_none() {
                            page["stream"] = store.see.observing(|live| {
                                Ok(json!(
                                    live.claude
                                        .get(rig)
                                        .filter(|s| s.connected() && !s.partial.is_empty())
                                        .map(|s| &s.partial)
                                ))
                            })?;
                        }
                        Ok(page)
                    }
                    Request::Transfers => unreachable!(),
                    Request::Receipts { .. } => Ok(json!([])),
                    Request::Follow { .. } => Ok(json!(true)),
                    Request::Detail { .. }
                    | Request::Background
                    | Request::BackgroundOutput { .. }
                    | Request::StopBackground { .. } => Ok(Value::Null),
                };
            }
        }
        if let Request::Follow { view, turn } = request {
            let mut selected = self.select(rig, seq)?;
            let Some(turn) = turn else {
                return Ok(json!(true));
            };
            let db = store.writer()?;
            let b = lane::binding(&db.0, rig)?;
            let mut s = lane::session(&b)?;
            s.budget.selection = Some(selected.clone());
            let lane = store.see.lanes.get(rig);
            let _guard = lane
                .provider
                .try_lock()
                .map_err(|_| anyhow::anyhow!("Busy"))?;
            let feed = Feed {
                book: store.see.book.get().cloned(),
                rig: rig.to_string(),
                db: db.0,
                lane: lane.clone(),
                view,
                turn,
                thread: b.thread,
                news: self.news.clone(),
            };
            s.join_active(false, |m| feed.event(m))?;
            std::thread::Builder::new()
                .name("conversation".into())
                .spawn(move || {
                    let mut socket = s.client.socket;
                    s.budget.runtime.block_on(async {
                        loop {
                            let frame = tokio::select! {
                                _=selected.changed()=>return,
                                frame=socket.next()=>frame,
                            };
                            match frame {
                                Some(Ok(Message::Text(text))) => {
                                    if serde_json::from_str(&text)
                                        .map_err(anyhow::Error::from)
                                        .and_then(|m| feed.event(m))
                                        .is_err()
                                    {
                                        break;
                                    }
                                }
                                Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                                _ => (),
                            }
                        }
                        let _ = feed.news.send(json!({"view":feed.view,"end":true})).await;
                    })
                })?;
            return Ok(json!(true));
        }
        let db = store.writer()?;
        let db = &db.0;
        let b = lane::binding(db, rig)?;
        if let Request::Receipts { clients } = request {
            let mut updates = vec![];
            for client in clients {
                if let Some(a) = lookup(db, &client)?
                    && a.request.rig == rig
                    && a.binding == b
                    && let Evidence::Read(turn) = a.evidence
                {
                    let mut user = json!({"client":client,"texts":[super::screenshots::caption(&a.request.text)],"turn":turn.to_string(),"item":a.item});
                    attach(db, &a, &mut user)?;
                    if user.get("source").is_some() {
                        updates.push(user)
                    }
                }
            }
            return Ok(json!(updates));
        }
        let mut session = lane::session(&b)?;
        let reader = Reader {
            root: &b.root,
            thread: &b.thread,
            known: &|_, _, _| None,
        };
        let edge = match request {
            Request::Background => return background::list(&mut session),
            Request::BackgroundOutput { item, turn } => {
                return background::output(&mut session, &item, turn);
            }
            Request::StopBackground {
                thread,
                item,
                process,
            } => {
                let lane = store.see.lanes.get(rig);
                let _guard = lane
                    .provider
                    .try_lock()
                    .map_err(|_| anyhow::anyhow!("Busy"))?;
                ensure!(
                    lane::binding(db, rig)? == b && b.thread == thread,
                    "Conversation changed"
                );
                return background::stop(&mut session, &item, &process);
            }
            Request::Detail { turn, item } => {
                return Ok(json!(reader.output(
                    &session.budget,
                    &mut session.client,
                    &turn,
                    &item
                )?));
            }
            Request::Page {
                before,
                after,
                around,
                item,
                open,
            } => {
                let forward = after.is_some();
                let center = around.is_some();
                after.or(around).or(before).map(|turn| Edge {
                    turn,
                    item,
                    open,
                    forward,
                    around: center,
                })
            }
            Request::Transfers | Request::Receipts { .. } | Request::Follow { .. } => {
                unreachable!()
            }
        };
        let mut read = |edge| {
            reader.read(edge, |method, params| {
                session.budget.wait(session.client.call(method, params))
            })
        };
        let mut page = read(edge.as_ref())?;
        if page.slice.reset {
            page = read(None)?;
            page.slice.reset = true;
        }
        store.folders.read(rig, &b.thread, page.folders);
        for user in &mut page.users {
            attribute(db, rig, &b, user)?;
        }
        let slice = page.slice;
        Ok(
            json!({"turns":page.turns,"users":page.users,"running":page.running,"revision":slice.revision,
        "before":slice.earlier.as_ref().map(|e|&e.turn),"item":slice.earlier.and_then(|e|e.item),"more":slice.more,"reset":slice.reset}),
        )
    }
}

fn authored(db: &Connection, rig: &str, client: &str, text: &str) -> Result<Option<Saved>> {
    Ok(lookup(db, client)?
        .filter(|a| a.request.rig == rig && super::screenshots::caption(&a.request.text) == text))
}

// The first line of a generated prompt is transport metadata. Do not
// publish it, even in the gap before Act can verify the exact read item.
pub(crate) fn is_delivery(db: &Connection, rig: &str, client: &str, text: &str) -> Result<bool> {
    let Some(a) = authored(db, rig, client, text)? else {
        return Ok(false);
    };
    Ok(a.binding == lane::binding(db, rig)? && a.cards(db)?.is_some())
}

pub(super) fn attribute(db: &Connection, rig: &str, b: &Binding, user: &mut Value) -> Result<()> {
    if let Some(client) = user["client"].as_str()
        && let Some([Value::String(text)]) = user["texts"].as_array().map(Vec::as_slice)
        && let Some(a) = authored(db, rig, client, text)?
        && &a.binding == b
    {
        attach(db, &a, user)?;
    }
    Ok(())
}

fn attach(db: &Connection, a: &Saved, user: &mut Value) -> Result<()> {
    let cards = a.cards(db)?;
    if a.conflict.is_some()
        || !matches!(a.evidence, Evidence::Read(id) if user["turn"]==id.to_string())
        || a.item.as_deref() != user["item"].as_str()
    {
        user["pending"] = json!(true);
        if cards.is_some() {
            user["provisional"] = json!(true);
        }
        return Ok(());
    }
    if let Some(group) = cards {
        user["cards"] = serde_json::to_value(group)?;
    }
    if let Some(u) = user.as_object_mut() {
        u.remove("pending");
        u.remove("provisional");
    }
    user["source"] = json!(match a.request.source {
        Source::Agent { .. } => "Command",
        Source::Wake { .. } => "Wake",
        Source::Promote { .. } | Source::Window | Source::Again { .. } | Source::Resume { .. } =>
            "Window",
    });
    Ok(())
}

struct Feed {
    book: Option<std::thread::Thread>,
    rig: String,
    db: rusqlite::Connection,
    lane: Arc<lane::Lane>,
    view: String,
    turn: String,
    thread: String,
    news: mpsc::Sender<Value>,
}
impl Feed {
    fn event(&self, m: Value) -> Result<()> {
        let p = &m["params"];
        if p["threadId"] != self.thread {
            return Ok(());
        }
        if m["method"] == "turn/completed" || m["method"] == "turn/started" {
            bail!("Turn changed")
        }
        if p["turnId"] != self.turn {
            return Ok(());
        }
        // Item notifications normally reach joined readers only. Never join
        // or resume a parent just for bookkeeping.
        if m["method"] == "item/started"
            && p["item"]["type"] == "contextCompaction"
            && let Some(worker) = &self.book
        {
            if let Err(e) = crate::conversations::bookkeeper::schedule(
                &self.db,
                &self.rig,
                crate::conversations::codex::listener::now(),
                true,
                None,
            ) {
                eprintln!("Cannot schedule bookkeeper: {e}");
            }
            worker.unpark();
        }
        let view = &self.view;
        let event = match m["method"].as_str() {
            Some("item/agentMessage/delta") => {
                json!({"view":view,"item":p["itemId"].as_str().context("Missing item")?,"delta":p["delta"].as_str().context("Missing delta")?})
            }
            Some("item/started" | "item/completed") => json!({"view":view,"refresh":true}),
            _ => return Ok(()),
        };
        // Let the normal observation commit at most one activity time per
        // sweep. Joining a running conversation is not itself progress.
        if event["delta"].as_str().is_some_and(|s| !s.is_empty()) {
            let mut slot = self.lane.stream.lock().unwrap();
            let at = crate::conversations::codex::listener::now();
            if slot.as_ref().is_none_or(|(_, last)| *last != at) {
                *slot = Some((self.turn.clone(), at));
            }
        }
        self.news.try_send(event).context("Reader behind")
    }
}

#[test]
fn folding_one_chat_leaves_its_neighbor_live() {
    let (window, _news) = window();
    let first = window.select("first", 1).unwrap();
    let second = window.select("second", 2).unwrap();
    assert!(!first.has_changed().unwrap());
    drop(window.select("first", 4).unwrap());
    assert!(first.has_changed().unwrap());
    assert!(window.select("first", 3).is_err());
    assert!(!second.has_changed().unwrap());
    window.close();
    assert!(second.has_changed().is_err());
    assert!(window.select("second", 5).is_err());
}
