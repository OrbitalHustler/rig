use super::super::{Provider, state::Request};
use super::*;
use crate::conversations::codex::listener::{Reading, TurnLine};
use rig_rules::{GOAL_GAP, Goal, GoalSnapshot, Phase, RECENT, Snapshot, Turn, TurnId};
use serde_json::{Value, json};

const FIRST: &str = "019abc00-0000-7000-8000-000000000001";
const SECOND: &str = "019abc00-0000-7000-8000-000000000002";
fn fixture() -> Result<Connection> {
    let mut db = Connection::open_in_memory()?;
    crate::versions::startup(&mut db)?;
    db.execute_batch(
        "
      INSERT INTO pages(id,token,title,parent_id,position,deleted) VALUES
        (1,'a','Root',NULL,1,NULL),(2,'b','Hidden',NULL,0,1),
        (3,'c','Sub',1,0,NULL),(4,'d','First',NULL,0,NULL);
      INSERT INTO conversations(number,rig,cwd,account,root,session,provider) VALUES
        (1,'old','','','','thread-old','codex'),(2,'new','','','',NULL,'codex'),
        (3,'terminal','','','','native','claude'),(4,'hidden','','','','thread-hidden','codex');
      INSERT INTO links(rig,node) VALUES('old',2),('new',3),('new',4),('hidden',2);
      INSERT INTO conversation_names(rig,name) VALUES('new','Worker');
    ",
    )?;
    Ok(db)
}

fn target(key: &str) -> Target {
    Target {
        key: key.into(),
        thread: format!("thread-{key}"),
        cwd: String::new(),
        imported: false,
        previous: Default::default(),
    }
}
fn bind(key: &str) -> Request {
    Request::Bind {
        provider: Provider::Codex,
        key: key.into(),
        session: format!("thread-{key}"),
    }
}
fn observe(db: &mut Connection, target: &Target, reading: Reading, at: Time) -> Result<bool> {
    record::observe(db, target, reading, at, &mut Live::default()).map(|change| change.state)
}
fn reading(id: &str, phase: Phase) -> Reading {
    Reading {
        snapshot: Snapshot {
            turn: Some(Turn {
                id: TurnId::parse_str(id).unwrap(),
                phase,
            }),
            goal: None,
        },
        line: None,
        input: None,
        started: Some(1),
        activity: None,
        earlier: vec![],
        requests: Default::default(),
        goal_started: None,
        gap: false,
    }
}

fn selection(row: &Value) -> Selection {
    serde_json::from_value(row.clone()).unwrap()
}

#[test]
fn replay_does_not_backdate_an_offline_link() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    super::super::work::start(&db, "new", 1, None)?;
    observe(&mut db, &target("new"), next_goal(3)?, 4)?;
    let links = super::super::work::stretches(&db, "new")?;
    assert!(links[0]["first"].is_null());
    assert_eq!(links[1]["first"], FIRST);
    db.execute(
        "INSERT INTO journal VALUES('new','thread-new',0,2,?,?,'fixture',42,'Old work')",
        [FIRST, SECOND],
    )?;
    assert!(super::super::work::notes(&db, 1)?.is_empty());
    assert_eq!(super::super::work::notes(&db, 3)?.len(), 1);
    Ok(())
}

#[test]
fn enrollment_and_first_read_are_distinct_even_after_replay() -> Result<()> {
    let mut db = fixture()?;
    let see = See::default();
    assert_eq!(see.dashboard(&mut db)?["total"], 2);
    bind("new").apply(&mut db)?;
    bind("old").apply(&mut db)?;
    for key in ["old", "new", "hidden"] {
        see.receive(
            &mut db,
            &target(key),
            Update::Read(reading(FIRST, Phase::Completed(2))),
        );
    }
    let d = see.dashboard(&mut db)?;
    assert_eq!(d["checked"], 3);
    assert_eq!(d["terminal"], json!([{"id":"3","name":"Claude #3"}]));
    assert_eq!(d["rows"].as_array().unwrap().len(), 1);
    let worker = &d["rows"][0];
    assert_eq!(worker["name"], "Worker");
    assert_eq!(
        worker["nodes"],
        json!([[{"id":"4","name":"First"}],[{"id":"1","name":"Root"},{"id":"3","name":"Sub"}]])
    );
    assert_eq!(worker["action"], "Done");
    assert_eq!(see.act(&mut db, selection(worker))?, "applied");
    bind("new").apply(&mut db)?;
    let reopened = See::default();
    assert_eq!(reopened.dashboard(&mut db)?["checked"], 0);
    assert_eq!(reopened.act(&mut db, selection(worker))?, "stale");
    reopened.receive(
        &mut db,
        &target("new"),
        Update::Read(reading(FIRST, Phase::Completed(2))),
    );
    let after = reopened.dashboard(&mut db)?;
    assert_eq!(after["rows"][0]["action"], "Undo");
    assert_eq!(reopened.history(&db, 2)?[0]["event"], "Done");
    Ok(())
}

