use super::*;
use crate::conversations::{
    codex::act::window::{ActRequest, SendMode},
    see::See,
};

fn send(id: &str, from: &str, to: &str, text: &str) -> Request {
    Request {
        command: Command::Send {
            target: to.into(),
            why: "Check the layout".into(),
            text: text.into(),
        },
        ..wait(id, from, &[])
    }
}

fn read(id: &str, who: &str) -> Request {
    Request {
        command: Command::Read { target: None },
        ..wait(id, who, &[])
    }
}

fn human(db: &Connection, id: &str, text: &str) -> Result<()> {
    db.execute(
        "INSERT INTO team_mail(request,recipient,created,words) VALUES(?,1,1001,?)",
        params![id, text],
    )?;
    Ok(())
}

#[test]
fn a_superseded_turn_cannot_read_its_successors_messages() -> Result<()> {
    let mut db = fixture()?;
    let mut live = Live::checked(&["a", "b"]);
    let old = TurnId::parse_str(TURN)?;
    db.execute("UPDATE see SET turn=? WHERE rig='a'", [NEXT])?;
    apply(&mut db, &send("note", "b", "1", "For the next turn"))?;
    let take = read("stale", "a");
    assert!(
        take.decide(&mut db, &mut live, old, false, json!({}), 2)
            .is_err()
    );
    assert_eq!(
        mail::receipts(&db.transaction()?, 2)?[0]["delivery"],
        "waiting"
    );
    let new = TurnId::parse_str(NEXT)?;
    for (id, expected) in [("fresh", json!("note")), ("again", Value::Null)] {
        let reply = read(id, "a").decide(&mut db, &mut live, new, false, json!({}), 3)?;
        assert_eq!(reply["notice"]["messages"][0]["requestId"], expected);
    }
    Ok(())
}

fn assignment() -> Result<Connection> {
    let mut db = fixture()?;
    db.execute("UPDATE see SET turn=NULL,phase=NULL WHERE rig='b'", [])?;
    apply(&mut db, &send("assignment", "a", "2", "Get started"))?;
    let tx = db.transaction()?;
    let batch = delivery::freeze(&tx, "b", None)?;
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES('client','b','{}','{}','{\"turn\":null,\"change\":0}',4,'pending')",
        [],
    )?;
    delivery::claimed(&batch, &tx, "b", None, "client")?;
    tx.commit()?;
    Ok(db)
}

fn untimed() -> Request {
    let mut r = wait("wait", "a", &["2"]);
    if let Command::Wait { after, .. } = &mut r.command {
        *after = None;
    }
    r
}

#[test]
fn an_assignment_bridges_the_gap_between_a_read_receipt_and_observing_the_turn() -> Result<()> {
    for first in [false, true] {
        let mut db = assignment()?;
        let request = untimed();
        if first {
            assert_eq!(apply(&mut db, &request)?["waiting"], true);
        }
        let tx = db.transaction()?;
        tx.execute(
            "UPDATE attempt SET evidence='read',read_turn=?,item='item'",
            [NEXT],
        )?;
        delivery::entered(&tx, "client")?;
        tx.commit()?;
        assert_eq!(
            mail::receipts(&db.transaction()?, 1)?[0]["delivery"],
            "read"
        );
        assert!(!mail::in_flight(&db, 2)?);
        let mut live = Live::checked(&["a", "b"]);
        live.refresh("b".into(), "B");
        let during = request.decide(
            &mut db,
            &mut live,
            TurnId::parse_str(TURN)?,
            false,
            json!({}),
            3,
        );
        if first {
            assert_eq!(during?["waiting"], true);
        } else {
            assert!(during.unwrap_err().is::<Checking>());
        }
        // Once the turn has been observed its receipt must not keep a wait open,
        // even if that turn is later rolled back.
        db.execute(
            "UPDATE see SET turn=?,phase=json_object('Running',null) WHERE rig='b'",
            [NEXT],
        )?;
        assert_eq!(apply(&mut db, &request)?["waiting"], true);
        db.execute(
            "INSERT INTO see_history(rig,at,actor,cause,events) VALUES('b',5,'codex','turn','[]')",
            [],
        )?;
        db.execute("UPDATE see SET turn=NULL, phase=NULL WHERE rig='b'", [])?;
        assert!(!mail::in_flight(&db, 2)?);
    }
    Ok(())
}

