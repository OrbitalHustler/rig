//! Replay supported chat activity at Core's SQLite boundary. Only Codex is scripted.
use super::*;
use crate::conversations::{codex::act::tests as act, see::tests as see};
use Op::*;
use rig_rules::Turn;
use std::{collections::BTreeSet, fs::File, path::Path, sync::Arc};

const COUNT: Id = 20;
const START: Time = 2_000_000_000;

#[derive(Debug, Clone, Copy)]
enum Op {
    Add(Id, Id),
    Send(Id, Id),
    Wait(Id, Id),
    Read(Id),
    Finish(Id),
    Stop(Id),
    Resume(Id),
    Revert(Id),
    Click(Id),
    Pause(bool),
    Reopen,
    Timer,
    ExpiredUndo(Id),
    Deliver(Id, Reply),
    Late(Id),
}
#[derive(Debug, Clone, Copy)]
enum Reply {
    Queued,
    Read,
    Lost,
    Refused,
    Crash,
}

struct Life {
    core: Arc<CoreStore>,
    db: Connection,
    // External facts survive restarting Rig.
    history: BTreeMap<Id, Vec<Turn>>,
    done: BTreeMap<TurnId, Time>,
    late: BTreeMap<Id, String>,
    receipts: BTreeMap<String, String>,
    owners: BTreeMap<Id, Id>,
    reports: BTreeMap<Id, Option<Id>>,
    letters: BTreeMap<String, (Id, Id, String)>,
    sent: BTreeSet<(Id, String)>,
    consumed: BTreeSet<(Id, String)>,
    counts: BTreeMap<&'static str, usize>,
    board: Value,
    dir: tempfile::TempDir,
}

fn open(dir: &Path) -> Result<(Arc<CoreStore>, Connection)> {
    let core = CoreStore::open(dir, File::open(dir)?)?;
    let db = core.writer()?.0;
    core.see.deciding(|live| {
        let keys: Vec<_> = (1..=COUNT).map(key).collect();
        *live = Live::checked(&keys.iter().map(String::as_str).collect::<Vec<_>>());
        Ok(())
    })?;
    Ok((Arc::new(core), db))
}
fn key(i: Id) -> String {
    format!("chat-{i}")
}
fn uuid(n: u64) -> TurnId {
    TurnId::from_u128((0x019abc00000070008000000000000000_u128) + n as u128)
}

impl Life {
    fn new(dir: tempfile::TempDir) -> Result<Self> {
        crate::pages::Pages::open(&dir.path().join("pages.sqlite"))?;
        let (core, db) = open(dir.path())?;
        let mut life = Self {
            dir,
            core,
            db,
            history: BTreeMap::new(),
            done: BTreeMap::new(),
            late: BTreeMap::new(),
            receipts: BTreeMap::new(),
            owners: BTreeMap::new(),
            reports: BTreeMap::new(),
            letters: BTreeMap::new(),
            sent: BTreeSet::new(),
            consumed: BTreeSet::new(),
            counts: BTreeMap::new(),
            board: Value::Null,
        };
        for i in 1..=COUNT {
            life.db.execute(
                "INSERT INTO conversations(number,rig,cwd,account,root,session,provider)
                VALUES(?,?,'','','',?,'codex')",
                params![i, key(i), format!("thread-{}", key(i))],
            )?;
            life.history.insert(
                i,
                vec![Turn {
                    id: uuid(i),
                    phase: Phase::Running(None),
                }],
            );
            life.observe(i, START)?;
        }
        life.check(START)?;
        Ok(life)
    }
    fn hit(&mut self, name: &'static str) {
        *self.counts.entry(name).or_default() += 1;
    }

