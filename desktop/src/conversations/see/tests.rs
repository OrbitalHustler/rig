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
    }
}
fn bind(key: &str) -> Request {
    Request::Bind {
        provider: Provider::Codex,
        key: key.into(),
        session: format!("thread-{key}"),
    }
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
        started: Some(1),
    }
}

fn selection(row: &Value) -> Selection {
    serde_json::from_value(row.clone()).unwrap()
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
    let snapshot = |db: &mut Connection| -> Result<Value> {
        Ok(view::dashboard(&db.transaction()?, &live, 42)?.0["rows"][0].clone())
    };
    record::observe(&mut db, &t, reading(FIRST, Phase::Abandoned), 42)?;
    let cut = snapshot(&mut db)?;
    assert_eq!(cut["reason"], "Cut off");
    record::observe(&mut db, &t, reading(FIRST, Phase::Running(None)), 42)?;
    record::observe(&mut db, &t, reading(FIRST, Phase::Completed(42)), 42)?;
    assert!(!record::act(&mut db, &live, selection(&cut), 42)?);
    let finished = snapshot(&mut db)?;
    assert!(record::act(&mut db, &live, selection(&finished), 42)?);
    assert!(!record::act(&mut db, &live, selection(&finished), 42)?);
    let undo = snapshot(&mut db)?;
    assert!(record::act(&mut db, &live, selection(&undo), 42)?);
    let next = snapshot(&mut db)?;
    assert!(record::act(&mut db, &live, selection(&next), 42)?);
    assert!(!record::act(&mut db, &live, selection(&undo), 42)?);
    let latest = snapshot(&mut db)?;
    assert!(!record::act(
        &mut db,
        &live,
        selection(&latest),
        42 + RECENT
    )?);
    let events = record::history(&db, 2)?;
    assert_eq!(events[0]["actor"], "You");
    assert_eq!(events[1]["event"], "Undone");
    assert_eq!(events[3]["event"], "Cut");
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
    record::observe(&mut db, &t, reading(FIRST, Phase::Completed(1)), 1)?;
    let mut r = reading(SECOND, Phase::Completed(8));
    r.line = Some(TurnLine::Reply("Last reply".into()));
    r.snapshot.goal = Some(GoalSnapshot {
        status: Goal::Active,
        updated: 10,
    });
    record::observe(&mut db, &t, r, 11)?;
    let (d, due) = view::dashboard(&db.transaction()?, &live, 11)?;
    assert_eq!(d["rows"][0]["reason"], "Waiting for next goal turn");
    assert_eq!(d["rows"][0]["line"]["text"], "Last reply");
    assert_eq!(due, Some(10 + GOAL_GAP));
    let at = due.unwrap();
    let (d, _) = view::dashboard(&db.transaction()?, &live, at)?;
    assert_eq!(d["rows"][0]["reason"], "Goal stalled");
    assert!(record::act(&mut db, &live, selection(&d["rows"][0]), at)?);
    let (d, next) = view::dashboard(&db.transaction()?, &live, at)?;
    assert_eq!(d["rows"], json!([]));
    assert_eq!(d["putAwayUndo"][0]["id"], "4");
    assert_eq!(next, Some(at + RECENT));
    let (expired, _) = view::dashboard(&db.transaction()?, &live, at + RECENT)?;
    assert_eq!(expired["putAwayUndo"], json!([]));
    Ok(())
}