#[test]
fn only_in_flight_assignments_keep_an_untimed_wait_open() -> Result<()> {
    let dir = tempfile::tempdir()?;
    crate::pages::Pages::open(&dir.path().join("pages.sqlite"))?;
    let store = std::sync::Arc::new(CoreStore::open(
        dir.path(),
        std::fs::File::open(dir.path())?,
    )?);
    store.see.deciding(|live| {
        *live = Live::checked(&["a", "b"]);
        Ok(())
    })?;
    for (evidence, hint, receipt, open) in [
        ("pending", None, "pending", true),
        ("pending", Some("Lost reply"), "unknown", false),
        ("unknown", Some("No match"), "unknown", false),
        ("refused", None, "refused", false),
        ("queued", Some("Scan unavailable"), "queued", true),
    ] {
        let mut db = assignment()?;
        // Admit on queued mail itself or before the send result comes back.
        if evidence == "queued" {
            db.execute("UPDATE attempt SET evidence='queued',queue='q'", [])?;
        }
        assert_eq!(apply(&mut db, &untimed())?["waiting"], true);
        db.execute(
            "UPDATE attempt SET evidence=?,diagnostic=?",
            params![evidence, hint],
        )?;
        assert_eq!(
            mail::receipts(&db.transaction()?, 1)?[0]["delivery"],
            receipt
        );
        assert_eq!(mail::in_flight(&db, 2)?, open);
        // The caller is still working, so it takes its own notice by read.
        for at in [5, 6] {
            delivery::due(&store, &mut db, at)?;
        }
        if open {
            assert!(
                db.query_one("SELECT notice IS NULL FROM team_wait", [], |r| r
                    .get::<_, bool>(0))?
            );
        } else {
            let first = apply(&mut db, &read("first", "a"))?;
            assert_eq!(
                first["notice"]["reason"],
                "No worker can make further progress. Check the results."
            );
            assert_eq!(first["sent"][0]["delivery"], receipt);
            delivery::due(&store, &mut db, 7)?;
            assert!(apply(&mut db, &read("again", "a"))?["notice"].is_null());
        }
        assert_eq!(
            db.query_one("SELECT count(*) FROM attempt", [], |r| r.get::<_, i64>(0))?,
            1
        );
        assert!(delivery::freeze(&db.transaction()?, "b", None).is_err());
    }
    Ok(())
}

#[test]
fn sender_and_recipient_are_fixed_at_acceptance() -> Result<()> {
    let mut db = fixture()?;
    db.execute("UPDATE conversations SET pilot=1 WHERE number=2", [])?;
    let post = send("one", "b", "up", "  Keep spacing.\n");
    let received = apply(&mut db, &post)?;
    assert_eq!(
        received,
        json!({"requestId":"one","accepted":true,"recipient":1,"delivery":"waiting"})
    );
    db.execute("UPDATE conversations SET pilot=3 WHERE number=2", [])?;
    assert_eq!(apply(&mut db, &post)?, received);
    for other in [
        send("one", "b", "up", "different"),
        send("one", "c", "up", "  Keep spacing.\n"),
        send("other", "b", "2", "self"),
        send("other", "b", "4", "Claude"),
        send("other", "b", "9", "missing"),
    ] {
        assert!(apply(&mut db, &other).is_err());
    }
    assert!(apply(&mut db, &read("c1", "c"))?["notice"].is_null());
    let notice = apply(&mut db, &read("a1", "a"))?;
    let news = &notice["notice"]["messages"];
    assert_eq!(news.as_array().unwrap().len(), 1);
    assert_eq!(news[0]["text"], "  Keep spacing.\n");
    assert_eq!(news[0]["sender"], "2");
    assert_eq!(notice, apply(&mut db, &read("a1", "a"))?);
    assert!(apply(&mut db, &read("a2", "a"))?["notice"].is_null());
    let sent = apply(&mut db, &read("b1", "b"))?;
    assert_eq!(sent["sent"][0]["delivery"], "read");
    assert!(sent["sent"][0].get("clientId").is_none());
    assert_eq!(apply(&mut db, &post)?, received);
    Ok(())
}