    fn turn(&self, i: Id) -> Turn {
        *self.history[&i].last().unwrap()
    }
    fn observe(&mut self, i: Id, at: Time) -> Result<()> {
        let turn = self.turn(i);
        self.core
            .see
            .deciding(|live| see::observe_turn(&mut self.db, live, &key(i), turn, at, false))
    }
    fn request(&mut self, i: Id, cmd: Command, at: Time) -> Result<()> {
        let r = Request {
            id: uuid(at).to_string(),
            rig: key(i),
            created: at * 1000,
            command: cmd,
        };
        let turn = self.turn(i).id;
        let replacing = matches!(r.command, Command::Wait { .. })
            && self
                .db
                .prepare("SELECT 1 FROM team_wait WHERE caller=?")?
                .exists([i])?;
        let ans = match self
            .core
            .see
            .deciding(|live| r.decide(&mut self.db, live, turn, false, json!({}), at))
        {
            Err(e) if e.is::<Refusal>() => r.refused(&mut self.db, i, e.to_string())?,
            other => other?,
        };
        self.receipts.insert(r.id.clone(), ans.to_string());
        if matches!(r.command, Command::Wait { .. }) && ans["waiting"] == true {
            ensure!(
                self.db
                    .prepare("SELECT 1 FROM team_wait WHERE caller=? AND request=?")?
                    .exists(params![i, r.id])?,
                "wait not saved #{i}"
            );
        }
        self.hit(match &r.command {
            _ if ans.get("error").is_some() => "command refused",
            Command::Add { .. } if ans["approvalRequired"] == true => "changed pilot",
            Command::Add { .. } => "add",
            Command::Send { .. } => "send",
            Command::Read { .. } => "read",
            Command::Wait { .. } if ans["waiting"] != true => "immediate",
            Command::Wait { .. } if replacing => "replace",
            Command::Wait { .. } => "sleep",
            Command::New { .. } => unreachable!(),
        });
        if let Some(value) = ans.get("notice") {
            let notice: Notice = serde_json::from_value(value.clone())?;
            for token in notice
                .results
                .into_iter()
                .map(|s| s.turn)
                .chain(notice.messages.into_iter().map(|m| m.text))
            {
                ensure!(
                    self.consumed.insert((i, token.clone())),
                    "duplicate notice #{i} {token}"
                );
                self.hit("direct item");
            }
        }
        if let Command::Send { target, text, .. } = &r.command
            && ans["accepted"] == true
        {
            self.letters
                .insert(r.id.clone(), (i, target.parse()?, text.clone()));
        }
        if let Command::Add { target, .. } = &r.command
            && ans.get("error").is_some()
        {
            let mut parent = Some(i);
            while let Some(n) = parent {
                if n.to_string() == *target {
                    break;
                }
                parent = self.owners.get(&n).copied();
            }
            ensure!(parent.is_some(), "valid adoption refused #{i} -> {target}");
        }
        if let Command::Add { target, .. } = &r.command
            && ans.get("error").is_none()
        {
            let child = target.parse()?;
            if ans["approvalRequired"] == true {
                ensure!(self.owners.contains_key(&child), "spurious reassignment");
                self.check(at)?;
                let result = self
                    .core
                    .see
                    .observing(|live| team::resolve(&mut self.db, live, &r.id, true))?;
                ensure!(result == "applied", "consent failed {result}");
            } else {
                ensure!(
                    self.owners.get(&child).is_none_or(|old| *old == i),
                    "changed pilot without consent"
                );
            }
            self.owners.insert(child, i);
        }
        ensure!(
            r.replay(&self.db, i)?.as_ref() == Some(&ans),
            "receipt replay changed"
        );
        Ok(())
    }

