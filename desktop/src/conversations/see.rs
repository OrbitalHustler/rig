//! The profile owner alone combines durable observations with live watch state.
use super::{
    CoreStore, IMPORTED,
    codex::{
        self,
        listener::{Listener, Target, Update, now},
    },
    together::folder::Mailboxes,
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
pub(crate) mod tests;
mod view;

pub(crate) use record::Selection;

#[derive(Default)]
pub(crate) struct Live {
    // One opportunity to deliver only mail already waiting at this step.
    pub(super) follow_up: HashMap<String, (String, i64)>,
    pub(super) context: HashMap<String, (u64, u64)>,
    pub(super) claude: HashMap<String, super::bridge::Session>,
    pub(super) start_failures: std::collections::HashSet<String>,
    watches: HashMap<String, Watch>,
    // No proof on disk. None while submitting, otherwise the unsaved outcome.
    pub(crate) submissions: HashMap<String, Option<&'static str>>,
    refresh: HashMap<String, String>,
    pub(super) permit: HashMap<String, super::together::goals::Permission>,
    idle_since: HashMap<String, Time>,
    deadline: Option<Time>,
}

pub(crate) struct See {
    pub(crate) lanes: act::Lanes,
    live: Mutex<Live>,
    bindings: AtomicBool,
    changed: watch::Sender<()>,
    activity: watch::Sender<()>,
    pub(super) book: std::sync::OnceLock<std::thread::Thread>,
}

impl Default for See {
    fn default() -> Self {
        Self {
            lanes: Default::default(),
            live: Mutex::default(),
            bindings: AtomicBool::new(true),
            changed: watch::channel(()).0,
            activity: watch::channel(()).0,
            book: Default::default(),
        }
    }
}

impl CoreStore {
    // Activity alone repaints the window without rescheduling delivery or journals.
    pub fn activity_changes(&self) -> watch::Receiver<()> {
        self.see.activity.subscribe()
    }

    pub fn dashboard_changes(&self) -> watch::Receiver<()> {
        self.see.changed.subscribe()
    }

    /// The worker owns its connection. No SQLite transaction or watch lock
    /// spans provider I/O. An unavailable provider never stops the editor.
    pub fn start_observers(self: &std::sync::Arc<Self>) -> Result<()> {
        self.folders.start(self);
        let worker = self.clone();
        let handle = std::thread::Builder::new()
            .name("bookkeeper".into())
            .spawn(move || super::bookkeeper::run(worker))?;
        self.see.book.set(handle.thread().clone()).ok();
        let store = self.clone();
        std::thread::Builder::new()
            .name("observer".into())
            .spawn(move || store.observe_conversations())?;
        Ok(())
    }
    fn observe_conversations(self: &std::sync::Arc<Self>) {
        let mut changes = self.dashboard_changes();
        let mut due = Some(0);
        let mut listener = Listener::default();
        let mut mail = Mailboxes::start(self.clone())
            .map_err(|e| eprintln!("Cannot watch agent commands: {e}"))
            .ok();
        loop {
            let Ok(mut pages) = self.writer() else {
                eprintln!("Cannot open conversation storage");
                std::thread::sleep(Duration::from_secs(1));
                continue;
            };
            let db = &mut pages.0;
            let root = codex::home();
            self.folders.wake();
            if self.see.bindings.swap(false, Ordering::AcqRel)
                && let Err(error) =
                    self.see
                        .load(db, root.as_deref().ok(), &mut listener, mail.as_mut())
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
                if changes.has_changed().unwrap_or(false) || due.is_some_and(|t| t <= now()) {
                    changes.borrow_and_update();
                    due = super::together::delivery::due(self, db, now()).unwrap_or_else(|e| {
                        eprintln!("Cannot settle waits: {e}");
                        Some(now() + 1)
                    });
                }
                if let Some(m) = &mut mail
                    && let Err(e) = self.see.observing(|live| m.collect(live))
                {
                    eprintln!("Cannot read agent commands: {e}");
                }
                for (_, thread) in self.see.live.lock().unwrap().refresh.drain() {
                    listener.invalidate(&thread);
                }
                listener.poll(&root, |target, update| {
                    let read = matches!(update, Update::Read(_));
                    if self.see.receive(db, target, update) && read {
                        self.folders.wake();
                    }
                    if read && let Err(e) = self.reconcile(db, &target.key) {
                        eprintln!("Delivery sweep failed: {e}")
                    }
                });
            }
        }
    }
}