#[test]
fn a_note_to_the_person_is_separate_from_a_stop_or_a_reassignment() -> Result<()> {
    let mut db = fixture()?;
    assert_eq!(
        apply(&mut db, &send("q", "b", "up", "How wide?"))?["recipient"],
        "user"
    );
    db.execute("UPDATE conversations SET pilot=1 WHERE number=2", [])?;
    apply(&mut db, &send("q2", "b", "user", "And the height?"))?;
    let tx = db.transaction()?;
    record(&tx, 2, TurnId::parse_str(TURN)?, "Finished", 3)?;
    tx.commit()?;
    assert!(mail::receive(&db, &Live::default(), "c", "q", true).is_err());
    mail::receive(&db, &Live::default(), "b", "q", false)?;
    let letters = mail::for_person(&db, &Live::default())?;
    assert_eq!((letters.len(), letters[0].delivery.as_str()), (2, "read"));
    assert!(!letters[0].closed);
    mail::receive(&db, &Live::default(), "b", "q", true)?;
    assert!(mail::receive(&db, &Live::default(), "b", "q", false).is_err());
    assert_eq!(mail::for_person(&db, &Live::default())?[0].request_id, "q2");
    let reply = apply(&mut db, &read("b1", "b"))?;
    assert_eq!(reply["sent"][1]["closed"], true);
    assert_eq!(reply["sent"][0]["delivery"], "waiting");
    assert_eq!(
        apply(&mut db, &read("a1", "a"))?["notice"]["results"][0]["subject"],
        2
    );
    Ok(())
}

#[test]
fn message_breaks_a_wait_in_either_order_and_never_steals_a_persons_words() -> Result<()> {
    for first in [false, true] {
        let mut db = fixture()?;
        let post = send("one", "b", "a", "A note");
        let req = wait("wait", "a", &["3"]);
        human(&db, "draft", "Only when idle")?;
        let reply = if first {
            apply(&mut db, &post)?;
            apply(&mut db, &req)?
        } else {
            assert_eq!(apply(&mut db, &req)?["waiting"], true);
            apply(&mut db, &post)?;
            apply(&mut db, &read("collect", "a"))?
        };
        assert_eq!(reply["waiting"], false);
        assert_eq!(reply["notice"]["messages"][0]["requestId"], "one");
        assert!(apply(&mut db, &read("next", "a"))?["notice"].is_null());
        assert!(mail::human_waiting(&db, 1)?);
        assert_eq!(
            claim_report(&db.transaction()?, "client")?,
            "Only when idle"
        );
    }
    Ok(())
}