#[test]
fn the_team_keeps_a_busy_pilot_visible_with_its_pending_report() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    db.execute_batch(
        "UPDATE links SET node=1 WHERE node=2;
         UPDATE conversations SET pilot=1 WHERE number=2;
         UPDATE conversations SET pilot=2 WHERE number=4;",
    )?;
    let see = See::default();
    for key in ["old", "new", "hidden"] {
        see.receive(
            &mut db,
            &target(key),
            Update::Read(reading(FIRST, Phase::Running(None))),
        );
    }
    see.receive(
        &mut db,
        &target("hidden"),
        Update::Read(reading(FIRST, Phase::Completed(2))),
    );
    let snapshot = see.dashboard(&mut db)?;
    let row = |id: &str| {
        snapshot["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == id)
            .unwrap()
    };
    assert!(row("1")["pilot"].is_null());
    assert_eq!(row("2")["pilot"], "1");
    assert_eq!(row("2")["reason"], "Working");
    assert_eq!(row("2")["mail"], json!(["Messages waiting"]));
    assert_eq!(row("2")["waiting"], 1);
    assert_eq!(row("4")["pilot"], "2");
    assert_eq!(row("4")["section"], "Member");
    assert!(row("4")["action"].is_null());
    Ok(())
}

#[test]
fn an_enrolled_interruption_corrected_while_core_was_offline_is_news() -> Result<()> {
    let mut db = fixture()?;
    let t = target("old");
    let before = See::default();
    before.receive(&mut db, &t, Update::Read(reading(FIRST, Phase::Abandoned)));
    assert_eq!(before.dashboard(&mut db)?["rows"], json!([]));

    let reopened = See::default();
    let completed = || Update::Read(reading(FIRST, Phase::Completed(3)));
    reopened.receive(&mut db, &t, completed());
    let d = reopened.dashboard(&mut db)?;
    assert_eq!(d["rows"][0]["action"], "Done");
    reopened.receive(&mut db, &t, completed());
    assert_eq!(reopened.dashboard(&mut db)?, d);
    assert_eq!(reopened.act(&mut db, selection(&d["rows"][0]))?, "applied");
    Ok(())
}

#[test]
fn same_turn_resumes_and_same_second_receipts_require_new_clicks() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    let t = target("new");
    let mut live = Live::default();
    live.watches.insert(t.key.clone(), Watch::Current);
    let snapshot = |db: &mut Connection, live: &Live| -> Result<Value> {
        Ok(view::dashboard(&db.transaction()?, live, 42)?.0["rows"][0].clone())
    };
    observe(&mut db, &t, reading(FIRST, Phase::Abandoned), 42)?;
    let cut = snapshot(&mut db, &live)?;
    assert_eq!(cut["reason"], "Cut off");
    observe(&mut db, &t, reading(FIRST, Phase::Running(None)), 42)?;
    observe(&mut db, &t, reading(FIRST, Phase::Completed(42)), 42)?;
    assert!(!record::act(&mut db, &mut live, selection(&cut), 42)?);
    let finished = snapshot(&mut db, &live)?;
    assert!(record::act(&mut db, &mut live, selection(&finished), 42)?);
    assert!(!record::act(&mut db, &mut live, selection(&finished), 42)?);
    let undo = snapshot(&mut db, &live)?;
    assert!(record::act(&mut db, &mut live, selection(&undo), 42)?);
    let next = snapshot(&mut db, &live)?;
    assert!(record::act(&mut db, &mut live, selection(&next), 42)?);
    assert!(!record::act(&mut db, &mut live, selection(&undo), 42)?);
    let latest = snapshot(&mut db, &live)?;
    assert!(!record::act(
        &mut db,
        &mut live,
        selection(&latest),
        42 + RECENT
    )?);
    let events = record::history(&db, 2)?;
    assert_eq!(events[0]["actor"], "You");
    assert_eq!(events[1]["event"], "Undone");
    assert_eq!(events[2]["event"], "Done");
    assert_eq!(events[3]["event"], "Finished");
    assert_eq!(events[4]["event"], "Cut");
    Ok(())
}

