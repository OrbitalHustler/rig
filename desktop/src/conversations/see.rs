//! The profile owner alone combines durable observations with live watch state.
use super::{
    CoreStore, IMPORTED,
    codex::{
        self,
        listener::{Listener, Update, now},
    },
    reads::Target,
    working_directory,
};
use anyhow::Result;
use rig_rules::{Time, Watch};
use rusqlite::Connection;
use std::{
    collections::HashMap,
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tokio::sync::watch;

pub(crate) mod record;
use codex::act;
#[cfg(test)]
mod tests;
mod view;

pub(crate) use record::Selection;

#[derive(Default)]
struct Live {
    watches: HashMap<String, Watch>,
    deadline: Option<Time>,
}

pub(crate) struct See {
    pub(crate) lanes: act::Lanes,
    live: Mutex<Live>,
    bindings: AtomicBool,
    changed: watch::Sender<()>,
}

impl Default for See {
    fn default() -> Self {
        Self {
            lanes: Default::default(),
            live: Mutex::default(),
            bindings: AtomicBool::new(true),
            changed: watch::channel(()).0,
        }
    }
}

impl CoreStore {
    pub fn dashboard_changes(&self) -> watch::Receiver<()> {
        self.see.changed.subscribe()
    }

    /// The worker owns its connection. No SQLite transaction or watch lock
    /// spans provider I/O. An unavailable provider never stops the editor.
    pub fn observe_conversations(self: &std::sync::Arc<Self>) {
        let mut listener = Listener::default();
        loop {
            let Ok(mut pages) = self.writer() else {
                eprintln!("Cannot open conversation storage");
                std::thread::sleep(Duration::from_secs(1));
                continue;
            };
            let db = &mut pages.0;
            let root = codex::home();
            if self.see.bindings.swap(false, Ordering::AcqRel)
                && let Err(error) = self.see.load(db, root.as_deref().ok(), &mut listener)
            {
                self.see.reload();
                eprintln!("Cannot read conversation bindings: {error}");
                std::thread::sleep(Duration::from_secs(1));
                continue;
            }
            // An empty profile has no Codex home yet. A committed binding
            // reopens discovery, without polling the database while idle.
            let root = root.unwrap_or_default();
            while !self.see.bindings.load(Ordering::Acquire) {
                self.see.expire();
                listener.poll(&root, |target, update| {
                    let read = matches!(update, Update::Read(_));
                    self.see.receive(db, target, update);
                    if read && let Err(e) = self.reconcile(db, &target.key) {
                        eprintln!("Delivery sweep failed: {e}")
                    }
                });
            }
        }
    }
}

impl See {
    pub(crate) fn watched<T>(&self, rig: &str, f: impl FnOnce(Watch) -> Result<T>) -> Result<T> {
        let live = self.live.lock().unwrap();
        f(live.watch(rig))
    }

    pub(crate) fn changed(&self) {
        self.changed.send_replace(());
    }

    pub fn reload(&self) {
        self.bindings.store(true, Ordering::Release);
    }

    fn expire(&self) {
        let mut live = self.live.lock().unwrap();
        if live.deadline.is_some_and(|at| now() >= at) {
            live.deadline = None;
            self.changed.send_replace(());
        }
    }

    fn load(&self, db: &Connection, home: Option<&str>, listener: &mut Listener) -> Result<()> {
        // As for clicks and snapshots, take the watch lock before SQLite.
        let mut live = self.live.lock().unwrap();
        let mut query = db.prepare(&format!(
            "SELECT rig,session,cwd,{IMPORTED},root FROM conversations
             WHERE provider='codex' AND session IS NOT NULL"
        ))?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let imported = row.get(3)?;
            let cwd = working_directory(db, row.get_ref(2)?.as_str()?, imported)?;
            let root = row.get_ref(4)?.as_str()?;
            // A historical folder need not still exist. The listener compares
            // the recorded cwd to the metadata without ever entering it.
            if Some(root) != home {
                let state = Update::Lost.watch(live.watch(&key));
                self.publish(&mut live, &key, state, false);
                continue;
            }
            listener.add(Target {
                key,
                thread: row.get(1)?,
                cwd,
                imported,
            });
        }
        Ok(())
    }

    fn receive(&self, db: &mut Connection, target: &Target, update: Update) {
        let mut live = self.live.lock().unwrap();
        let mut changed = false;
        let status = match update {
            Update::Read(read) => match record::observe(db, target, read, now()) {
                Ok(saved) => {
                    changed = saved;
                    Watch::Current
                }
                Err(error) => {
                    eprintln!("Failed to save conversation observation: {error}");
                    Update::Lost.watch(live.watch(&target.key))
                }
            },
            _ => update.watch(live.watch(&target.key)),
        };
        self.publish(&mut live, &target.key, status, changed);
    }

    fn publish(&self, live: &mut Live, key: &str, status: Watch, changed: bool) {
        if live.watches.insert(key.to_owned(), status) != Some(status) || changed {
            self.changed.send_replace(());
        }
    }

    pub fn dashboard(&self, db: &mut Connection) -> Result<serde_json::Value> {
        let mut live = self.live.lock().unwrap();
        let tx = db.transaction()?;
        let (value, deadline) = view::dashboard(&tx, &live, now())?;
        live.deadline = deadline;
        Ok(value)
    }

    pub fn act(&self, db: &mut Connection, selection: Selection) -> Result<serde_json::Value> {
        let live = self.live.lock().unwrap();
        if record::act(db, &live, selection, now())? {
            self.changed.send_replace(());
            Ok(serde_json::json!("applied"))
        } else {
            Ok(serde_json::json!("stale"))
        }
    }

    pub fn history(&self, db: &Connection, id: u64) -> Result<serde_json::Value> {
        record::history(db, id)
    }
}

impl Live {
    fn watch(&self, key: &str) -> Watch {
        self.watches.get(key).copied().unwrap_or_default()
    }
}