#[test]
fn one_claim_gathers_human_first_then_oldest_then_reports_and_wakes_exactly_once() -> Result<()> {
    let mut db = fixture()?;
    let wait = wait("wait", "a", &["2", "3"]);
    apply(&mut db, &wait)?;
    apply(&mut db, &send("b1", "b", "a", "First message"))?;
    apply(&mut db, &send("question", "a", "user", "What comes first?"))?;
    db.execute(
        "INSERT INTO team_mail(request,recipient,created,words,reply_to)
        VALUES('draft',1,1001,'Human input','question')",
        [],
    )?;
    apply(&mut db, &send("c1", "c", "a", "Second message"))?;
    let tx = db.transaction()?;
    for n in [3, 2] {
        record(&tx, n, TurnId::parse_str(TURN)?, "Finished", 3)?;
    }
    let batch = delivery::freeze(&tx, "a", Some("wait"))?;
    let mut tail = batch.text.as_str();
    for token in [
        "From Mathieu",
        "Human input",
        "From rig:conversation/2",
        "Check the layout",
        "First message",
        "From rig:conversation/3",
        "Second message",
        "Rig wake · wait",
        "Finished",
        "Finished",
    ] {
        tail = tail.split_once(token).expect("batch order").1;
    }
    assert!(!batch.from_user);
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES('client','a','{}','{}','{}',4,'pending')",
        [],
    )?;
    delivery::claimed(&batch, &tx, "a", Some("wait"), "client")?;
    tx.commit()?;
    assert!(mail::remove(&db, "a", "draft").is_err());
    assert!(mail::revise(&mut db, "a", "draft", "Human input", "other").is_err());
    assert!(mail::own(&db, "a", "draft")?.is_some());
    for status in ["pending", "queued", "unknown", "refused"] {
        db.execute("UPDATE attempt SET evidence=?", [status])?;
        let tx = db.transaction()?;
        assert!(delivery::freeze(&tx, "a", None).is_err());
        assert_eq!(mail::receipts(&tx, 1)?[0]["closed"], false);
        let receipt = &mail::receipts(&tx, 2)?[0];
        assert_eq!(receipt["delivery"], status);
        assert!(receipt.get("turn").is_none());
    }
    apply(&mut db, &send("later", "b", "a", "After the claim"))?;
    let tx = db.transaction()?;
    tx.execute(
        "UPDATE attempt SET evidence='read',read_turn=?,item='item'",
        [NEXT],
    )?;
    delivery::entered(&tx, "client")?;
    delivery::entered(&tx, "client")?;
    assert_eq!(mail::receipts(&tx, 1)?[0]["closed"], true);
    let receipt = &mail::receipts(&tx, 2)?[1];
    assert_eq!(receipt["clientId"], "client");
    assert_eq!(receipt["turn"], NEXT);
    assert_eq!(receipt["delivery"], "read");
    let next = delivery::freeze(&tx, "a", None)?.text;
    assert!(next.contains("After the claim"));
    assert!(!next.contains("First message") && !next.contains("Finished"));
    assert_eq!(look(&tx, 1, 2)?, Some(2));
    assert_eq!(look(&tx, 1, 3)?, Some(1));
    Ok(())
}

#[test]
fn paused_automation_still_delivers_human_words_but_never_to_a_held_turn() -> Result<()> {
    let mut db = fixture()?;
    let live = Live::checked(&["a", "b"]);
    apply(&mut db, &send("letter", "b", "1", "Agent"))?;
    human(&db, "draft", "   Exact text.\n")?;
    assert!(delivery::eligible(&db, &live, "a")?.is_none());
    db.execute(
        "UPDATE see SET phase=json_object('Interrupted',3) WHERE rig='a'",
        [],
    )?;
    assert!(delivery::eligible(&db, &live, "a")?.is_none());
    db.execute(
        "UPDATE see SET phase=json_object('Completed',3) WHERE rig='a'",
        [],
    )?;
    let wake = delivery::eligible(&db, &live, "a")?.unwrap();
    db.execute("UPDATE team_control SET paused=1", [])?;
    let still = delivery::eligible(&db, &live, "a")?.unwrap();
    assert!(wake == still);
    let tx = db.transaction()?;
    assert_eq!(claim_report(&tx, "client")?, "   Exact text.\n");
    assert!(delivery::eligible(&tx, &live, "a")?.is_none());
    tx.execute("UPDATE team_control SET paused=0", [])?;
    assert!(delivery::freeze(&tx, "a", None)?.text.contains("Agent"));
    Ok(())
}