#[test]
fn one_commit_includes_facts_and_receipt_and_watch_can_never_reauthorize_a_lost_write() -> Result<()>
{
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    let see = See::default();
    let t = target("new");
    let mut changes = see.changed.subscribe();
    let read = || Update::Read(reading(FIRST, Phase::Completed(2)));
    let start = crate::versions::sequence(&db)?;
    see.receive(&mut db, &t, read());
    changes.borrow_and_update();
    let old = see.dashboard(&mut db)?;
    see.receive(&mut db, &t, read());
    assert!(!changes.has_changed()?);
    assert_eq!(see.dashboard(&mut db)?, old);
    assert_eq!(crate::versions::sequence(&db)?, start);
    db.execute_batch(
        "CREATE TEMP TRIGGER disk_full BEFORE UPDATE ON see BEGIN SELECT RAISE(ABORT,'full'); END",
    )?;
    see.receive(
        &mut db,
        &t,
        Update::Read(reading(SECOND, Phase::Completed(3))),
    );
    let d = see.dashboard(&mut db)?;
    assert_eq!(d["checked"], 0);
    assert_eq!(d["failed"][0]["name"], "Worker");
    assert_eq!(d["rows"][0]["turn"], FIRST);
    assert!(d["rows"][0]["action"].is_null());
    assert_eq!(see.act(&mut db, selection(&old["rows"][0]))?, "stale");
    assert_eq!(
        db.query_one("SELECT count(*) FROM see_history", [], |r| r
            .get::<_, i64>(0))?,
        1
    );
    db.execute_batch("DROP TRIGGER disk_full")?;
    see.receive(
        &mut db,
        &t,
        Update::Read(reading(SECOND, Phase::Completed(3))),
    );
    assert_eq!(see.dashboard(&mut db)?["rows"][0]["turn"], SECOND);
    Ok(())
}

#[test]
fn put_away_undo_and_goal_deadlines_need_no_provider_event() -> Result<()> {
    let mut db = fixture()?;
    let t = target("hidden");
    let mut live = Live::default();
    live.watches.insert(t.key.clone(), Watch::Current);
    observe(&mut db, &t, reading(FIRST, Phase::Completed(1)), 1)?;
    let mut r = reading(SECOND, Phase::Completed(8));
    r.line = Some(TurnLine::Reply("Last reply".into()));
    r.snapshot.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 10,
    });
    observe(&mut db, &t, r, 11)?;
    let (d, due) = view::dashboard(&db.transaction()?, &live, 11)?;
    assert_eq!(d["rows"][0]["reason"], "Waiting for next goal turn");
    assert_eq!(d["rows"][0]["line"]["text"], "Last reply");
    assert_eq!(due, Some(10 + GOAL_GAP));
    let at = due.unwrap();
    let (d, _) = view::dashboard(&db.transaction()?, &live, at)?;
    assert_eq!(d["rows"][0]["reason"], "Goal stalled");
    assert!(record::act(
        &mut db,
        &mut live,
        selection(&d["rows"][0]),
        at
    )?);
    let (d, next) = view::dashboard(&db.transaction()?, &live, at)?;
    assert_eq!(d["rows"], json!([]));
    assert_eq!(d["putAwayUndo"][0]["id"], "4");
    assert_eq!(next, Some(at + RECENT));
    let (expired, _) = view::dashboard(&db.transaction()?, &live, at + RECENT)?;
    assert_eq!(expired["putAwayUndo"], json!([]));
    Ok(())
}

fn watched_worker() -> Result<Connection> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    db.execute_batch(
        "
       INSERT INTO team_request VALUES('wait',1,'caller-turn',1,'{}','{}');
       INSERT INTO team_wait(caller,request) VALUES(1,'wait');
       INSERT INTO team_target VALUES(1,2);
       INSERT INTO team_look VALUES(1,2,0);",
    )?;
    Ok(db)
}