    fn step(&mut self, op: Op, at: Time) -> Result<()> {
        let running = |i| matches!(self.turn(i).phase, Phase::Running(_));
        match op {
            Add(i, j) if running(i) => self.request(
                i,
                Command::Add {
                    target: j.to_string(),
                    why: "Test".into(),
                },
                at,
            )?,
            Send(i, j) if running(i) => self.request(
                i,
                Command::Send {
                    target: j.to_string(),
                    text: format!("word-{at}."),
                    why: "Test".into(),
                },
                at,
            )?,
            Wait(i, j) if running(i) => self.request(
                i,
                Command::Wait {
                    targets: vec![j.to_string()],
                    after: Some(10),
                },
                at,
            )?,
            Read(i) if running(i) => self.request(i, Command::Read { target: None }, at)?,
            Stop(i) | Finish(i) if running(i) => {
                self.history.get_mut(&i).unwrap().last_mut().unwrap().phase =
                    if matches!(op, Stop(_)) {
                        Phase::Interrupted(at)
                    } else {
                        Phase::Completed(at)
                    };
                self.observe(i, at)?;
                self.hit(if matches!(op, Stop(_)) {
                    "stop"
                } else {
                    "finish"
                });
                if matches!(op, Finish(_)) && !ended_asleep(&self.db, i, self.turn(i).id)? {
                    let recipient: Option<Option<Id>> = self
                        .db
                        .query_row(
                            "SELECT pilot FROM team_stop WHERE subject=? AND turn=?",
                            params![i, self.turn(i).id.to_string()],
                            |r| r.get(0),
                        )
                        .optional()?;
                    ensure!(
                        recipient == Some(self.owners.get(&i).copied()),
                        "missing or misdirected report #{i}"
                    );
                    if recipient.flatten().is_some() {
                        self.hit("report");
                    }
                }
            }
            Resume(i) if !running(i) => {
                self.hit("resume");
                self.start(i, at)?;
            }
            Revert(i) if !running(i) && self.history[&i].len() > 1 => {
                self.hit("revert");
                self.history.get_mut(&i).unwrap().pop();
                let turn = self.turn(i);
                self.core.see.deciding(|live| {
                    see::observe_turn(&mut self.db, live, &key(i), turn, at, true)
                })?;
            }
            Click(i) | ExpiredUndo(i) => {
                let id = i.to_string();
                if let Some(row) = self.board["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|r| r["id"] == id && r["action"].is_string())
                {
                    let expired = matches!(op, ExpiredUndo(_));
                    if expired && row["action"] != "Undo" {
                        self.hit("skip");
                        return Ok(());
                    }
                    let applied = self
                        .core
                        .see
                        .deciding(|live| see::click(&mut self.db, live, row, at))?;
                    ensure!(applied != expired, "incorrect dashboard action #{i} {op:?}");
                    let event = if expired {
                        "expired undo rejected"
                    } else if row["action"] == "Undo" {
                        self.done.remove(&self.turn(i).id);
                        "undo"
                    } else {
                        self.done.insert(self.turn(i).id, at);
                        "done"
                    };
                    self.hit(event);
                } else {
                    self.hit("skip")
                }
            }
            Timer => {
                // Never launch provider work. All fixtures have agent mail only.
                if delivery::paused(&self.db)? {
                    delivery::due(&self.core, &mut self.db, at)?;
                    self.hit("timer");
                }
            }
            Reopen => {}
            Pause(paused) => {
                self.hit(if paused { "pause" } else { "unpause" });
                self.core.see.pause_at(&self.db, paused, || at)?;
            }
            Deliver(i, reply) => {
                let client = uuid(at).to_string();
                if let Some(text) = self
                    .core
                    .see
                    .deciding(|live| act::wake(&mut self.db, live, &key(i), &client, at))?
                {
                    ensure!(!delivery::paused(&self.db)?, "automatic send during pause");
                    self.hit(match reply {
                        Reply::Queued => "queued",
                        Reply::Read => "wake entered",
                        Reply::Lost => "queue error",
                        Reply::Crash => "pending at crash",
                        Reply::Refused => "stored refusal",
                    });
                    self.audit_send(i, &client, &text)?;
                    match reply {
                        Reply::Queued => act::outcome(
                            &mut self.db,
                            &self.core.see,
                            &client,
                            act::Outcome::Queued,
                        )?,
                        Reply::Read => self.enter(i, &client, at)?,
                        Reply::Refused => act::outcome(
                            &mut self.db,
                            &self.core.see,
                            &client,
                            act::Outcome::Refused,
                        )?,
                        Reply::Lost | Reply::Crash => {
                            if matches!(reply, Reply::Lost) {
                                act::outcome(
                                    &mut self.db,
                                    &self.core.see,
                                    &client,
                                    act::Outcome::QueueError,
                                )?;
                            }
                            self.late.insert(i, client);
                        }
                    }
                } else {
                    self.hit("no claim")
                }
            }
            Late(i) if !running(i) => {
                if let Some(client) = self.late.remove(&i) {
                    self.hit("late proof");
                    self.enter(i, &client, at)?;
                } else {
                    self.hit("skip")
                }
            }
            _ => self.hit("skip"),
        }
        Ok(())
    }
    fn start(&mut self, i: Id, at: Time) -> Result<()> {
        self.history.get_mut(&i).unwrap().push(Turn {
            id: uuid(at + START),
            phase: Phase::Running(None),
        });
        self.observe(i, at)
    }
    fn enter(&mut self, i: Id, client: &str, at: Time) -> Result<()> {
        self.start(i, at)?;
        let turn = self.turn(i).id;
        // A direct read during uncertainty is allowed. Late proof records
        // the original attempt, it is not another delivery.
        self.consumed.extend(Self::claimed(&self.db, client)?);
        act::outcome(
            &mut self.db,
            &self.core.see,
            client,
            act::Outcome::Entered(turn),
        )
    }

    fn claimed(db: &Connection, client: &str) -> Result<Vec<(Id, String)>> {
        let mut q = db.prepare(
            "SELECT caller,request FROM team_wait WHERE client=?1
            UNION ALL SELECT w.caller,json_extract(j.value,'$.turn')
                FROM team_wait w,json_each(w.notice,'$.results') j WHERE w.client=?1
            UNION ALL SELECT recipient,words FROM team_mail WHERE client=?1
            UNION ALL SELECT pilot,turn FROM team_stop WHERE client=?1",
        )?;
        Ok(q.query_map([client], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    fn audit_send(&mut self, i: Id, client: &str, text: &str) -> Result<()> {
        let claimed = Self::claimed(&self.db, client)?;
        ensure!(!claimed.is_empty(), "unaccounted send");
        for (to, token) in claimed {
            ensure!(
                to == i && text.matches(&token).count() == 1,
                "wrong delivery #{i} {token}"
            );
            ensure!(
                !self.consumed.contains(&(i, token.clone())),
                "already read #{i} {token}"
            );
            ensure!(self.sent.insert((i, token.clone())), "second send {token}");
        }
        Ok(())
    }

    fn check(&mut self, at: Time) -> Result<()> {
        let db = &self.db;
        let old: BTreeMap<String, String> = db
            .prepare("SELECT id,answer FROM team_request")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        ensure!(self.receipts == old, "receipt changed");
        let letters: BTreeMap<_, _> = db
            .prepare("SELECT request,sender,recipient,words FROM team_mail")?
            .query_map([], |r| Ok((r.get(0)?, (r.get(1)?, r.get(2)?, r.get(3)?))))?
            .collect::<rusqlite::Result<_>>()?;
        ensure!(self.letters == letters, "letter lost or changed");
        let mut stops = db.prepare("SELECT id,pilot,subject,turn FROM team_stop")?;
        let mut count = 0;
        for stop in stops.query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get::<_, Option<Id>>(1)?,
                r.get::<_, Id>(2)?,
                r.get::<_, String>(3)?,
            ))
        })? {
            let (id, pilot, child, turn) = stop?;
            count += 1;
            if !self.reports.contains_key(&id) && pilot.is_some() {
                ensure!(
                    pilot == self.owners.get(&child).copied(),
                    "wrong report owner #{child}"
                );
            }
            ensure!(
                *self.reports.entry(id).or_insert(pilot) == pilot,
                "report rerouted #{child} {turn}"
            );
        }
        ensure!(count == self.reports.len(), "lost report");
        let graph: BTreeMap<Id, Id> = db
            .prepare("SELECT number,pilot FROM conversations WHERE pilot IS NOT NULL")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        ensure!(graph == self.owners, "unexpected team");
        drop(stops);
        let board = self
            .core
            .see
            .observing(|live| see::board(&mut self.db, live, at))?;
        let rows = board["rows"].as_array().context("No dashboard")?;
        let db = &self.db;
        let mut pending = db.prepare("SELECT recipient FROM team_mail WHERE NOT seen AND client IS NULL
            UNION SELECT pilot FROM team_stop WHERE pilot IS NOT NULL AND NOT seen AND client IS NULL
            UNION SELECT caller FROM team_wait WHERE notice IS NOT NULL AND client IS NULL AND NOT withdrawn")?;
        ensure!(
            board["wakesPaused"] == delivery::paused(db)?,
            "wrong pause state"
        );
        let work: BTreeSet<Id> = pending
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for i in 1..=COUNT {
            let mut root = i;
            for depth in 0..=COUNT {
                let Some(parent) = graph.get(&root) else {
                    break;
                };
                ensure!(depth < COUNT, "reporting cycle");
                root = *parent;
            }
            let id = i.to_string();
            let mut visible = rows.iter().filter(|r| r["id"] == id);
            let row = visible.next();
            ensure!(visible.next().is_none(), "duplicate #{i}");
            let active = matches!(self.turn(i).phase, Phase::Running(_));
            if let Some(row) = row {
                ensure!(
                    row["pilot"] == json!(graph.get(&i).map(Id::to_string)),
                    "wrong lead #{i}"
                );
            }
            if db
                .prepare_cached("SELECT 1 FROM mail_waiting WHERE recipient=?")?
                .exists([i])?
            {
                ensure!(
                    row.is_some_and(|r| r["waiting"].as_u64().is_some_and(|n| n > 0)),
                    "invisible mail #{i}"
                );
            }
            let result = subject(db, i)?.1;
            let turn = self.turn(i).id;
            ensure!(
                result.done == self.done.get(&turn).map(|&at| (turn, at)),
                "wrong Done receipt #{i}"
            );
            if result.done.is_some() && row.is_some_and(|r| r["waiting"].is_number()) {
                ensure!(
                    row.unwrap()["section"] != "Done recently",
                    "hidden work #{i}"
                );
            }
            if work.contains(&i) {
                let state = if delivery::paused(db)? {
                    "paused with work"
                } else if result.held() {
                    "held with work"
                } else if active {
                    "busy with work"
                } else {
                    "ready with work"
                };
                *self.counts.entry(state).or_default() += 1;
            }
            if active
                || work.contains(&i)
                || (result.baseline != Some(self.turn(i).id)
                    && result
                        .done
                        .is_none_or(|(_, time)| at - time < rig_rules::RECENT))
                || sleeping(db, i, &result)?
            {
                ensure!(row.is_some(), "missing #{i}");
            }
            if work.contains(&i) && !active && !delivery::paused(db)? {
                ensure!(
                    row.unwrap()["section"] == "Interrupted"
                        || delivery::ready(db, &key(i))?.is_some()
                        || result.held(),
                    "stranded #{i}"
                );
            }
        }
        let mut failed =
            db.prepare("SELECT id FROM attempt WHERE evidence IN ('unknown','refused') OR diagnostic IS NOT NULL")?;
        for attempt in failed.query_map([], |r| r.get::<_, Id>(0))? {
            let id = attempt?.to_string();
            ensure!(
                board["issues"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|r| r["attempt"] == id)),
                "missing delivery warning {id}"
            );
        }
        self.board = board;
        Ok(())
    }
}