#[test]
fn full_input_keeps_every_byte_and_defers_overflow() -> Result<()> {
    let mut db = fixture()?;
    let full = "é".repeat(super::super::super::cli::MAX_INPUT / 2);
    apply(&mut db, &send("note", "c", "1", &full))?;
    apply(&mut db, &send("next", "b", "1", "Overflow"))?;
    let tx = db.transaction()?;
    let first = claim_report(&tx, "full")?;
    assert!(first.contains(&full));
    assert!(!first.contains("Overflow"));
    assert!(claim_report(&tx, "overflow")?.contains("Overflow"));
    Ok(())
}

#[test]
fn removing_only_a_message_does_not_offer_a_nonexistent_wait_result() -> Result<()> {
    let mut db = fixture()?;
    db.execute("INSERT INTO codex_imports VALUES('a')", [])?;
    apply(&mut db, &send("one", "b", "a", "No longer needed"))?;
    let tx = db.transaction()?;
    claim_report(&tx, "remove")?;
    tx.execute(
        "UPDATE attempt SET evidence='queued', removal='deleted' WHERE client='remove'",
        [],
    )?;
    delivery::removed(&tx, "remove")?;
    tx.commit()?;
    let reply = ActRequest::Read { client: None }.execute(&See::default(), &mut db, "a")?;
    assert_eq!(reply["snapshot"]["messages"], json!([]));
    assert_eq!(
        mail::receipts(&db.transaction()?, 2)?[0]["delivery"],
        "removed"
    );
    assert_eq!(reply["snapshot"]["warning"], Value::Null);
    assert!(apply(&mut db, &read("after", "a"))?["notice"].is_null());
    Ok(())
}

#[test]
fn revise_only_personal_unclaimed_words_in_place() -> Result<()> {
    let mut db = fixture()?;
    human(&db, "first", "old")?;
    human(&db, "second", "old")?;
    db.execute("INSERT INTO team_mail(request,recipient,created,words,terminal_reason) VALUES('terminal',1,1,'old','why')",[])?;
    db.execute(
        "INSERT INTO team_mail(request,recipient,created,words,sender) VALUES('agent',1,1,'old',2)",
        [],
    )?;
    for (rig, id) in [("a", "terminal"), ("a", "agent"), ("b", "first")] {
        assert!(mail::revise(&mut db, rig, id, "old", "no").is_err());
        assert!(mail::remove(&db, rig, id).is_err());
    }
    let full = "z".repeat(crate::conversations::cli::MAX_INPUT);
    mail::revise(&mut db, "a", "first", "old", &full)?;
    assert!(mail::revise(&mut db, "a", "first", "old", "stale").is_err());
    assert_eq!(mail::own(&db, "a", "first")?.unwrap().0, "old");
    let tx = db.transaction()?;
    let mail = mail::unread(&tx, 1, true)?;
    assert_eq!(mail.len(), 1);
    assert_eq!(mail[0].text, full);
    tx.commit()?;
    mail::remove(&db, "a", "second")?;
    assert!(mail::revise(&mut db, "a", "second", "old", "no").is_err());
    Ok(())
}