fn parent_notice(db: &Connection) -> Result<Option<String>> {
    Ok(db.query_one(
        "SELECT json_extract(notice,'$.results[0].turn') FROM team_wait WHERE caller=1",
        [],
        |r| r.get(0),
    )?)
}

#[test]
fn native_revert_reenrolls_old_work_without_reporting_it_to_a_new_pilot() -> Result<()> {
    let mut db = fixture()?;
    let t = target("old");
    observe(&mut db, &t, reading(SECOND, Phase::Completed(2)), 3)?;
    db.execute("UPDATE conversations SET pilot=4 WHERE number=1", [])?;
    let earlier = reading(FIRST, Phase::Completed(1));
    observe(
        &mut db,
        &t,
        Reading {
            gap: true,
            ..earlier
        },
        4,
    )?;
    crate::versions::startup(&mut db)?;
    observe(&mut db, &t, reading(FIRST, Phase::Completed(1)), 5)?;
    db.query_one(
        "SELECT 1 FROM team_stop WHERE turn=? AND pilot IS NULL",
        [FIRST],
        |_| Ok(()),
    )?;
    let next = "019abc00-0000-7000-8000-000000000003";
    observe(&mut db, &t, reading(next, Phase::Completed(6)), 7)?;
    assert_eq!(
        db.query_one(
            "SELECT group_concat(turn) FROM team_stop WHERE pilot=4",
            [],
            |r| r.get::<_, String>(0)
        )?,
        next
    );
    Ok(())
}

#[test]
fn a_finish_after_an_offline_revert_still_reports_once() -> Result<()> {
    let mut db = fixture()?;
    let t = target("old");
    observe(&mut db, &t, reading(SECOND, Phase::Completed(2)), 3)?;
    db.execute("UPDATE conversations SET pilot=4 WHERE number=1", [])?;
    // Both turns completed in the same second, in different milliseconds.
    let new = "019abc00-0001-7000-8000-000000000003";
    for gap in [true, false] {
        crate::versions::startup(&mut db)?;
        observe(
            &mut db,
            &t,
            Reading {
                gap,
                ..reading(new, Phase::Completed(2))
            },
            4,
        )?;
        assert_eq!(
            db.query_one(
                "SELECT group_concat(turn) FROM team_stop WHERE pilot=4",
                [],
                |r| r.get::<_, String>(0)
            )?,
            new
        );
    }
    Ok(())
}

#[test]
fn catch_up_retains_the_first_result_through_new_work_and_restart() -> Result<()> {
    let mut db = watched_worker()?;
    let t = target("new");
    observe(&mut db, &t, reading(FIRST, Phase::Running(None)), 1)?;
    let next = "019abc00-0000-7000-8000-000000000003";
    let caught = || Reading {
        earlier: vec![
            (
                Turn {
                    id: TurnId::parse_str(FIRST).unwrap(),
                    phase: Phase::Completed(2),
                },
                Some(super::super::codex::listener::TurnLine::Reply(
                    "Built it".into(),
                )),
            ),
            (
                Turn {
                    id: TurnId::parse_str(SECOND).unwrap(),
                    phase: Phase::Failed(3),
                },
                None,
            ),
        ],
        ..reading(next, Phase::Running(None))
    };
    observe(&mut db, &t, caught(), 4)?;
    assert_eq!(parent_notice(&db)?.as_deref(), Some(FIRST));
    assert_eq!(
        db.query_one("SELECT words FROM team_stop WHERE turn=?", [FIRST], |r| {
            r.get::<_, String>(0)
        })?,
        "Built it"
    );
    assert_eq!(
        db.query_one("SELECT through FROM team_look", [], |r| r.get::<_, u64>(0))?,
        0
    );
    observe(&mut db, &target("new"), caught(), 5)?;
    assert_eq!(
        db.query_one(
            "SELECT group_concat(reason,',') FROM (SELECT reason FROM team_stop ORDER BY id)",
            [],
            |r| r.get::<_, String>(0)
        )?,
        "Finished,Failed"
    );
    assert_eq!(
        db.query_one("SELECT turn FROM see WHERE rig='new'", [], |r| r
            .get::<_, String>(0))?,
        next
    );
    Ok(())
}

