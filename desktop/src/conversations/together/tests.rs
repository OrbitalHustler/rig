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
    let words = delivery::freeze(&tx, "a", Some("pilot"))?.text;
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
    let batch = delivery::freeze(&tx, "a", Some("pilot"))?;
    tx.execute_batch(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES ('lost','a','{}','{}','{}',4,'unknown');",
    )?;
    delivery::claimed(&batch, &tx, "a", Some("pilot"), "lost")?;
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
    assert!(delivery::eligible(&tx, &live, "a")?.is_none());
    tx.execute(
        "UPDATE see SET phase=json_object('Completed',12) WHERE rig='a'",
        [],
    )?;
    assert!(
        delivery::eligible(&tx, &live, "a")?
            .is_some_and(|wake| wake.request.as_deref() == Some("clock"))
    );
    tx.execute("UPDATE team_control SET paused=1", [])?;
    assert!(delivery::eligible(&tx, &live, "a")?.is_none());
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
    assert!(
        delivery::eligible(&tx, &Live::checked(&["a"]), "a",)?
            .is_some_and(|wake| wake.request.as_deref() == Some("both"))
    );
    let words = delivery::freeze(&tx, "a", Some("both"))?.text;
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
    let batch = delivery::freeze(&tx, "a", Some("report"))?;
    tx.execute_batch(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
                    VALUES ('wake','a','{}','{}','{}',4,'queued');",
    )?;
    delivery::claimed(&batch, &tx, "a", Some("report"), "wake")?;
    delivery::removed(&tx, "wake")?;
    assert!(!pending_turn(&tx, 1, TurnId::parse_str(TURN)?)?);
    assert!(delivery::eligible(&tx, &Live::checked(&["a"]), "a")?.is_none());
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

fn adopt(id: &str, who: &str, target: &str) -> Request {
    Request {
        command: Command::Add {
            target: target.into(),
            why: "Check the trace".into(),
        },
        ..wait(id, who, &[])
    }
}

#[test]
fn adoption_checks_the_current_graph_and_never_reassigns_on_replay() -> Result<()> {
    let mut db = fixture()?;
    let live = Live::checked(&["a", "b", "c"]);
    let first = adopt("first", "a", "2");
    assert_eq!(apply(&mut db, &first)?["pilot"], 1);
    assert_eq!(apply(&mut db, &adopt("same", "a", "2"))?["pilot"], 1);
    for target in ["1", "2", "4"] {
        assert!(apply(&mut db, &adopt("bad", "b", target)).is_err());
    }
    let actions = crate::conversations::work::actions;
    assert_eq!(actions(&db, "a")?[0]["kind"], "Added");
    let later = adopt("next", "c", "2");
    assert_eq!(apply(&mut db, &later)?["approvalRequired"], true);
    assert!(actions(&db, "c")?.is_empty());
    let changes = json!(team::changes(&db)?);
    assert_eq!(changes[0]["current"]["id"], "1");
    assert_eq!(changes[0]["proposed"]["id"], "3");
    assert_eq!(changes[0]["why"], "Check the trace");
    assert_eq!(team::resolve(&mut db, &live, "next", false)?, "applied");
    apply(&mut db, &adopt("again", "c", "2"))?;
    assert_eq!(team::resolve(&mut db, &live, "next", true)?, "stale");
    // C now reports to B. The request to move B under C is no longer valid.
    apply(&mut db, &adopt("child", "b", "3"))?;
    assert!(
        team::resolve(&mut db, &live, "again", true)?["error"]
            .as_str()
            .unwrap()
            .contains("cycle")
    );
    team::resolve(&mut db, &live, "again", false)?;
    apply(&mut db, &adopt("move", "a", "3"))?;
    assert_eq!(team::resolve(&mut db, &live, "move", true)?, "applied");
    apply(&mut db, &adopt("ok", "c", "2"))?;
    assert_eq!(team::resolve(&mut db, &live, "ok", true)?, "applied");
    assert_eq!(apply(&mut db, &first)?["pilot"], 1);
    let pilot: Id = db.query_one("SELECT pilot FROM conversations WHERE number=2", [], |r| {
        r.get(0)
    })?;
    assert_eq!(pilot, 3);
    let confirmed = actions(&db, "c")?;
    assert_eq!(confirmed.len(), 1);
    assert_eq!(confirmed[0]["id"], "ok");
    assert_eq!(confirmed[0]["why"], "Check the trace");
    assert_eq!(confirmed[0]["number"], 2);
    assert_eq!(actions(&db, "a")?.len(), 2);
    assert!(apply(&mut db, &adopt("first", "a", "3")).is_err());
    assert!(apply(&mut db, &adopt("first", "c", "2")).is_err());
    Ok(())
}