fn run(steps: &[(Time, Op)]) -> Result<Life> {
    let dir = tempfile::tempdir()?;
    let mut l = Life::new(dir)?;
    for &(at, op) in steps {
        l.step(op, at)?;
        if matches!(op, Reopen)
            || matches!(op, Deliver(_, Reply::Crash))
                && l.db
                    .prepare("SELECT 1 FROM attempt WHERE client=?")?
                    .exists([uuid(at).to_string()])?
        {
            l.hit("reopen");
            drop((l.db, l.core));
            (l.core, l.db) = open(l.dir.path())?;
            ensure!(
                !l.db
                    .prepare("SELECT 1 FROM attempt WHERE evidence='pending'")?
                    .exists([])?,
                "unrecovered claim"
            );
            for i in 1..=COUNT {
                l.observe(i, at)?;
            }
        }
        l.check(at)?;
        if let Deliver(i, _) = op
            && delivery::paused(&l.db)?
            && l.db
                .prepare("SELECT 1 FROM mail_waiting WHERE recipient=?")?
                .exists([i])?
        {
            l.hit("mail held by pause");
        }
    }
    Ok(l)
}

fn sequence(ops: &[Op]) -> Vec<(Time, Op)> {
    ops.iter()
        .scan(START, |at, &op| {
            *at += if matches!(op, ExpiredUndo(_)) {
                rig_rules::RECENT
            } else {
                1
            };
            Some((*at, op))
        })
        .collect()
}