#[test]
fn a_lost_reply_then_replay_neither_resends_removed_words_nor_erases_the_next_draft() -> Result<()>
{
    let mut db = fixture()?;
    db.execute("INSERT INTO codex_imports VALUES('a')", [])?;
    let mut window = |request: ActRequest| request.execute(&See::default(), &mut db, "a");
    let check = || ActRequest::Read {
        client: Some(TURN.into()),
    };
    let later = |text: &str| ActRequest::Send {
        reply_to: None,
        client: TURN.into(),
        text: text.into(),
        mode: SendMode::Later,
    };
    let words = "  first\n";
    assert_eq!(window(check())?["outcome"], "missing");
    window(ActRequest::Edit {
        revision: None,
        reply_to: None,
        text: words.into(),
    })?;
    window(later(words))?;
    let ack = window(check())?;
    assert_eq!(ack["outcome"], "applied");
    assert_eq!(ack["snapshot"]["draft"], "");
    assert_eq!(ack["snapshot"]["messages"][0]["text"], words);
    window(ActRequest::Edit {
        revision: None,
        reply_to: None,
        text: "next".into(),
    })?;
    window(ActRequest::Unsend {
        request: TURN.into(),
    })?;
    assert_eq!(window(later("different"))?["outcome"], "rejected");
    let replay = window(later(words))?;
    assert_eq!(replay["outcome"], "applied");
    assert_eq!(replay["snapshot"]["messages"], json!([]));
    assert_eq!(replay["snapshot"]["draft"], "next");
    assert_eq!(window(check())?["outcome"], "applied");
    Ok(())
}

fn enter_wait_batch(db: &mut Connection, live: &mut Live, has_input: bool) -> Result<()> {
    let tx = db.transaction()?;
    let batch = delivery::freeze(&tx, "a", Some("waiting"))?;
    assert_eq!(batch.text.contains("My instructions"), has_input);
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence,read_turn,item)
         VALUES('claim','a','{}','{}','{}',4,'read',?,'item')",
        [NEXT],
    )?;
    delivery::claimed(&batch, &tx, "a", Some("waiting"), "claim")?;
    if let Some(permit) = live.permit.get_mut("a") {
        permit.claimed("claim".to_owned());
    }
    tx.execute("UPDATE see SET turn=? WHERE rig='a'", [NEXT])?;
    delivery::entered(&tx, "claim")?;
    tx.commit()?;
    Ok(())
}

#[test]
fn only_an_uninterrupted_automatic_wait_can_continue_a_goal() -> Result<()> {
    for order in ["no input", "before", "after"] {
        for explicit in [false, true] {
            let mut db = fixture()?;
            db.execute("INSERT INTO codex_imports VALUES('a')", [])?;
            let see = See::default();
            see.deciding(|live| {
                *live = Live::checked(&["a", "b"]);
                Ok(())
            })?;
            let later = |db: &mut Connection| -> Result<()> {
                let reply = ActRequest::Send {
                    reply_to: None,
                    client: TURN.to_owned(),
                    text: "My instructions".into(),
                    mode: SendMode::Later,
                }
                .execute(&see, db, "a")?;
                assert_eq!(reply["outcome"], "applied");
                Ok(())
            };
            if order == "before" {
                later(&mut db)?;
            }
            let req = wait("waiting", "a", &["2"]);
            let goal = json!({"status":"paused","updatedAt":2,"objective":"Check the layout"});
            let turn = TurnId::parse_str(TURN)?;
            see.deciding(|live| {
                let mut answer = req.decide(&mut db, live, turn, true, json!({}), 2)?;
                goals::confirm(&mut db, live, 1, &req, &mut answer, Ok(goal.clone()))?;
                assert!(answer["goalPaused"] == true);
                Ok(())
            })?;
            if order == "after" {
                later(&mut db)?;
            }
            let tx = db.transaction()?;
            record(&tx, 2, turn, "Finished", 3)?;
            tx.commit()?;
            see.deciding(|live| {
                // Retrying the wait cannot restore permission.
                req.decide(&mut db, live, turn, true, json!({}), 3)?;
                if explicit {
                    let receipt =
                        read("catchup", "a").decide(&mut db, live, turn, false, json!({}), 3)?;
                    assert_eq!(receipt["notice"]["results"][0]["subject"], 2);
                } else {
                    enter_wait_batch(&mut db, live, order != "no input")?;
                }
                let proof = goals::proof(&db, live, "a")?;
                assert_eq!(
                    proof.is_some(),
                    order == "no input",
                    "{order}, explicit {explicit}"
                );
                if let Some(proof) = proof {
                    assert!(goals::take(&db, live, "a", &proof, true)?);
                    assert!(goals::proof(&db, live, "a")?.is_none());
                }
                Ok(())
            })?;
        }
    }
    Ok(())
}