impl See {
    pub(crate) fn deciding<T>(&self, f: impl FnOnce(&mut Live) -> Result<T>) -> Result<T> {
        f(&mut self.live.lock().unwrap())
    }

    pub(crate) fn observing<T>(&self, f: impl FnOnce(&Live) -> Result<T>) -> Result<T> {
        f(&self.live.lock().unwrap())
    }

    pub(crate) fn watched<T>(&self, rig: &str, f: impl FnOnce(Watch) -> Result<T>) -> Result<T> {
        let live = self.live.lock().unwrap();
        f(live.watch(rig))
    }

    pub(crate) fn tool_finished(&self, db: &Connection, rig: &str, turn: &str) -> Result<()> {
        self.deciding(|live| {
            let caller = super::together::number(db, rig)?;
            if super::together::delivery::waiting_turn(db, rig)?.as_deref() == Some(turn)
                && let Some(last) = super::together::delivery::last_waiting(db, caller)?
            {
                live.follow_up
                    .insert(rig.to_owned(), (turn.to_owned(), last));
                self.changed();
            }
            Ok(())
        })
    }

    pub(crate) fn changed(&self) {
        self.changed.send_replace(());
    }

    pub fn reload(&self) {
        self.bindings.store(true, Ordering::Release);
    }

    fn expire(&self) {
        let mut live = self.live.lock().unwrap();
        let n = live.claude.len();
        live.claude.retain(|_, s| s.connected());
        if n != live.claude.len() {
            self.changed.send_replace(());
        }
        if live.deadline.is_some_and(|at| now() >= at) {
            live.deadline = None;
            self.changed.send_replace(());
        }
    }

    fn load(
        &self,
        db: &Connection,
        home: Option<&str>,
        listener: &mut Listener,
        mut mail: Option<&mut Mailboxes>,
    ) -> Result<()> {
        // As for clicks and snapshots, take the watch lock before SQLite.
        let mut live = self.live.lock().unwrap();
        let mut query = db.prepare(&format!(
            "SELECT c.rig,c.session,c.cwd,c.{IMPORTED},c.root,s.rig,s.turn,c.provider FROM conversations c
             LEFT JOIN see s ON s.rig=c.rig WHERE c.session IS NOT NULL"
        ))?;
        let mut rows = query.query([])?;
        while let Some(row) = rows.next()? {
            let key: String = row.get(0)?;
            let imported = row.get(3)?;
            let cwd = working_directory(db, row.get_ref(2)?.as_str()?, imported)?;
            if row.get_ref(7)?.as_str()? == "claude" {
                if let Some(m) = &mut mail
                    && let Err(e) = m.add(&key, std::path::Path::new(&cwd))
                {
                    eprintln!("Cannot watch Claude folder: {e}");
                }
                continue;
            }
            let root = row.get_ref(4)?.as_str()?;
            // A historical folder need not still exist. The listener compares
            // the recorded cwd to the metadata without ever entering it.
            if Some(root) != home {
                let state = Update::Lost.watch(live.watch(&key));
                self.publish(&mut live, &key, state, false);
                continue;
            }
            let previous = if row.get_ref(5)?.as_str_or_null()?.is_some() {
                Some(
                    row.get_ref(6)?
                        .as_str_or_null()?
                        .map(rig_rules::TurnId::parse_str)
                        .transpose()?,
                )
            } else {
                None
            };
            if !imported
                && row.get_ref(2)?.as_str()?.starts_with("conversations/")
                && let Some(m) = &mut mail
                && let Err(e) = m.add(&key, std::path::Path::new(&cwd))
            {
                eprintln!("Cannot watch conversation folder: {e}");
            }
            listener.add(Target {
                key,
                thread: row.get(1)?,
                cwd,
                imported,
                previous: previous.into(),
            });
        }
        Ok(())
    }

