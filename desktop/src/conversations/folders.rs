//! One background reader for this profile. Only verified histories supply
//! paths. No SQLite transaction spans a Codex or Git call.
use super::{
    CoreStore,
    codex::listener::{
        history::{Earlier, Reader, Use},
        now,
    },
    working_directory,
};
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet, VecDeque},
    path::Path,
    sync::{
        Arc, Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};
use tokio::sync::watch;
mod git;

#[derive(Default)]
pub(crate) struct Folders {
    sender: OnceLock<mpsc::Sender<Job>>,
    busy: watch::Sender<u64>,
    pulse: Mutex<Option<(Instant, bool)>>,
    waking: AtomicBool,
}
enum Job {
    Wake,
    Read(String, String, Vec<Use>),
    Expand,
}
pub(crate) struct Foreground<'a>(&'a Folders);
impl Drop for Foreground<'_> {
    fn drop(&mut self) {
        if self.0.busy.send_if_modified(|n| {
            *n -= 1;
            *n == 0
        }) {
            self.0.wake()
        }
    }
}
impl Folders {
    pub fn foreground(&self) -> Foreground<'_> {
        self.busy.send_modify(|n| *n += 1);
        Foreground(self)
    }
    pub fn start(&self, store: &Arc<CoreStore>) {
        self.sender.get_or_init(|| {
            let (send, receive) = mpsc::channel();
            let weak = Arc::downgrade(store);
            std::thread::spawn(move || {
                let mut worker = Worker::default();
                while let Ok(job) = receive.recv() {
                    let Some(store) = weak.upgrade() else { break };
                    let pulse = store.folders.dequeue(&job);
                    if let Err(e) = store
                        .writer()
                        .and_then(|mut p| worker.process(&store, &mut p.0, job, pulse))
                    {
                        eprintln!("Cannot inspect working folders: {e}");
                    }
                }
            });
            send
        });
    }
    fn dequeue(&self, job: &Job) -> Option<(Instant, bool)> {
        match job {
            Job::Wake => {
                self.waking.store(false, Ordering::Relaxed);
                None
            }
            Job::Expand => self.pulse.lock().unwrap().take(),
            _ => None,
        }
    }
    fn submit(&self, job: Job) {
        if let Some(s) = self.sender.get() {
            let _ = s.send(job);
        }
    }
    pub fn wake(&self) {
        if self.sender.get().is_some() && !self.waking.swap(true, Ordering::Relaxed) {
            self.submit(Job::Wake)
        }
    }
    pub fn read(&self, rig: &str, thread: &str, uses: Vec<Use>) {
        if !uses.is_empty() {
            self.submit(Job::Read(rig.into(), thread.into(), uses))
        }
    }
    pub fn expand(&self, refresh: bool) {
        if self.sender.get().is_none() {
            return;
        }
        let mut pulse = self.pulse.lock().unwrap();
        if pulse.is_none() {
            self.submit(Job::Expand);
        }
        *pulse = Some((Instant::now(), refresh || pulse.is_some_and(|(_, r)| r)))
    }
}