#[test]
fn no_stop_is_inferred_from_goal_continuation_or_from_a_pilot_going_to_sleep() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    db.execute_batch("UPDATE reader SET enabled=1; INSERT INTO see(rig) VALUES('old');")?;
    let t = target("new");
    let mut r = reading(SECOND, Phase::Completed(10));
    r.earlier.push((
        Turn {
            id: TurnId::parse_str(FIRST)?,
            phase: Phase::Completed(3),
        },
        None,
    ));
    r.snapshot.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 10,
    });
    observe(&mut db, &t, r, 11)?;
    let count = |db: &Connection| {
        db.query_one("SELECT COUNT(*) FROM team_stop", [], |r| r.get::<_, u64>(0))
    };
    assert_eq!(count(&db)?, 0);
    let mut r = reading(SECOND, Phase::Completed(10));
    r.snapshot.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 10,
    });
    observe(&mut db, &t, r, 10 + GOAL_GAP)?;
    assert_eq!(count(&db)?, 1);
    assert_eq!(due(&db, "new")?, 10 + GOAL_GAP);
    db.execute(
        "INSERT INTO team_request VALUES('wait',1,?,1,'{}',json_object('waiting',json('true')))",
        [FIRST],
    )?;
    db.execute("INSERT INTO team_wait(caller,request) VALUES(1,'wait')", [])?;
    observe(
        &mut db,
        &target("old"),
        reading(FIRST, Phase::Completed(10)),
        12,
    )?;
    assert_eq!(count(&db)?, 1);
    assert_eq!(due(&db, "old")?, 312);
    Ok(())
}

#[test]
fn a_goal_cannot_hide_an_earlier_result_across_a_gap() -> Result<()> {
    for finished_goal in [false, true] {
        let mut db = fixture()?;
        bind("new").apply(&mut db)?;
        let t = target("new");
        let mut start = reading(FIRST, Phase::Running(None));
        let active = GoalSnapshot {
            status: Goal::Active,
            updated: 2,
        };
        if finished_goal {
            start.snapshot.goal = Some(active);
        }
        observe(&mut db, &t, start, 1)?;
        let mut now = reading(SECOND, Phase::Running(None));
        let first = TurnId::parse_str(FIRST)?;
        now.earlier.push((
            Turn {
                id: first,
                phase: Phase::Completed(2),
            },
            Some(TurnLine::Reply("Result".into())),
        ));
        if finished_goal {
            now.requests.insert(TurnId::parse_str(SECOND)?);
            now.snapshot.goal = Some(GoalSnapshot {
                status: Goal::Complete,
                updated: 2,
            });
        } else {
            now.requests.insert(first);
            now.snapshot.goal = Some(active);
            now.goal_started = Some(2);
        }
        observe(&mut db, &t, now, 2)?;
        assert_eq!(
            db.query_one("SELECT words FROM team_stop WHERE turn=?", [FIRST], |r| {
                r.get::<_, String>(0)
            })?,
            "Result"
        );
    }
    Ok(())
}

fn next_goal(start: Time) -> Result<Reading> {
    let mut next = reading(SECOND, Phase::Running(None));
    next.snapshot.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 3,
    });
    next.goal_started = Some(start);
    next.earlier.push((
        Turn {
            id: TurnId::parse_str(FIRST)?,
            phase: Phase::Completed(2),
        },
        Some(TurnLine::Reply("Earlier words".into())),
    ));
    Ok(next)
}

#[test]
fn catch_up_separates_a_new_goal_from_a_continuation_of_the_paused_goal() -> Result<()> {
    for (previous, current, start) in [
        (Goal::Paused, Goal::Active, 1),
        (Goal::Paused, Goal::Complete, 1),
        (Goal::Active, Goal::Active, 3),
    ] {
        let mut db = watched_worker()?;
        let t = target("new");
        let mut wake = reading(FIRST, Phase::Running(None));
        wake.snapshot.goal = Some(GoalSnapshot {
            status: previous,
            updated: 1,
        });
        observe(&mut db, &t, wake, 1)?;
        let mut next = next_goal(start)?;
        next.snapshot.goal.as_mut().unwrap().status = current;
        observe(&mut db, &t, next, 3)?;
        if start == 3 {
            assert_eq!(parent_notice(&db)?.as_deref(), Some(FIRST));
        } else {
            assert_eq!(parent_notice(&db)?, None);
            let mut end = reading(SECOND, Phase::Completed(4));
            end.snapshot.goal = Some(GoalSnapshot {
                status: Goal::Complete,
                updated: 4,
            });
            observe(&mut db, &t, end, 4)?;
            assert_eq!(parent_notice(&db)?.as_deref(), Some(SECOND));
        }
        assert_eq!(
            db.query_one("SELECT count(*) FROM team_stop", [], |r| r.get::<_, u64>(0))?,
            1
        );
    }
    Ok(())
}