#[test]
fn reports_keep_the_recipient_at_the_stop_and_waiters_are_independent() -> Result<()> {
    let mut db = fixture()?;
    db.execute(
        "UPDATE see SET phase=json_object('Completed',1) WHERE rig='b'",
        [],
    )?;
    apply(&mut db, &adopt("first", "a", "2"))?;
    let tx = db.transaction()?;
    assert!(ready(&tx, 1, 2)?.is_none());
    assert!(!record(&tx, 2, TURN.parse()?, "Finished", 2)?);
    tx.execute(
        "UPDATE see SET turn=?,phase=json_object('Running',null) WHERE rig='b'",
        [NEXT],
    )?;
    tx.commit()?;
    apply(&mut db, &wait("same", "a", &["2"]))?;
    apply(&mut db, &wait("observer", "c", &["2"]))?;
    let tx = db.transaction()?;
    record(&tx, 2, NEXT.parse()?, "Finished", 3)?;
    tx.commit()?;
    apply(&mut db, &adopt("switch", "c", "2"))?;
    team::resolve(&mut db, &Live::checked(&["b"]), "switch", true)?;
    let tx = db.transaction()?;
    let later = TurnId::from_u128(3);
    record(&tx, 2, later, "Failed", 4)?;
    let first = reports(&tx, 1, None, true)?.unwrap();
    assert_eq!(first.results.len(), 1);
    assert_eq!(first.results[0].turn, NEXT);
    // The old pilot is independently waiting for this worker's latest news.
    let pilot = ready(&tx, 1, 5)?.unwrap();
    assert_eq!(pilot.results.len(), 2);
    assert_eq!(pilot.results[0].turn, NEXT);
    assert_eq!(pilot.results[1].turn, later.to_string());
    consume(&tx, 1, &pilot)?;
    assert_eq!(look(&tx, 3, 2)?, Some(1));
    let new = ready(&tx, 3, 5)?.unwrap();
    assert_eq!(new.results.len(), 1);
    assert_eq!(new.results[0].turn, later.to_string());
    assert!(ready(&tx, 1, 5)?.is_none());
    Ok(())
}

fn claim_report(tx: &Transaction<'_>, client: &str) -> Result<String> {
    let batch = delivery::freeze(tx, "a", None)?;
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES (?,'a','{}','{}','{}',4,'unknown')",
        [client],
    )?;
    delivery::claimed(&batch, tx, "a", None, client)?;
    Ok(batch.text)
}

#[test]
fn an_interrupted_wait_never_repeats_a_delivered_report() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &adopt("add", "a", "2"))?;
    apply(&mut db, &wait("waiting", "a", &["2"]))?;
    apply(&mut db, &wait("watcher", "c", &["2"]))?;
    let tx = db.transaction()?;
    record(&tx, 2, TURN.parse()?, "Finished", 3)?;
    tx.execute("UPDATE see SET turn=? WHERE rig='a'", [NEXT])?;
    let (_, rows) = subject(&tx, 1)?;
    assert!(delivery::settle(&tx, 1, &rows)?);
    assert!(claim_report(&tx, "report")?.contains(TURN));
    delivery::entered(&tx, "report")?;
    tx.commit()?;
    crate::versions::startup(&mut db)?;
    let tx = db.transaction()?;
    assert!(ready(&tx, 1, 6)?.is_none());
    assert_eq!(ready(&tx, 3, 6)?.unwrap().results[0].turn, TURN);
    tx.commit()?;
    let next = wait("again", "a", &["2"]).decide(
        &mut db,
        &mut Live::checked(&["a", "b"]),
        NEXT.parse()?,
        false,
        json!({}),
        6,
    )?;
    assert_eq!(next["waiting"], true);
    Ok(())
}

#[test]
fn migration_keeps_a_live_wait_and_its_cursor_through_the_next_result() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("pages.sqlite");
    let mut db = Connection::open(&path)?;
    crate::versions::through(&db, 13)?;
    db.execute_batch(
        "INSERT INTO conversations(number,rig,cwd,account,root,session,provider) VALUES
          (1,'a','','','','A','codex'),(2,'b','','','','B','codex');
         INSERT INTO team_request VALUES('pending',1,'caller',1,'{}','{\"waiting\":true}');
         INSERT INTO team_wait(caller,request) VALUES(1,'pending');
         INSERT INTO team_target VALUES(1,2);
         INSERT INTO team_stop VALUES(9,2,'old','Finished',1,'Already read');
         INSERT INTO team_look VALUES(1,2,9);",
    )?;
    crate::versions::startup(&mut db)?;
    let tx = db.transaction()?;
    assert_eq!(look(&tx, 1, 2)?, Some(9));
    assert!(ready(&tx, 1, 2)?.is_none());
    record(&tx, 2, NEXT.parse()?, "Finished", 3)?;
    let batch = delivery::freeze(&tx, "a", Some("pending"))?;
    let text = &batch.text;
    assert!(text.contains(NEXT) && !text.contains("Already read"));
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence,read_turn,item)
         VALUES ('wake','a','{}','{}','{}',4,'read','received','words')",
        [],
    )?;
    delivery::claimed(&batch, &tx, "a", Some("pending"), "wake")?;
    delivery::entered(&tx, "wake")?;
    tx.commit()?;
    drop(db);
    let mut db = Connection::open(&path)?;
    crate::versions::startup(&mut db)?;
    assert_eq!(look(&db, 1, 2)?, Some(10));
    assert!(ready(&db.transaction()?, 1, 5)?.is_none());
    Ok(())
}