#[derive(Default)]
struct Worker {
    paths: VecDeque<String>,
    earlier: VecDeque<(String, Option<Earlier>)>,
}
impl Worker {
    fn process(
        &mut self,
        store: &CoreStore,
        db: &mut Connection,
        job: Job,
        pulse: Option<(Instant, bool)>,
    ) -> Result<()> {
        match job {
            Job::Read(rig, thread, uses) => save(store, db, &rig, &thread, uses)?,
            Job::Wake => {
                // Launch directories of managed chats are Rig's own private folders.
                let launches = db
                    .prepare(
                        "SELECT c.rig,c.session,c.cwd FROM conversations c
                        JOIN codex_imports USING(rig)
                        WHERE c.session IS NOT NULL AND NOT EXISTS(
                            SELECT 1 FROM folder_scan f
                            WHERE f.rig=c.rig AND f.thread=c.session AND f.turn='')",
                    )?
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    })?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                for (rig, thread, cwd) in launches {
                    save(
                        store,
                        db,
                        &rig,
                        &thread,
                        vec![Use {
                            turn: String::new(),
                            ended: true,
                            dirs: HashSet::from([cwd]),
                        }],
                    )?;
                }
                let pending = strings(
                    db,
                    "SELECT DISTINCT rig FROM folder_scan WHERE NOT ready",
                    [],
                )?;
                for rig in pending {
                    if *store.folders.busy.borrow() != 0 {
                        break;
                    }
                    let mut after = None;
                    while let Ok(Some(next)) = scan(store, db, &rig, after.as_ref(), true) {
                        after = Some(next);
                    }
                }
            }
            Job::Expand => {
                let Some((at, refresh)) = pulse else {
                    return Ok(());
                };
                let recent = || at.elapsed() < Duration::from_secs(2);
                if refresh {
                    self.earlier = strings(
                        db,
                        "SELECT rig FROM conversations WHERE session IS NOT NULL
                        AND provider='codex' ORDER BY number DESC",
                        [],
                    )?
                    .into_iter()
                    .map(|r| (r, None))
                    .collect();
                    self.paths = strings(db, "SELECT path FROM folder_state", [])?.into();
                    resolve(store, db, None)?;
                }
                while recent() {
                    let Some(path) = self.paths.pop_front() else {
                        break;
                    };
                    check(db, &path)?;
                    store.see.changed();
                }
                // The open list supplies one pulse at a time. Never wait for Act or Talk.
                for _ in 0..3.min(self.earlier.len()) {
                    if !recent() || *store.folders.busy.borrow() != 0 {
                        break;
                    }
                    let Some((rig, after)) = self.earlier.pop_front() else {
                        break;
                    };
                    match scan(store, db, &rig, after.as_ref(), false) {
                        Ok(Some(next)) => self.earlier.push_back((rig, Some(next))),
                        Err(_) if *store.folders.busy.borrow() != 0 => {
                            self.earlier.push_front((rig, after))
                        }
                        _ => {}
                    }
                }
            }
        }
        Ok(())
    }
}
fn strings(db: &Connection, query: &str, args: impl rusqlite::Params) -> Result<Vec<String>> {
    Ok(db
        .prepare(query)?
        .query_map(args, |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?)
}
fn scan(
    store: &CoreStore,
    db: &mut Connection,
    rig: &str,
    earlier: Option<&Earlier>,
    pending: bool,
) -> Result<Option<Earlier>> {
    let (root, thread, cwd, imported): (String, String, String, bool) = db.query_one(
        "SELECT root,session,cwd,rig IN (SELECT rig FROM codex_imports)
        FROM conversations WHERE rig=? AND provider='codex'",
        [rig],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
    )?;
    let cwd = working_directory(db, &cwd, imported)?;
    let turns: HashSet<_> = strings(
        db,
        "SELECT turn FROM folder_scan WHERE rig=? AND thread=? AND (NOT ready)=?",
        params![rig, thread, pending],
    )?
    .into_iter()
    .collect();
    if pending && turns.is_empty() {
        return Ok(None);
    }
    let reader = Reader {
        root: &root,
        thread: &thread,
        known: &|_, _, _| None,
    };
    let (uses, next) = reader.checkout_page(
        &cwd,
        imported,
        earlier,
        |t| turns.contains(t) == pending,
        store.folders.busy.subscribe(),
    )?;
    save(store, db, rig, &thread, uses)?;
    Ok(next)
}
fn check(db: &Connection, path: &str) -> Result<()> {
    let info = git::status(path).ok().map(|v| v.to_string());
    db.execute(
        "INSERT OR REPLACE INTO folder_state VALUES(?,?,?)",
        params![path, now(), info],
    )?;
    Ok(())
}
fn save(
    store: &CoreStore,
    db: &mut Connection,
    rig: &str,
    thread: &str,
    uses: Vec<Use>,
) -> Result<()> {
    if capture(db, rig, thread, uses)? {
        resolve(store, db, Some(rig))?;
    }
    Ok(())
}

// Either See or Talk can be first. A final ending supersedes a cut even
// when a running observation intervened or the provisional page arrives late.
pub(super) fn request(db: &Connection, rig: &str, thread: &str, t: rig_rules::Turn) -> Result<()> {
    db.execute(
        "INSERT INTO folder_scan VALUES(?,?,?,?,0)
        ON CONFLICT DO UPDATE SET final=1,ready=0 WHERE excluded.final>final",
        params![
            rig,
            thread,
            t.id.to_string(),
            t.phase != rig_rules::Phase::Abandoned
        ],
    )?;
    Ok(())
}
fn capture(db: &mut Connection, rig: &str, thread: &str, uses: Vec<Use>) -> Result<bool> {
    let mut added = false;
    let tx = db.transaction()?;
    for u in uses {
        let saved = tx.execute(
            "INSERT INTO folder_scan SELECT rig,session,?,?,1
            FROM conversations WHERE rig=? AND session=?
            ON CONFLICT DO UPDATE SET ready=1,final=excluded.final
            WHERE excluded.final>final OR (excluded.final=final AND NOT ready)",
            params![u.turn, u.ended, rig, thread],
        )?;
        if saved == 0 {
            continue;
        }
        added = true;
        for dir in u.dirs {
            tx.execute(
                "INSERT OR IGNORE INTO folder_use VALUES(?,?,?,?,NULL)",
                params![rig, thread, u.turn, dir],
            )?;
        }
    }
    tx.commit()?;
    Ok(added)
}
fn resolve(store: &CoreStore, db: &mut Connection, rig: Option<&str>) -> Result<()> {
    let dirs = db
        .prepare(
            "SELECT DISTINCT u.rig,u.dir,
                CASE WHEN c.rig NOT IN (SELECT rig FROM codex_imports) THEN c.cwd END
            FROM folder_use u JOIN conversations c ON c.rig=u.rig AND c.session=u.thread
            WHERE u.path IS NULL AND (?1 IS NULL OR u.rig=?1)",
        )?
        .query_map([rig], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut touched = BTreeSet::new();
    for (key, dir, managed) in dirs {
        let home = managed
            .map(|d| working_directory(db, &d, false))
            .transpose()?;
        let path = if home.as_ref() == Some(&dir) {
            None
        } else {
            let Ok(found) = git::root(&dir) else { continue };
            found.filter(|p| Some(p) != home.as_ref())
        };
        let tx = db.transaction()?;
        if let Some(path) = path {
            tx.execute(
                "UPDATE folder_use SET path=? WHERE rig=? AND dir=? AND path IS NULL",
                params![path, key, dir],
            )?;
            tx.execute(
                "INSERT OR IGNORE INTO folder_state VALUES(?,0,NULL)",
                [&path],
            )?;
            touched.insert(path);
        } else {
            tx.execute(
                "DELETE FROM folder_use WHERE rig=? AND dir=? AND path IS NULL",
                params![key, dir],
            )?;
        }
        tx.commit()?;
    }
    store.see.changed();
    for path in touched {
        check(db, &path)?;
        store.see.changed();
    }
    Ok(())
}

pub(crate) fn list(db: &Connection) -> Result<Vec<Value>> {
    let mut out = BTreeMap::new();
    let mut stmt = db.prepare(
        "SELECT coalesce(u.path,u.dir),coalesce(s.checked,0),s.info,c.number,max(u.turn),
            json_group_array(DISTINCT l.node) FILTER (WHERE l.node IS NOT NULL)
        FROM folder_use u LEFT JOIN folder_state s ON s.path=coalesce(u.path,u.dir)
        JOIN conversations c ON u.rig=c.rig AND u.thread=c.session
        LEFT JOIN links l ON l.rig=u.rig AND u.turn>=l.first_turn
            AND (l.ended IS NULL OR u.turn<=l.last_turn)
        GROUP BY coalesce(u.path,u.dir),c.number ORDER BY c.number",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let path: String = r.get(0)?;
        let checked: u64 = r.get(1)?;
        let info: Option<String> = r.get(2)?;
        let state: Option<Value> = info.as_deref().map(serde_json::from_str).transpose()?;
        let nodes: Vec<i64> = serde_json::from_str(r.get_ref(5)?.as_str()?)?;
        let item = out
            .entry(path.clone())
            .or_insert_with(|| json!({"path":path,"checked":checked,"info":state,"uses":[]}));
        let turn: String = r.get(4)?;
        let at = turn.parse().ok().map(super::codex::turn_millis);
        item["uses"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":r.get::<_,i64>(3)?.to_string(),"at":at,"nodes":nodes}));
    }
    Ok(out.into_values().collect())
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    node: i64,
    checkout: String,
    committed: bool,
    file: Option<String>,
}
impl Changes {
    pub(crate) fn read(self, reader: &super::RollbackReader) -> Result<Value> {
        let db = reader.connection()?;
        ensure!(crate::pages::visible(&db, self.node)?, "Missing node");
        ensure!(
            db.query_row(
                "SELECT EXISTS(
                    SELECT 1 FROM folder_use u JOIN folder_state s ON s.path=u.path
                    JOIN conversations c ON u.rig=c.rig AND u.thread=c.session
                    JOIN links l ON l.rig=u.rig AND u.turn>=l.first_turn
                    AND (l.ended IS NULL OR u.turn<=l.last_turn)
                    WHERE l.node=? AND u.path=? AND s.info IS NOT NULL
                )",
                params![self.node, self.checkout],
                |r| r.get::<_, bool>(0)
            )?,
            "Unknown workspace"
        );
        drop(db);
        ensure!(crate::profile::directory(&self.checkout), "Checkout moved");
        git::changes(&self.checkout, self.committed, self.file.as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_move_does_not_move_old_folders() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        crate::versions::startup(&mut db)?;
        db.execute_batch("INSERT INTO pages(id,token,position) VALUES(1,'a',0),(2,'b',1);
 INSERT INTO conversations(rig,provider,session,cwd,account,root) VALUES('a','codex','one','a','a','a'),('b','codex','two','b','a','a');
 INSERT INTO links(rig,node,first_turn,ended,last_turn) VALUES('a',1,'1',123,'2'),('a',2,'3',NULL,NULL),('b',2,NULL,NULL,NULL);
 INSERT INTO folder_state VALUES('/one',1,NULL);
 INSERT INTO folder_scan VALUES('a','one','2',1,1),('a','one','3',1,1),('b','two','1',1,1),('a','old','4',1,1);
 INSERT INTO folder_use VALUES('a','one','2','/one','/one'),('b','two','1','/one','/one'),('a','old','4','/one','/one');")?;
        let data = list(&db)?;
        assert_eq!(data.len(), 1);
        assert_eq!(
            data[0]["uses"],
            json!([{"id":"1","at":null,"nodes":[1]},{"id":"2","at":null,"nodes":[]}])
        );
        Ok(())
    }

    #[test]
    fn a_lost_job_never_disables_later_refreshes() {
        let f = Folders::default();
        f.expand(true);
        let (tx, rx) = mpsc::channel();
        f.sender.set(tx).unwrap();
        for _ in 0..2 {
            f.expand(true);
            f.wake();
            // Dequeue is before opening storage, even when that open fails.
            assert!(f.dequeue(&rx.try_recv().unwrap()).unwrap().1);
            let job = rx.try_recv().unwrap();
            assert!(matches!(job, Job::Wake));
            f.dequeue(&job);
        }
    }
    #[test]
    fn provisional_pages_never_hide_final_commands() -> Result<()> {
        use rig_rules::{Phase, Turn};
        let mut db = Connection::open_in_memory()?;
        crate::versions::startup(&mut db)?;
        db.execute_batch("INSERT INTO conversations(rig,provider,session,cwd,account,root) VALUES('a','codex','one','a','a','a')")?;
        for (n, early) in [true, false].into_iter().enumerate() {
            let id = rig_rules::TurnId::from_u128(n as u128);
            let page = |ended| {
                vec![Use {
                    turn: id.to_string(),
                    ended,
                    dirs: if ended {
                        HashSet::from(["/work".into()])
                    } else {
                        HashSet::new()
                    },
                }]
            };
            request(
                &db,
                "a",
                "one",
                Turn {
                    id,
                    phase: Phase::Abandoned,
                },
            )?;
            if early {
                capture(&mut db, "a", "one", page(false))?;
            }
            request(
                &db,
                "a",
                "one",
                Turn {
                    id,
                    phase: Phase::Completed(3),
                },
            )?;
            capture(&mut db, "a", "one", page(false))?;
            assert!(!db.query_one(
                "SELECT ready FROM folder_scan WHERE turn=?",
                [id.to_string()],
                |r| r.get::<_, bool>(0)
            )?);
            capture(&mut db, "a", "one", page(true))?;
            capture(&mut db, "a", "one", page(false))?;
            assert_eq!(list(&db)?[0]["path"], "/work");
        }
        Ok(())
    }
}
