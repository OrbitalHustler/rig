//! Only the admitted window has a reader. Its cursors and live socket die with it.
use super::*;
use crate::conversations::{
    CoreStore,
    codex::listener::history::{Earlier, Reader},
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
    Page { before: Option<String> },
    Detail { turn: String, item: String },
    Follow { view: String, turn: Option<String> },
}

pub struct Window {
    selections: Mutex<Option<HashMap<String, watch::Sender<u64>>>>,
    earlier: Mutex<HashMap<(String, String), Earlier>>,
    news: mpsc::Sender<Value>,
}

pub fn window() -> (Arc<Window>, mpsc::Receiver<Value>) {
    let (news, rx) = mpsc::channel(128);
    (
        Arc::new(Window {
            news,
            selections: Mutex::new(Some(HashMap::new())),
            earlier: Mutex::default(),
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
        let mut session = lane::session(&b)?;
        let reader = Reader {
            root: &b.root,
            thread: &b.thread,
            known: &|_, _, _| None,
        };
        let before = match request {
            Request::Detail { turn, item } => {
                return Ok(json!(reader.output(
                    &session.budget,
                    &mut session.client,
                    &turn,
                    &item
                )?));
            }
            Request::Page { before } => before,
            Request::Follow { .. } => unreachable!(),
        };
        let cursor = before
            .map(|id| {
                self.earlier
                    .lock()
                    .unwrap()
                    .get(&(rig.to_owned(), id))
                    .cloned()
                    .context("Stale page")
            })
            .transpose()?;
        let mut page = reader.read(cursor.as_ref(), |method, params| {
            session.budget.wait(session.client.call(method, params))
        })?;
        store.folders.read(rig, &b.thread, page.folders);
        for user in &mut page.users {
            attribute(db, rig, &b, user)?;
        }
        let before = if let Some(next) = page.earlier {
            let id = page.turns.first().context("Empty page")?.id.clone();
            self.earlier
                .lock()
                .unwrap()
                .insert((rig.into(), id.clone()), next);
            Some(id)
        } else {
            None
        };
        Ok(
            json!({"turns":page.turns,"users":page.users,"running":page.running,"revision":page.revision,"before":before}),
        )
    }
}

fn authored(db: &Connection, rig: &str, client: &str, text: &str) -> Result<Option<Saved>> {
    Ok(lookup(db, client)?.filter(|a| a.request.rig == rig && a.request.text == text))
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
        let cards = a.cards(db)?;
        if a.conflict.is_some()
            || !matches!(a.evidence, Evidence::Read(id) if user["turn"]==id.to_string())
            || a.item.as_deref() != user["item"].as_str()
        {
            if cards.is_some() {
                user["provisional"] = json!(true);
            }
            return Ok(());
        }
        if let Some(group) = cards {
            user["cards"] = serde_json::to_value(group)?;
        }
        user["source"] = json!(match a.request.source {
            Source::Agent { .. } => "Command",
            Source::Wake { .. } => "Wake",
            Source::Window | Source::Again { .. } | Source::Resume { .. } => "Window",
        });
    }
    Ok(())
}

struct Feed {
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
        let view = &self.view;
        let event = match m["method"].as_str() {
            Some("item/agentMessage/delta") => {
                json!({"view":view,"item":p["itemId"].as_str().context("Missing item")?,"delta":p["delta"].as_str().context("Missing delta")?})
            }
            Some("item/started" | "item/completed") => json!({"view":view,"refresh":true}),
            _ => return Ok(()),
        };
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