#[test]
fn catch_up_distinguishes_a_consumed_wait_from_a_deferred_wake_finish() -> Result<()> {
    for slept in [false, true] {
        let mut db = watched_worker()?;
        // Identical persisted completion. Only the sleeper asked to wait.
        db.execute(
            "UPDATE see SET turn=?,phase=?,goal=? WHERE rig='new'",
            rusqlite::params![
                FIRST,
                serde_json::to_string(&Phase::Completed(2))?,
                serde_json::to_string(&GoalSnapshot {
                    status: Goal::Paused,
                    updated: 1
                })?
            ],
        )?;
        if slept {
            db.execute(
                "INSERT INTO team_request VALUES('sleep',2,?,1,'{}',json_object('waiting',json('true')))",
                [FIRST],
            )?;
        }
        let mut next = next_goal(1)?;
        next.snapshot.goal.as_mut().unwrap().status = Goal::Paused;
        next.requests.insert(TurnId::parse_str(SECOND)?);
        observe(&mut db, &target("new"), next, 3)?;
        assert_eq!(parent_notice(&db)?.as_deref(), (!slept).then_some(FIRST));
    }
    Ok(())
}

#[test]
fn all_finds_put_away_closings_offline_without_turning_prompts_into_replies() -> Result<()> {
    let mut db = fixture()?;
    let t = target("hidden");
    let mut ended = reading(FIRST, Phase::Completed(20));
    ended.line = Some(TurnLine::Reply("A red roof".into()));
    observe(&mut db, &t, ended, 900)?;
    let see = See::default();
    let d = see.dashboard(&mut db)?;
    assert_eq!(d["rows"], json!([]));
    assert_eq!(d["formerNodes"][0]["title"], "Hidden");
    assert_eq!(d["lastTurns"]["4"], json!({"at":20,"reply":"A red roof"}));
    let mut active = reading(SECOND, Phase::Running(None));
    active.started = Some(35);
    active.line = Some(TurnLine::Task("Change that".into()));
    observe(&mut db, &t, active, 905)?;
    assert_eq!(
        see.dashboard(&mut db)?["lastTurns"]["4"],
        json!({"at":35,"reply":null})
    );
    Ok(())
}

#[test]
fn journal_shows_each_observed_stop_once_with_its_own_words() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    let t = target("new");
    let mut r = reading(FIRST, Phase::Completed(1));
    r.line = Some(TurnLine::Reply("Kept in the first turn".into()));
    observe(&mut db, &t, r, 2)?;
    observe(&mut db, &t, reading(SECOND, Phase::Interrupted(3)), 4)?;
    observe(&mut db, &t, reading(SECOND, Phase::Interrupted(3)), 5)?;
    let events = record::history(&db, 2)?;
    assert_eq!(events.as_array().unwrap().len(), 2);
    assert_eq!(events[0]["event"], "Interrupted");
    assert_eq!(events[0]["turn"], SECOND);
    assert_eq!(events[1]["event"], "Finished");
    assert_eq!(events[1]["turn"], FIRST);
    assert_eq!(events[1]["message"], "Kept in the first turn");
    assert_eq!(events[1]["at"], 2);
    Ok(())
}

#[test]
fn same_second_catch_up_keeps_the_resume_before_its_result() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    let t = target("new");
    observe(&mut db, &t, reading(FIRST, Phase::Interrupted(12)), 18)?;
    observe(&mut db, &t, reading(SECOND, Phase::Completed(15)), 18)?;
    let history = record::history(&db, 2)?;
    let names = history
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["event"].as_str().unwrap())
        .collect::<Vec<_>>();
    assert_eq!(names, ["Finished", "Resumed", "Interrupted"]);
    Ok(())
}

