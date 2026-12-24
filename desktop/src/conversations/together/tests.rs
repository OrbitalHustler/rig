use super::*;

const TURN: &str = "019abc00-0000-7000-8000-000000000001";
const NEXT: &str = "019abc00-0000-7000-8000-000000000002";

fn fixture() -> Result<Connection> {
    let mut db = Connection::open_in_memory()?;
    crate::versions::startup(&mut db)?;
    db.execute_batch(
        "
       INSERT INTO conversations(number,rig,cwd,account,root,session,provider) VALUES
       (1,'a','','','','A','codex'),(2,'b','','','','B','codex'),(3,'c','','','','C','codex'),
       (4,'d','','','','D','claude');
       INSERT INTO see(rig,turn,phase,started)
         SELECT rig,'019abc00-0000-7000-8000-000000000001',json_object('Running',null),1
         FROM conversations WHERE provider='codex';",
    )?;
    Ok(db)
}

fn wait(id: &str, who: &str, targets: &[&str]) -> Request {
    Request {
        id: id.into(),
        rig: who.into(),
        root: String::new(),
        thread: String::new(),
        created: 1000,
        command: Command::Wait {
            targets: targets.iter().map(|x| x.to_string()).collect(),
            after: Some(10),
        },
    }
}

fn apply(db: &mut Connection, request: &Request) -> Result<Value> {
    request.decide(
        db,
        &mut Live::checked(&["a", "b", "c"]),
        TurnId::parse_str(TURN)?,
        false,
        json!({}),
        2,
    )
}

#[test]
fn serial_waits_preserve_the_winner_and_the_original_answer() -> Result<()> {
    let mut db = fixture()?;
    let first = wait("one", "a", &["2"]);
    let original = apply(&mut db, &first)?;
    assert_eq!(original["waiting"], true);
    assert!(
        apply(&mut db, &wait("oppose", "b", &["1"]))
            .unwrap_err()
            .to_string()
            .contains("cycle")
    );
    let second = wait("two", "a", &["rig:conversation/3"]);
    apply(&mut db, &second)?;
    for (id, target) in [
        ("one", "3"),
        ("self", "1"),
        ("other", "90"),
        ("claude", "4"),
    ] {
        assert!(apply(&mut db, &wait(id, "a", &[target])).is_err());
    }
    assert_eq!(apply(&mut db, &first)?, original);
    assert_eq!(
        db.query_one("SELECT subject FROM team_target", [], |r| r.get::<_, Id>(0))?,
        3
    );
    let tx = db.transaction()?;
    record(&tx, 3, TurnId::parse_str(TURN)?, "Finished", 3)?;
    tx.commit()?;
    let immediate = apply(&mut db, &wait("three", "a", &["2"]))?;
    assert_eq!(immediate["notice"]["results"][0]["subject"], 3);
    assert_eq!(apply(&mut db, &second)?["waiting"], true);
    assert_eq!(
        db.query_one("SELECT COUNT(*) FROM team_wait", [], |r| r.get::<_, Id>(0))?,
        0
    );
    Ok(())
}

#[test]
fn last_look_is_per_watcher_and_never_moves_on_a_claim_or_an_unseen_result() -> Result<()> {
    let mut db = fixture()?;
    let read = Request {
        command: Command::Read {
            target: Some("2".into()),
        },
        ..wait("r", "a", &[])
    };
    apply(&mut db, &read)?;
    assert_eq!(look(&db, 1, 2)?, Some(0));
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(TURN)?, "Finished", 4)?;
    tx.execute("UPDATE see SET turn=? WHERE rig='b'", [NEXT])?;
    tx.commit()?;
    assert_eq!(apply(&mut db, &read)?.get("result"), None);
    assert_eq!(look(&db, 1, 2)?, Some(0));
    assert_eq!(apply(&mut db, &wait("b", "c", &["2"]))?["waiting"], true);
    assert_eq!(
        apply(&mut db, &wait("a", "a", &["2"]))?["notice"]["results"][0]["turn"],
        TURN
    );
    assert_eq!(
        apply(&mut db, &wait("again", "a", &["2"]))?["waiting"],
        true
    );
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(NEXT)?, "Finished", 12)?;
    tx.commit()?;
    assert_eq!(
        ready(&db.unchecked_transaction()?, 1, 12)?
            .unwrap()
            .reason
            .as_deref(),
        Some("Deadline")
    );
    assert_eq!(look(&db, 1, 2)?, Some(1));
    assert_eq!(look(&db, 3, 2)?, Some(1));
    Ok(())
}