#[test]
fn first_assignment_is_not_a_batch_even_when_more_arrives_during_launch() -> Result<()> {
    let mut db = fixture()?;
    human(&db, "a", "Do this first")?;
    apply(&mut db, &send("next", "b", "1", "Later"))?;
    let tx = db.transaction()?;
    let first = delivery::freeze(&tx, "a", None)?;
    assert!(first.from_user);
    assert_eq!(first.text, "Do this first");
    assert_eq!(mail::unread(&tx, 1, true)?.len(), 2);
    tx.execute("INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence) VALUES('first','a','{}','{}','{}',4,'pending')",[])?;
    delivery::claimed(&first, &tx, "a", None, "first")?;
    let later = delivery::freeze(&tx, "a", None)?;
    assert!(later.text.contains("Later") && !later.text.contains("Do this first"));
    Ok(())
}

#[test]
fn transfers_join_the_exact_read_on_both_sides_and_ignore_pending_mail() -> Result<()> {
    use crate::conversations::work::transfers;
    let mut db = assignment()?;
    assert_eq!(transfers(&db, "a")?, json!([]));
    db.execute(
        "UPDATE attempt SET evidence='read',read_turn=?,item='assignment-item'",
        [NEXT],
    )?;
    let tx = db.transaction()?;
    delivery::entered(&tx, "client")?;
    tx.commit()?;
    apply(&mut db, &send("again", "a", "2", "Get started"))?;
    db.execute(
        "UPDATE see SET turn=?,phase=json_object('Running',null) WHERE rig='b'",
        [TURN],
    )?;
    apply(&mut db, &read("manual", "b"))?;
    let edges = transfers(&db, "a")?;
    assert_eq!(transfers(&db, "b")?, edges);
    assert_eq!(transfers(&db, "c")?, json!([]));
    let find = |id: &str| {
        edges
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["id"] == id)
            .unwrap()
    };
    assert_eq!(find("mail:assignment")["origin"], TURN);
    assert_eq!(find("mail:assignment")["received"], NEXT);
    assert_eq!(find("mail:assignment")["item"], "assignment-item");
    assert_eq!(find("mail:again")["received"], TURN);
    assert!(find("mail:again")["item"].is_null());
    Ok(())
}

#[test]
fn a_step_claim_leaves_later_mail_and_team_reports_alone() -> Result<()> {
    let mut db = fixture()?;
    apply(&mut db, &send("note", "b", "a", "Route"))?;
    db.execute("UPDATE conversations SET pilot=1 WHERE number=3", [])?;
    human(&db, "first", "Earlier")?;
    let last = delivery::last_waiting(&db, 1)?.unwrap();
    human(&db, "second", "Later")?;
    let tx = db.transaction()?;
    record(&tx, 3, TurnId::parse_str(TURN)?, "Finished", 3)?;
    let batch = delivery::follow_up(&tx, "a", last)?;
    assert!(batch.text.contains("From rig:conversation/2"));
    assert!(batch.text.contains("Earlier"));
    assert!(!batch.text.contains("Later"));
    assert!(!batch.text.contains("Finished"));
    tx.execute(
        "INSERT INTO attempt(client,rig,binding,request,claimed_view,created,evidence)
        VALUES('step','a','{}','{}','{}',4,'pending')",
        [],
    )?;
    delivery::claimed(&batch, &tx, "a", None, "step")?;
    assert!(delivery::follow_up(&tx, "a", last).is_err());
    let next = delivery::freeze(&tx, "a", None)?;
    assert!(next.text.contains("Later"));
    assert!(next.text.contains("Finished"));
    Ok(())
}