#[test]
fn pending_mail_brings_a_held_chat_back_after_done_without_resuming_it() -> Result<()> {
    let mut db = fixture()?;
    bind("new").apply(&mut db)?;
    let mut live = Live::checked(&["new"]);
    observe(
        &mut db,
        &target("new"),
        reading(FIRST, Phase::Interrupted(7)),
        7,
    )?;
    let (d, _) = view::dashboard(&db.transaction()?, &live, 8)?;
    assert!(record::act(
        &mut db,
        &mut live,
        selection(&d["rows"][0]),
        8
    )?);
    let at = 9 + RECENT;
    let (d, _) = view::dashboard(&db.transaction()?, &live, at)?;
    assert_eq!(d["rows"], json!([]));
    db.execute("INSERT INTO team_mail(request,sender,recipient,created,words) VALUES('one',1,2,1,'Details')",[])?;
    let (d, _) = view::dashboard(&db.transaction()?, &live, at)?;
    let row = &d["rows"][0];
    assert_eq!(row["section"], "Interrupted");
    assert_eq!(row["reason"], "Messages waiting");
    assert_eq!(row["waiting"], 1);
    assert!(row["action"].is_null());
    assert!(crate::conversations::together::delivery::eligible(&db, &live, "new")?.is_none());
    Ok(())
}

#[test]
fn summaries_wait_for_consent_and_skip_initial_history() -> Result<()> {
    let mut db = fixture()?;
    let old = target("old");
    observe(&mut db, &old, reading(FIRST, Phase::Completed(1)), 2)?;
    db.execute("UPDATE reader SET enabled=1", [])?;
    observe(
        &mut db,
        &target("hidden"),
        reading(FIRST, Phase::Completed(1)),
        2,
    )?;
    assert!(!db.prepare("SELECT 1 FROM summary")?.exists([])?);
    observe(&mut db, &old, reading(SECOND, Phase::Interrupted(4)), 5)?;
    assert_eq!(
        db.query_one("SELECT due FROM summary", [], |r| r.get::<_, u64>(0))?,
        5
    );
    Ok(())
}

fn due(db: &Connection, key: &str) -> Result<Time> {
    Ok(db.query_one(
        "SELECT due FROM summary WHERE rig=? ORDER BY id DESC LIMIT 1",
        [key],
        |r| r.get(0),
    )?)
}
#[test]
fn summary_due_follows_the_stop_recipient_and_fifth_ending() -> Result<()> {
    for delegated in [true, false] {
        let mut db = fixture()?;
        bind("new").apply(&mut db)?;
        db.execute("UPDATE reader SET enabled=1", [])?;
        if delegated {
            db.execute("UPDATE conversations SET pilot=1 WHERE rig='new'", [])?;
        }
        let t = target("new");
        for n in 1..=5 {
            let at = 10 + n;
            observe(
                &mut db,
                &t,
                reading(
                    &format!("019abc00-0000-7000-8000-{n:012}"),
                    Phase::Completed(at - 1),
                ),
                at,
            )?;
            assert_eq!(
                due(&db, "new")?,
                if delegated && n < 5 { at + 300 } else { at }
            );
        }
        db.execute("DELETE FROM summary", [])?;
        observe(
            &mut db,
            &t,
            reading(
                "019abc00-0000-7000-8000-000000000006",
                Phase::Interrupted(16),
            ),
            17,
        )?;
        assert_eq!(due(&db, "new")?, 17);
    }
    Ok(())
}

#[test]
fn progress_repaints_without_decisions_and_survives_a_restart() -> Result<()> {
    let mut db = fixture()?;
    let t = target("old");
    let see = See::default();
    let progress = |at| {
        Update::Read(Reading {
            activity: Some(at),
            ..reading(FIRST, Phase::Running(None))
        })
    };
    see.receive(&mut db, &t, progress(20));
    let mut paints = see.activity.subscribe();
    let delivery = see.changed.subscribe();
    let history = |db: &Connection| {
        db.query_one("SELECT count(*) FROM see_history", [], |r| {
            r.get::<_, u64>(0)
        })
    };
    let count = history(&db)?;
    assert!(!see.receive(&mut db, &t, progress(30)));
    assert!(paints.has_changed()?);
    paints.borrow_and_update();
    assert!(!see.receive(&mut db, &t, progress(30)));
    assert!(!paints.has_changed()?);
    assert!(!delivery.has_changed()?);
    assert_eq!(count, history(&db)?);
    let restarted = See::default();
    let before = restarted.dashboard(&mut db)?;
    assert_ne!(before["rows"][0]["watch"], "current");
    restarted.receive(&mut db, &t, progress(25));
    let d = restarted.dashboard(&mut db)?;
    assert_eq!(d["rows"][0]["since"], 30);
    assert_eq!(d["lastTurns"]["1"]["at"], 30);
    db.execute(
        "INSERT INTO team_mail(request,recipient,created,words) VALUES('first',4,45000,'try')",
        [],
    )?;
    assert_eq!(see.dashboard(&mut db)?["lastTurns"]["4"]["at"], 45);
    Ok(())
}