#[test]
fn held_turn_tells_new_watchers_but_only_done_wakes_existing_ones() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("first", "a", &["2"]))?;
    db.execute(
        "UPDATE see SET phase=? WHERE rig='b'",
        [serde_json::to_string(&Phase::Interrupted(4))?],
    )?;
    assert_eq!(apply(&mut db, &wait("held", "c", &["2"]))?["held"], 2);
    let tx = db.transaction()?;
    assert!(ready(&tx, 1, 4)?.is_none());
    assert!(record(&tx, 2, TurnId::parse_str(TURN)?, "Done", 5)?);
    assert!(!record(&tx, 2, TurnId::parse_str(TURN)?, "Done", 6)?);
    assert_eq!(ready(&tx, 1, 6)?.unwrap().results[0].reason, "Done");
    Ok(())
}

#[test]
fn one_claim_collects_both_workers_but_does_not_consume_later_words() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("pilot", "a", &["2", "3"]))?;
    let tx = db.transaction()?;
    tx.execute(
        "UPDATE see SET line=json_object('kind','reply','text',rig||' last words')",
        [],
    )?;
    for id in [3, 2] {
        record(&tx, id, TurnId::parse_str(TURN)?, "Finished", 3)?;
    }
    let words = delivery::freeze(&tx, "pilot")?;
    for (i, text) in [(2, "b last words"), (3, "c last words")] {
        assert!(words.contains(text));
        assert!(words.contains(&format!("rig:conversation/{i}")));
        assert_eq!(look(&tx, 1, i)?, Some(0));
    }
    record(&tx, 2, TurnId::parse_str(NEXT)?, "Failed", 5)?;
    let raw: String = tx.query_one("SELECT notice FROM team_wait", [], |r| r.get(0))?;
    consume(&tx, 1, &serde_json::from_str(&raw)?)?;
    assert_eq!(look(&tx, 1, 3)?, Some(1));
    assert_eq!(look(&tx, 1, 2)?, Some(2));
    tx.commit()?;
    let following = apply(&mut db, &wait("again", "a", &["2", "3"]))?;
    assert_eq!(following["notice"]["results"][0]["turn"], NEXT);
    Ok(())
}

#[test]
fn a_new_turn_can_read_a_claimed_notice_without_reissuing_it() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("pilot", "a", &["2"]))?;
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(TURN)?, "Finished", 3)?;
    delivery::freeze(&tx, "pilot")?;
    tx.execute_batch(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES ('lost','a','{}','{}','{}',4,'unknown');",
    )?;
    delivery::claimed(&tx, "pilot", "lost")?;
    tx.execute("UPDATE see SET turn=? WHERE rig='a'", [NEXT])?;
    tx.commit()?;
    let read = Request {
        command: Command::Read { target: None },
        ..wait("read", "a", &[])
    };
    let mut live = Live::checked(&["a", "b"]);
    let turn = TurnId::parse_str(NEXT)?;
    let reply = read.decide(&mut db, &mut live, turn, false, json!({}), 5)?;
    assert_eq!(reply["notice"]["results"][0]["subject"], 2);
    assert_eq!(reply["waiting"], false);
    assert_eq!(reply["lastWait"]["requestId"], "pilot");
    assert_eq!(look(&db, 1, 2)?, Some(1));
    let again = wait("again", "a", &["2"]).decide(&mut db, &mut live, turn, false, json!({}), 6)?;
    assert_eq!(again["waiting"], true);
    assert_eq!(
        db.query_one("SELECT evidence FROM attempt", [], |r| r
            .get::<_, String>(0))?,
        "unknown"
    );
    Ok(())
}