#[test]
fn visible_revert_keeps_original_done_and_undo() -> Result<()> {
    let mut ops = vec![Finish(1), Click(1), Resume(1), Finish(1), Reopen, Revert(1)];
    let l = run(&sequence(&ops))?;
    ensure!(
        subject(&l.db, 1)?.1.done == Some((uuid(1), START + 2)),
        "lost original receipt"
    );
    let mut expiry = sequence(&ops);
    expiry.push((START + 2 + rig_rules::RECENT, Timer));
    let expired = run(&expiry)?;
    ensure!(
        !expired.board["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == "1"),
        "restarted Undo window"
    );
    ops.extend([Click(1), Resume(1), Finish(1), Revert(1)]);
    let l = run(&sequence(&ops))?;
    ensure!(
        subject(&l.db, 1)?.1.done.is_none() && l.counts.get("undo") == Some(&1),
        "Undo lost"
    );
    Ok(())
}

#[test]
fn revert_to_corrected_ending_is_news() -> Result<()> {
    let mut l = run(&sequence(&[Stop(1), Click(1), Resume(1), Finish(1)]))?;
    let corrected = Turn {
        id: uuid(1),
        phase: Phase::Completed(START + 1),
    };
    l.core
        .see
        .deciding(|live| see::observe_turn(&mut l.db, live, &key(1), corrected, START + 5, true))?;
    let rows = subject(&l.db, 1)?.1;
    ensure!(
        rows.done.is_none() && rows.view(START + 5).section == Some(rig_rules::Section::YourTurn),
        "correction hidden"
    );
    Ok(())
}

#[test]
fn visible_report_resurfaces_done_lead_without_starting_it() -> Result<()> {
    let l = run(&sequence(&[
        Add(1, 2),
        Finish(1),
        Click(1),
        Finish(3),
        Click(3),
        Pause(true),
        Finish(2),
        Reopen,
        Deliver(1, Reply::Read),
    ]))?;
    ensure!(
        l.board["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == "3" && r["section"] == "Done recently"),
        "unrelated lead changed"
    );
    let row = l.board["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == "1")
        .unwrap();
    ensure!(
        row["section"] == "Working" && row["waiting"] == 1 && row["action"] == "Undo",
        "lead in {}",
        row["section"]
    );
    ensure!(l.sent.is_empty() && l.turn(1).id == uuid(1), "lead started");
    Ok(())
}

#[test]
fn visible_queue_warning_requires_one_unbroken_stretch() -> Result<()> {
    let mut steps = sequence(&[Add(1, 2), Finish(1), Finish(2), Deliver(1, Reply::Queued)]);
    steps.extend([(START + 123, Pause(true)), (START + 723, Timer)]);
    let l = run(&steps)?;
    ensure!(
        l.sent.len() == 1 && l.board["issues"].is_null(),
        "pause warned"
    );
    steps.extend([(START + 724, Pause(false)), (START + 843, Timer)]);
    ensure!(run(&steps)?.board["issues"].is_null(), "pause counted");
    steps.extend([(START + 844, Reopen), (START + 963, Timer)]);
    let mut l = run(&steps)?;
    ensure!(l.board["issues"].is_null(), "restart counted");
    see::lose_watch(&l.core.see, &mut l.db, &key(1));
    l.check(START + 969)?;
    ensure!(l.board["issues"].is_null(), "lost watch counted");
    let idle = START + 970;
    l.observe(1, idle)?;
    l.observe(1, idle + 110)?;
    l.check(idle + 119)?;
    ensure!(l.board["issues"].is_null(), "early warning");
    l.check(idle + 120)?;
    ensure!(l.board["issues"][0]["id"] == "1", "repair reset the clock");
    l.enter(1, &uuid(START + 4).to_string(), idle + 121)?;
    l.check(idle + 121)?;
    ensure!(l.board["issues"].is_null(), "alert after read");
    Ok(())
}

#[test]
fn deadline_collects_both_reports_after_replacing_a_wait() -> Result<()> {
    let mut steps = sequence(&[
        Add(1, 2),
        Add(1, 3),
        Wait(1, 4),
        Wait(1, 2),
        Reopen,
        Finish(1),
        Pause(true),
        Finish(2),
        Finish(3),
        Pause(false),
        Deliver(1, Reply::Read),
    ]);
    // The second wait expires at +14. Both reports arrive before the claim.
    for event in &mut steps[7..] {
        event.0 += 6;
    }
    steps.push((START + 19, Deliver(1, Reply::Read)));
    let mut before = steps[..7].to_vec();
    before.push((START + 14, Timer));
    let first = run(&before)?;
    ensure!(
        first
            .db
            .prepare("SELECT 1 FROM team_wait WHERE json_extract(notice,'$.reason')='Deadline'")?
            .exists([])?,
        "timer did not fire"
    );
    before.extend_from_slice(&steps[7..]);
    let l = run(&steps)?;
    ensure!(run(&before)?.sent == l.sent, "timer-first batch differs");
    ensure!(
        l.sent.len() == 3 && l.sent.contains(&(1, uuid(START + 4).to_string())),
        "wrong batch {:?}",
        l.sent
    );
    ensure!(
        l.db.prepare("SELECT 1 FROM attempt WHERE instr(request,'Deadline')>0")?
            .exists([])?,
        "deadline lost"
    );
    Ok(())
}

#[test]
fn two_watchers_can_each_receive_the_same_stop_once() -> Result<()> {
    let mut l = run(&sequence(&[
        Wait(1, 3),
        Wait(2, 3),
        Finish(1),
        Finish(2),
        Finish(3),
        Deliver(1, Reply::Lost),
        Deliver(2, Reply::Read),
    ]))?;
    for i in [1, 2] {
        ensure!(
            l.sent.contains(&(i, uuid(3).to_string())),
            "missing watched result"
        );
    }
    // Isolate the result from the wait token and check the oracle itself.
    let client = uuid(START + 6).to_string();
    l.sent.remove(&(1, uuid(START + 1).to_string()));
    let text: String = l.db.query_one(
        "SELECT json_extract(request,'$.text') FROM attempt WHERE client=?",
        [&client],
        |r| r.get(0),
    )?;
    let err = l.audit_send(1, &client, &text).unwrap_err();
    ensure!(
        err.to_string() == format!("second send {}", uuid(3)),
        "{err}"
    );
    Ok(())
}

#[test]
fn resume_and_late_proof_do_not_repeat_pending_words() -> Result<()> {
    let l = run(&sequence(&[
        Send(1, 2),
        Stop(2),
        Deliver(2, Reply::Read),
        Pause(true),
        Resume(2),
        Finish(2),
        Deliver(2, Reply::Read),
        Pause(false),
        Deliver(2, Reply::Lost),
        Reopen,
        Deliver(2, Reply::Read),
        Late(2),
        Finish(2),
        Deliver(2, Reply::Read),
    ]))?;
    ensure!(
        l.sent.len() == 1
            && l.db
                .prepare("SELECT 1 FROM attempt WHERE evidence='read' AND created=?")?
                .exists([START + 9])?,
        "wrong message delivery"
    );
    Ok(())
}

#[test]
fn old_claim_keeps_its_recipient_after_consent_and_late_proof() -> Result<()> {
    let l = run(&sequence(&[
        Add(1, 3),
        Finish(1),
        Finish(3),
        Deliver(1, Reply::Crash),
        Add(2, 3),
        Reopen,
        Late(1),
        Finish(1),
        Revert(1),
        Resume(1),
        Finish(1),
        Click(1),
        Click(1),
        Resume(3),
        Finish(3),
        Finish(2),
        Deliver(2, Reply::Read),
    ]))?;
    ensure!(
        l.sent.len() == 2 && l.owners[&3] == 2,
        "reports did not reach both pilots"
    );
    let pilots: Vec<Id> =
        l.db.prepare("SELECT pilot FROM team_stop WHERE subject=3 AND seen ORDER BY id")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
    ensure!(pilots == [1, 2], "wrong recipients");
    ensure!(
        l.board["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["id"] == "1" && r["action"] == "Done"),
        "Undo did not return result"
    );
    Ok(())
}

#[test]
fn failed_middle_delivery_can_be_read_while_root_sleeps() -> Result<()> {
    let mut ops = vec![
        Add(1, 2),
        Add(2, 3),
        Wait(1, 2),
        Wait(2, 3),
        Finish(1),
        Finish(2),
        Finish(3),
        Deliver(2, Reply::Lost),
        Reopen,
    ];
    let l = run(&sequence(&ops))?;
    ensure!(
        l.board["issues"][0]["id"] == "2" && sleeping(&l.db, 1, &subject(&l.db, 1)?.1)?,
        "missing failed delivery or root woke"
    );
    ops.extend([Resume(2), Read(2), Finish(2), Deliver(1, Reply::Read)]);
    let l = run(&sequence(&ops))?;
    ensure!(
        l.db.prepare("SELECT 1 FROM team_stop WHERE subject=3 AND seen")?
            .exists([])?
            && matches!(l.turn(1).phase, Phase::Running(_)),
        "chain did not resume"
    );
    Ok(())
}

// Replay deletes chunks, then individual actions until none can be removed.
// Preserve timestamps (and therefore request, turn and client IDs) across replays.
fn shrink(mut trace: Vec<(Time, Op)>, fails: impl Fn(&[(Time, Op)]) -> bool) -> Vec<(Time, Op)> {
    // Try removing suffixes first. Any earlier failure can stand alone.
    let mut size = trace.len().div_ceil(2);
    while size > 0 {
        let mut end = trace.len();
        while end >= size {
            let mut shorter = trace.clone();
            shorter.drain(end - size..end);
            if fails(&shorter) {
                trace = shorter;
                end = trace.len();
            } else {
                end -= size;
            }
        }
        size /= 2;
    }
    trace
}

#[test]
fn minimize_keeps_the_trigger_and_its_original_identity() {
    let trace = sequence(&[Add(1, 2), Read(2), Read(3), Reopen, Finish(2)]);
    let competing = shrink(
        sequence(&[Read(1), Read(2), Read(3), Read(4), Read(5), Read(6)]),
        |s| {
            let has = |n| s.iter().any(|(t, _)| *t == START + n);
            (has(1) && has(2)) || (has(4) && has(5) && has(6))
        },
    );
    assert_eq!(competing.len(), 2);
    let result = shrink(trace, |s| {
        s.iter().any(|(_, op)| matches!(op, Add(1, 2)))
            && s.iter().any(|(_, op)| matches!(op, Finish(2)))
    });
    assert_eq!(
        result.iter().map(|x| x.0 - START).collect::<Vec<_>>(),
        [1, 5]
    );
}

// Generate short bursts on a random team as well as unrelated single
// operations. Uniform independent draws almost never reach late proof or Undo.
fn random(seed: u64, steps: usize) -> Result<BTreeMap<&'static str, usize>> {
    let mut rng = fastrand::Rng::with_seed(seed);
    let mut ids: Vec<_> = (1..=COUNT).collect();
    rng.shuffle(&mut ids);
    let mut ops: Vec<_> = (1..ids.len())
        .map(|i| Add(ids[(i - 1) / 4], ids[i]))
        .collect();
    ops.push(Add(ids[19], ids[0]));
    while ops.len() < steps {
        let i = rng.u64(1..=COUNT);
        let j = rng.u64(1..=COUNT);
        let k = rng.u64(1..=COUNT);
        let reply = *rng
            .choice(&[
                Reply::Read,
                Reply::Refused,
                Reply::Lost,
                Reply::Crash,
                Reply::Queued,
            ])
            .unwrap();
        match rng.u8(0..16) {
            0 => ops.extend([Add(i, j), Finish(j), Add(k, j)]),
            1 => ops.extend([Send(i, j), Read(j), Read(j)]),
            2 => ops.extend([
                Wait(i, j),
                Wait(i, k),
                Finish(i),
                Finish(k),
                Deliver(i, reply),
                Deliver(i, reply),
            ]),
            3 => ops.extend([Stop(i), Click(i), ExpiredUndo(i), Resume(i)]),
            4 => ops.extend([Stop(i), Click(i), Send(j, i)]),
            5 => ops.extend([Finish(i), Send(j, i), Deliver(i, reply), Late(i)]),
            6 => ops.extend([Resume(i), Finish(i), Revert(i), Resume(i)]),
            7 => ops.extend([Stop(i), Click(i), Click(i), Resume(i)]),
            8 => ops.push(Pause(rng.bool())),
            9 => ops.extend([Reopen, Resume(i), Resume(j)]),
            10 => ops.push(Wait(i, j)),
            11 => ops.push(Send(i, j)),
            12 => ops.push(Read(i)),
            13 => ops.push(Add(i, j)),
            14 => ops.push(Deliver(i, reply)),
            _ => ops.push(Resume(i)),
        }
    }
    let trace = sequence(&ops);
    match replay(&trace) {
        Ok(mut life) => {
            life.counts.insert("generated", ops.len());
            Ok(life.counts)
        }
        Err(error) => {
            eprintln!("seed {seed} failed: {error:#}");
            let minimal = shrink(trace, |s| {
                replay(s).is_err_and(|e| e.to_string() == error.to_string())
            });
            anyhow::bail!("seed {seed}, {error:#}, reduced trace {minimal:?}");
        }
    }
}

fn replay(trace: &[(Time, Op)]) -> Result<Life> {
    std::panic::catch_unwind(|| run(trace)).unwrap_or_else(|panic| {
        let message = panic
            .downcast_ref::<String>()
            .map(String::as_str)
            .or_else(|| panic.downcast_ref::<&str>().copied())
            .unwrap_or("panic");
        Err(anyhow::anyhow!("panic: {message}"))
    })
}

#[test]
fn short_lives() -> Result<()> {
    eprintln!("{:?}", random(37, 95)?);
    Ok(())
}

#[test]
#[ignore = "long seeded SQLite run"]
fn long_lives() -> Result<()> {
    let mut totals = BTreeMap::new();
    for seed in 0..12 {
        for (key, n) in random(seed, 320)? {
            *totals.entry(key).or_insert(0) += n;
        }
    }
    for key in [
        "add",
        "changed pilot",
        "command refused",
        "send",
        "read",
        "sleep",
        "replace",
        "immediate",
        "stop",
        "finish",
        "resume",
        "report",
        "pause",
        "unpause",
        "revert",
        "done",
        "undo",
        "expired undo rejected",
        "mail held by pause",
        "pending at crash",
        "late proof",
        "stored refusal",
        "queue error",
        "wake entered",
        "reopen",
    ] {
        ensure!(
            totals.get(key).copied().unwrap_or(0) > 0,
            "unexercised action {key}"
        );
    }
    eprintln!("{totals:?}");
    Ok(())
}