    fn receive(&self, db: &mut Connection, target: &Target, update: Update) -> bool {
        if let Update::ToolFinished(turn) = update {
            if let Err(e) = self.tool_finished(db, &target.key, &turn) {
                eprintln!("Cannot check follow-ups: {e}");
            }
            return false;
        }
        if let Update::Book {
            compact,
            window,
            used,
        } = update
        {
            if let (Some(size), Some(tokens)) = (window, used)
                && size > 0
            {
                let pair = (size, tokens);
                if self
                    .live
                    .lock()
                    .unwrap()
                    .context
                    .insert(target.key.clone(), pair)
                    != Some(pair)
                {
                    self.changed();
                }
            }
            if let Err(e) = super::bookkeeper::schedule(db, &target.key, now(), compact, window) {
                eprintln!("Cannot schedule bookkeeper: {e}");
            }
            if compact && let Some(worker) = self.book.get() {
                worker.unpark();
            }
            return false;
        }
        let mut live = self.live.lock().unwrap();
        // A receipt arrived during this poll. Discard the older read even
        // if the matching notification has not arrived on this connection.
        if matches!(update, Update::Read(_)) && live.refresh.contains_key(&target.key) {
            return false;
        }
        let mut changed = live.intent(&target.key, &update);
        let status = match update {
            Update::Read(mut read) => {
                if let Some(turn) = read.snapshot.turn
                    && let Some((id, at)) = &*self.lanes.get(&target.key).stream.lock().unwrap()
                    && *id == turn.id.to_string()
                {
                    read.activity = read.activity.max(Some(*at));
                }
                match record::observe(db, target, read, now(), &mut live) {
                    Ok(saved) => {
                        changed |= saved.state;
                        if saved.activity && !changed {
                            self.activity.send_replace(());
                        }
                        Watch::Current
                    }
                    Err(error) => {
                        eprintln!("Failed to save conversation observation: {error}");
                        Update::Lost.watch(live.watch(&target.key))
                    }
                }
            }
            _ => update.watch(live.watch(&target.key)),
        };
        self.publish(&mut live, &target.key, status, changed);
        changed
    }

    fn publish(&self, live: &mut Live, key: &str, status: Watch, changed: bool) {
        if status != Watch::Current {
            live.idle_since.remove(key);
        }
        if matches!(status, Watch::NotWatching { .. }) {
            live.revoke(key);
        }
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
        let mut live = self.live.lock().unwrap();
        if record::act(db, &mut live, selection, now())? {
            self.changed.send_replace(());
            Ok(serde_json::json!("applied"))
        } else {
            Ok(serde_json::json!("stale"))
        }
    }

    pub fn pause_wakes(&self, db: &Connection, paused: bool) -> Result<serde_json::Value> {
        self.pause_at(db, paused, now)
    }

    pub(super) fn pause_at(
        &self,
        db: &Connection,
        paused: bool,
        clock: impl FnOnce() -> Time,
    ) -> Result<serde_json::Value> {
        let mut live = self.live.lock().unwrap();
        if db.execute(
            "UPDATE team_control SET paused=?1 WHERE paused!=?1",
            [paused],
        )? > 0
            && !paused
        {
            let at = clock();
            for since in live.idle_since.values_mut() {
                *since = at;
            }
        }
        if paused {
            live.permit.clear();
        }
        self.changed();
        Ok(serde_json::json!("applied"))
    }

    pub fn history(&self, db: &Connection, id: u64) -> Result<serde_json::Value> {
        record::history(db, id)
    }
}

impl Live {
    pub(crate) fn refresh(&mut self, rig: String, thread: &str) {
        self.idle_since.remove(&rig);
        self.watches
            .insert(rig.clone(), Update::Checking.watch(self.watch(&rig)));
        self.refresh.insert(rig, thread.to_owned());
    }

    #[cfg(test)]
    pub(crate) fn checked(keys: &[&str]) -> Self {
        Self {
            watches: keys
                .iter()
                .map(|k| (k.to_string(), Watch::Current))
                .collect(),
            ..Default::default()
        }
    }
    pub(crate) fn watch(&self, key: &str) -> Watch {
        if let Some(s) = self.claude.get(key) {
            return if s.connected() {
                Watch::Current
            } else {
                Watch::default()
            };
        }
        self.watches.get(key).copied().unwrap_or_default()
    }
}