#[test]
fn a_repeat_pause_revokes_the_proof_even_when_the_time_is_identical() -> Result<()> {
    use crate::conversations::codex::listener::Update;
    let mut db = fixture()?;
    let mut live = Live::checked(&["a", "b"]);
    let request = wait("pilot", "a", &["2"]);
    let turn = TurnId::parse_str(TURN)?;
    let mut answer = request.decide(&mut db, &mut live, turn, true, json!({}), 2)?;
    let paused = Update::GoalChanged { paused: true };
    assert!(!live.intent("a", &paused));
    goals::confirm(
        &mut db,
        &mut live,
        1,
        &request,
        &mut answer,
        Ok(json!({"status":"paused","updatedAt":2})),
    )?;
    assert_eq!(answer["goalPaused"], true);
    assert!(live.intent("a", &paused));
    db.execute("DELETE FROM team_wait", [])?;
    assert!(goals::proof(&db, &live, "a")?.is_none());
    Ok(())
}

#[test]
fn a_clock_alone_wakes_after_the_declaring_turn_and_obeys_pause() -> Result<()> {
    let mut db = fixture()?;
    let live = Live::checked(&["a"]);
    let answer = apply(&mut db, &wait("clock", "a", &[]))?;
    let end = answer["deadline"].as_u64().unwrap();
    let tx = db.transaction()?;
    assert!(ready(&tx, 1, end - 1)?.is_none());
    assert_eq!(
        ready(&tx, 1, end)?.unwrap().reason.as_deref(),
        Some("Deadline")
    );
    tx.execute(
        "UPDATE team_wait SET notice=json_object('reason','Deadline')",
        [],
    )?;
    assert!(!delivery::eligible(&tx, &live, "a", "clock")?);
    tx.execute(
        "UPDATE see SET phase=json_object('Completed',12) WHERE rig='a'",
        [],
    )?;
    assert!(delivery::eligible(&tx, &live, "a", "clock")?);
    tx.execute("UPDATE team_control SET paused=1", [])?;
    assert!(!delivery::eligible(&tx, &live, "a", "clock")?);
    Ok(())
}

#[test]
fn a_refusal_replays_even_after_the_target_changes_but_a_held_answer_ends_the_wait() -> Result<()> {
    let mut db = fixture()?;
    let original = wait("first", "a", &["2"]);
    apply(&mut db, &original)?;
    let retry = wait("attempt", "a", &["3"]);
    let mut live = Live::checked(&["a", "b"]);
    let err = retry
        .decide(
            &mut db,
            &mut live,
            TurnId::parse_str(TURN)?,
            false,
            json!({}),
            2,
        )
        .unwrap_err();
    let refused = retry.refused(&mut db, 1, err.to_string())?;
    assert!(
        refused["error"]
            .as_str()
            .unwrap()
            .contains("Your earlier wait for #2 or the timer still stands.")
    );
    db.execute(
        "UPDATE see SET phase=json_object('Interrupted',3) WHERE rig='c'",
        [],
    )?;
    assert_eq!(apply(&mut db, &retry)?, refused);
    assert!(pending_turn(&db, 1, TurnId::parse_str(TURN)?)?);
    assert_eq!(
        apply(&mut db, &wait("replacement", "a", &["3"]))?["held"],
        3
    );
    assert!(!pending_turn(&db, 1, TurnId::parse_str(TURN)?)?);
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(TURN)?, "Finished", 4)?;
    assert!(ready(&tx, 1, 5)?.is_none());
    assert!(record(&tx, 1, TurnId::parse_str(TURN)?, "Finished", 5)?);
    Ok(())
}