#[test]
fn a_later_report_receipt_cannot_hide_an_unconfirmed_or_removed_one() -> Result<()> {
    for removed in [false, true] {
        let mut db = fixture()?;
        apply(&mut db, &adopt("add", "a", "2"))?;
        let tx = db.transaction()?;
        record(&tx, 2, TURN.parse()?, "Finished", 3)?;
        assert!(claim_report(&tx, "first")?.contains(TURN));
        if removed {
            tx.execute(
                "UPDATE attempt SET removal='deleted' WHERE client='first'",
                [],
            )?;
            delivery::removed(&tx, "first")?;
        }
        record(&tx, 2, NEXT.parse()?, "Failed", 6)?;
        let words = claim_report(&tx, "second")?;
        assert!(words.contains(NEXT) && !words.contains(TURN));
        delivery::entered(&tx, "second")?;
        assert_eq!(look(&tx, 1, 2)?, Some(2));
        assert!(reports(&tx, 1, None, true)?.is_none());
        tx.commit()?;
        for id in ["recover", "again"] {
            let answer = apply(
                &mut db,
                &Request {
                    command: Command::Read { target: None },
                    ..wait(id, "a", &[])
                },
            )?;
            if id == "recover" {
                assert_eq!(answer["notice"]["results"][0]["turn"], TURN);
                assert_eq!(answer["notice"]["results"].as_array().unwrap().len(), 1);
            } else {
                assert!(answer.get("notice").is_none());
            }
        }
        assert_eq!(look(&db, 3, 2)?, None);
        assert_eq!(look(&db, 1, 2)?, Some(2));
    }
    Ok(())
}

#[test]
fn two_stops_join_an_unrelated_wait_without_taking_later_reports() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &adopt("pick", "a", "2"))?;
    apply(&mut db, &wait("pending", "a", &["3"]))?;
    let live = Live::checked(&["a"]);
    let tx = db.transaction()?;
    record(&tx, 2, TURN.parse()?, "Finished", 3)?;
    record(&tx, 2, NEXT.parse()?, "Failed", 4)?;
    assert!(delivery::eligible(&tx, &live, "a")?.is_none());
    tx.execute(
        "UPDATE see SET phase=json_object('Completed',4) WHERE rig='a'",
        [],
    )?;
    let wake = delivery::eligible(&tx, &live, "a")?.unwrap();
    assert_eq!(wake.request.as_deref(), Some("pending"));
    let batch = delivery::freeze(&tx, "a", Some("pending"))?;
    let text = &batch.text;
    assert!(text.find(TURN).unwrap() < text.find(NEXT).unwrap());
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES ('batch','a','{}','{}','{}',4,'queued')",
        [],
    )?;
    delivery::claimed(&batch, &tx, "a", Some("pending"), "batch")?;
    record(&tx, 2, TurnId::from_u128(3), "Done", 5)?;
    delivery::entered(&tx, "batch")?;
    assert_eq!(look(&tx, 1, 2)?, Some(2));
    assert!(
        delivery::eligible(&tx, &live, "a")?
            .unwrap()
            .request
            .is_none()
    );
    let left = ready(&tx, 1, 6)?.unwrap();
    assert_eq!(left.results.len(), 1);
    assert_eq!(left.results[0].reason, "Done");
    Ok(())
}

mod lives;
mod messages;

#[test]
fn waking_early_respects_replacements_and_the_first_result() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &wait("first", "a", &[]))?;
    apply(&mut db, &wait("second", "a", &[]))?;
    db.execute("UPDATE team_wait SET deadline=unixepoch()+600", [])?;
    assert!(delivery::wake_now(&mut db, "a", "second").is_err());
    db.execute(
        "UPDATE see SET phase=json_object('Completed',12) WHERE rig='a'",
        [],
    )?;
    delivery::wake_now(&mut db, "a", "first")?;
    assert!(delivery::ready(&db, "a")?.is_none());
    db.execute(
        "UPDATE team_wait SET notice=json_object('reason','New message')",
        [],
    )?;
    delivery::wake_now(&mut db, "a", "second")?;
    let tx = db.transaction()?;
    assert_eq!(
        wait_results(&tx, 1, now())?.unwrap().reason.as_deref(),
        Some("New message")
    );
    Ok(())
}