#[test]
fn the_first_letter_counts_before_binding_and_through_claim() -> Result<()> {
    let mut db = fixture()?;
    db.execute_batch("INSERT INTO team_mail(request,recipient,created,words) VALUES('new',2,1000,'The whole first message')")?;
    let see = See::default();
    let row = |db: &mut Connection| -> Result<Value> { Ok(see.dashboard(db)?["rows"][0].take()) };
    let launch = row(&mut db)?;
    assert_eq!(launch["section"], "Your turn");
    assert_eq!(launch["reason"], "Launch unconfirmed");
    assert_eq!(launch["line"]["text"], "The whole first message");
    bind("new").apply(&mut db)?;
    assert_eq!(row(&mut db)?["reason"], "Starting");
    db.execute_batch(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES('one','new','{}','{}','{}',1,'pending');
        UPDATE team_mail SET client='one' WHERE request='new'",
    )?;
    assert_eq!(row(&mut db)?["reason"], "Starting");
    see.deciding(|live| {
        live.submissions
            .insert("one".into(), Some("Refusal could not be saved"));
        Ok(())
    })?;
    let unsaved = row(&mut db)?;
    assert_eq!(unsaved["section"], "Your turn");
    assert_eq!(unsaved["line"]["text"], "The whole first message");
    db.execute_batch("UPDATE attempt SET evidence='queued',queue='q'")?;
    assert_eq!(row(&mut db)?["reason"], "Starting");
    db.execute_batch("UPDATE attempt SET evidence='refused',queue=NULL")?;
    let problem = row(&mut db)?;
    assert_eq!(problem["section"], "Your turn");
    assert_eq!(problem["reason"], "Check delivery");
    assert_eq!(problem["line"]["text"], "The whole first message");
    Ok(())
}

#[test]
fn losing_codex_before_the_first_read_shows_the_letter_until_recovery() -> Result<()> {
    let mut db = fixture()?;
    db.execute("INSERT INTO team_mail(request,recipient,created,words) VALUES('new',2,1000,'Check the crossing')",[])?;
    bind("new").apply(&mut db)?;
    let see = See::default();
    let t = target("new");
    see.receive(&mut db, &t, Update::Lost);
    let d = see.dashboard(&mut db)?;
    let row = &d["rows"][0];
    assert_eq!(row["section"], "Your turn");
    assert_eq!(row["reason"], "Cannot start delivery. Rig will retry");
    assert_eq!(row["line"]["text"], "Check the crossing");
    let mut empty = reading(FIRST, Phase::Running(None));
    empty.snapshot.turn = None;
    see.receive(&mut db, &t, Update::Read(empty));
    assert_eq!(see.dashboard(&mut db)?["rows"][0]["reason"], "Starting");
    see.receive(
        &mut db,
        &t,
        Update::Read(reading(FIRST, Phase::Running(None))),
    );
    assert_eq!(see.dashboard(&mut db)?["rows"][0]["reason"], "Working");
    Ok(())
}

pub(crate) fn lose_watch(see: &See, db: &mut Connection, key: &str) {
    see.receive(db, &target(key), Update::Lost);
}

pub(crate) fn observe_turn(
    db: &mut Connection,
    live: &mut Live,
    key: &str,
    turn: Turn,
    at: Time,
    gap: bool,
) -> Result<()> {
    let mut update = reading(&turn.id.to_string(), turn.phase);
    update.gap = gap;
    record::observe(db, &target(key), update, at, live)?;
    live.watches.insert(key.into(), Watch::Current);
    Ok(())
}

pub(crate) fn board(db: &mut Connection, live: &Live, at: Time) -> Result<Value> {
    Ok(view::dashboard(&db.transaction()?, live, at)?.0)
}

pub(crate) fn click(db: &mut Connection, live: &mut Live, row: &Value, at: Time) -> Result<bool> {
    record::act(db, live, selection(row), at)
}