#[test]
fn a_claim_names_each_worker_once_even_if_the_first_winner_is_offline() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("both", "a", &["2", "3"]))?;
    let tx = db.transaction()?;
    let turn = TurnId::parse_str(TURN)?;
    record(&tx, 2, turn, "Finished", 3)?;
    record(&tx, 3, turn, "Done", 4)?;
    tx.execute(
        "UPDATE see SET turn=?,line=json_object('kind','reply','text','new result') WHERE rig='b'",
        [NEXT],
    )?;
    record(&tx, 2, TurnId::parse_str(NEXT)?, "Failed", 5)?;
    tx.execute(
        "UPDATE see SET phase=json_object('Completed',7) WHERE rig='a'",
        [],
    )?;
    assert!(delivery::eligible(
        &tx,
        &Live::checked(&["a"]),
        "a",
        "both"
    )?);
    let words = delivery::freeze(&tx, "both")?;
    assert_eq!(words.matches("rig:conversation/2").count(), 1);
    assert_eq!(words.matches("rig:conversation/3").count(), 1);
    assert!(words.contains("Failed") && words.contains("new result"));
    assert!(!words.contains("Finished"));
    Ok(())
}

#[test]
fn confirmed_removal_keeps_a_readable_result_without_a_second_send() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("report", "a", &["2"]))?;
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(TURN)?, "Finished", 2)?;
    delivery::freeze(&tx, "report")?;
    tx.execute_batch(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
                    VALUES ('wake','a','{}','{}','{}',4,'queued');",
    )?;
    delivery::claimed(&tx, "report", "wake")?;
    delivery::removed(&tx, "wake")?;
    assert!(!pending_turn(&tx, 1, TurnId::parse_str(TURN)?)?);
    assert!(!delivery::eligible(
        &tx,
        &Live::checked(&["a"]),
        "a",
        "report"
    )?);
    tx.commit()?;
    let read = Request {
        command: Command::Read { target: None },
        ..wait("resume", "a", &[])
    };
    let news = apply(&mut db, &read)?;
    assert_eq!(news["notice"]["results"][0]["reason"], "Finished");
    assert_eq!(apply(&mut db, &read)?, news);
    let tx = db.transaction()?;
    assert!(ready(&tx, 1, 12)?.is_none());
    Ok(())
}

#[test]
fn the_observer_records_the_goal_clock_with_no_window_or_next_read() -> Result<()> {
    let mut db = fixture()?;
    let mut request = wait("stuck", "a", &["2"]);
    request.command = Command::Wait {
        targets: vec!["2".into()],
        after: None,
    };
    apply(&mut db, &request)?;
    let tx = db.transaction()?;
    tx.execute("UPDATE see SET phase=json_object('Completed',3), goal=json_object('status','Active','updated',3) WHERE rig='b'",[])?;
    let live = Live::checked(&["a", "b"]);
    let due = 3 + rig_rules::GOAL_GAP;
    assert_eq!(delivery::clocks(&tx, &live, 4)?, Some(due));
    assert!(ready(&tx, 1, due - 1)?.is_none());
    delivery::clocks(&tx, &live, due)?;
    assert_eq!(
        ready(&tx, 1, due)?.unwrap().results[0].reason,
        "Goal stalled"
    );
    Ok(())
}

#[test]
fn a_pause_survives_a_lost_connection_but_restart_permission_does_not() -> Result<()> {
    use crate::conversations::codex::listener::Update;
    for event in [
        Update::Lost,
        Update::Input { client: None },
        Update::Input {
            client: Some("a manual send".into()),
        },
    ] {
        let mut db = fixture()?;
        let mut live = Live::checked(&["a", "b"]);
        let req = wait("waiting", "a", &["2"]);
        let mut answer = req.decide(
            &mut db,
            &mut live,
            TurnId::parse_str(TURN)?,
            true,
            json!({}),
            2,
        )?;
        let goal = json!({"status":"paused","updatedAt":2,"objective":"Check the layout"});
        goals::confirm(&mut db, &mut live, 1, &req, &mut answer, Ok(goal.clone()))?;
        assert!(live.intent("a", &event));
        db.execute("DELETE FROM team_wait", [])?;
        assert_eq!(goals::paused_goal(&db, 1)?, Some(goal.to_string()));
        assert!(goals::proof(&db, &live, "a")?.is_none());
        assert!(goals::proof(&db, &Live::checked(&["a"]), "a")?.is_none());
    }
    Ok(())
}
