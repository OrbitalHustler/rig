use super::*;
use adapter::Session;
use std::env;

pub(super) const RIG: &str = "51663061-f865-4888-85ef-0717ec965d93";
const ID: &str = "869853a8-2068-486c-a376-47445f16615f";
const WORDS: &str = "  Walk the cliffs.\n潮\n";

pub(super) fn binding() -> Binding {
    Binding {
        root: "fixture".into(),
        cwd: "/work".into(),
        thread: ID.into(),
        imported: false,
    }
}

pub(super) fn init(db: &mut Connection, b: &Binding) -> Result<()> {
    crate::versions::startup(db)?;
    insert_conversation(db, b)
}

fn insert_conversation(db: &Connection, b: &Binding) -> Result<()> {
    db.execute(
        "INSERT INTO conversations(rig,cwd,account,root,session,provider)
         VALUES(?,?,'Local',?,?,'codex')",
        params![RIG, b.cwd, b.root, b.thread],
    )?;
    save(db, RIG, WORDS)?;
    Ok(())
}

fn current() -> Current {
    Current {
        binding: binding(),
        view: View {
            turn: None,
            change: 1,
        },
        held: false,
        running: false,
        resume: None,
    }
}

fn send() -> Send {
    Send {
        client: ID.into(),
        rig: RIG.into(),
        source: Source::Window,
        reply_to: None,
        text: WORDS.into(),
        mode: Mode::Later,
    }
}

fn attempt(db: &mut Connection, r: Send) -> Result<Option<Permit>> {
    claim(
        &mut Live::default(),
        db,
        r,
        10,
        |_, _, _| Ok(()),
        |_| Ok(current()),
    )
}

#[test]
fn a_reply_tracks_its_own_attempt_across_restart_retry_and_late_proof() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    db.execute(
        "INSERT INTO team_mail(request,sender,created,words) VALUES('question',1,1,'Choose?')",
        [],
    )?;
    let answer = Send {
        mode: Mode::Now,
        reply_to: Some("question".into()),
        ..send()
    };
    let mut live = Live::default();
    let claim = claim(
        &mut live,
        &mut db,
        answer.clone(),
        10,
        |_, _, _| Ok(()),
        |_| Ok(current()),
    )?;
    assert!(claim.is_some());
    assert!(mail::for_person(&db, &live)?.is_empty());
    let restarted = Live::default();
    let open = mail::for_person(&db, &restarted)?;
    assert!(open[0].issue.as_ref().unwrap().contains("uncertain"));
    assert!(attempt(&mut db, answer.clone())?.is_none());
    record(&mut db, ID, &binding(), Proof::Accepted)?;
    assert!(mail::for_person(&db, &restarted)?.is_empty());
    save(&db, RIG, "next draft")?;
    assert!(
        attempt(
            &mut db,
            Send {
                client: RIG.into(),
                ..answer
            }
        )
        .is_err()
    );
    assert_eq!(draft(&db, RIG)?, "next draft");

    record(&mut db, ID, &binding(), Proof::Miss)?;
    let retry = Send {
        client: RIG.into(),
        mode: Mode::Now,
        source: Source::Again {
            view: current().view,
            parent: 1,
        },
        ..send()
    };
    attempt(&mut db, retry)?;
    record(&mut db, RIG, &binding(), Proof::Accepted)?;
    assert!(mail::for_person(&db, &restarted)?.is_empty());
    record(&mut db, RIG, &binding(), Proof::Refused)?;
    // The retry was refused, but the original can still enter a turn.
    assert_eq!(
        mail::for_person(&db, &restarted)?[0].issue.as_deref(),
        Some("Delivery uncertain. Check before replying again.")
    );
    record(
        &mut db,
        ID,
        &binding(),
        Proof::Read(ID.parse()?, "item".into()),
    )?;
    assert!(mail::for_person(&db, &restarted)?.is_empty());
    Ok(())
}

#[test]
fn a_report_batch_can_exceed_the_input_limit_without_losing_stops() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    db.execute(
        "INSERT INTO conversations(number,rig,cwd,account,root,session,provider)
        VALUES(2,'b','','','','B','codex')",
        [],
    )?;
    let words = "潮".repeat(480);
    for n in 1..=48 {
        db.execute(
            "INSERT INTO team_stop(subject,turn,reason,at,words,pilot)
            VALUES(2,?,'Finished',1,?,1)",
            params![n.to_string(), words],
        )?;
    }
    let Some(batch) = attempt(
        &mut db,
        Send {
            source: Source::Wake {
                request: None,
                news: None,
            },
            text: String::new(),
            ..send()
        },
    )?
    else {
        panic!("expected a new report")
    };
    assert_eq!(batch.request.text.matches(&words).count(), 48);
    // A later stop must not change which cards this turn received.
    let user = json!({"turn":ID,"client":ID,"item":"0","texts":[batch.request.text]});
    let mut pending = user.clone();
    talk::attribute(&db, RIG, &binding(), &mut pending)?;
    assert_eq!(pending["provisional"], true);
    record(
        &mut db,
        ID,
        &binding(),
        Proof::Read(ID.parse()?, "0".into()),
    )?;
    db.execute("INSERT INTO team_stop(subject,turn,reason,at,words,pilot) VALUES(2,'new','Finished',2,'New result',1)",[])?;
    let mut delivered = user.clone();
    talk::attribute(&db, RIG, &binding(), &mut delivered)?;
    let cards = delivered["cards"]["reports"].as_array().unwrap();
    assert_eq!(cards.len(), 48);
    assert!(cards.iter().all(|c| c["text"] == words));
    for field in ["item", "turn", "client", "texts"] {
        let mut other = user.clone();
        other[field] = if field == "texts" {
            json!(["different"])
        } else {
            json!("different")
        };
        talk::attribute(&db, RIG, &binding(), &mut other)?;
        assert!(other.get("cards").is_none());
    }
    assert!(
        Send {
            text: batch.request.text,
            ..send()
        }
        .validate()
        .is_err()
    );
    assert_eq!(
        db.query_one("SELECT count(*) FROM team_stop WHERE client=?", [ID], |r| r
            .get::<_, i64>(0))?,
        48
    );
    Ok(())
}

#[test]
fn claim_clears_draft_atomically_and_replay_preserves_new_words() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    db.execute_batch(
        "CREATE TRIGGER fail BEFORE INSERT ON attempt BEGIN SELECT RAISE(ABORT,'disk full'); END",
    )?;
    assert!(attempt(&mut db, send()).is_err());
    assert_eq!(draft(&db, RIG)?, WORDS);
    assert!(lookup(&db, ID)?.is_none());
    db.execute_batch("DROP TRIGGER fail")?;
    let mut r = send();
    r.text.push_str("not autosaved");
    assert!(attempt(&mut db, r.clone())?.is_some());
    assert_eq!(draft(&db, RIG)?, "");
    save(&db, RIG, "new")?;
    assert!(
        claim(
            &mut Live::default(),
            &mut db,
            r.clone(),
            11,
            |_, _, _| Ok(()),
            |_| panic!()
        )?
        .is_none()
    );
    assert!(
        claim(
            &mut Live::default(),
            &mut db,
            r.clone(),
            11,
            |_, _, _| bail!("no authority"),
            |_| panic!()
        )
        .is_err()
    );
    assert!(attempt(&mut db, send()).is_err());
    assert_eq!(lookup(&db, ID)?.unwrap().request, r);
    assert_eq!(draft(&db, RIG)?, "new");
    Ok(())
}

#[test]
fn upgrade_keeps_native_queue_receipts_without_a_second_copy_in_the_inbox() -> Result<()> {
    use crate::conversations::see::See;
    use window::{ActRequest, SendMode};
    let mut db = Connection::open_in_memory()?;
    crate::versions::through(&db, 14)?;
    insert_conversation(&db, &binding())?;
    db.execute("INSERT INTO codex_imports VALUES(?)", [RIG])?;
    attempt(&mut db, send())?;
    record(
        &mut db,
        ID,
        &binding(),
        Proof::Queue("already-queued".into()),
    )?;
    save(&db, RIG, "next draft")?;

    crate::versions::startup(&mut db)?;
    let replay = ActRequest::Send {
        reply_to: None,
        client: ID.into(),
        text: WORDS.into(),
        mode: SendMode::Later,
    }
    .execute(&See::default(), &mut db, RIG)?;
    assert_eq!(replay["outcome"], "applied");
    let snapshot = &replay["snapshot"];
    assert_eq!(snapshot["draft"], "next draft");
    assert_eq!(snapshot["messages"], json!([]));
    assert_eq!(snapshot["attempts"][0]["queue"], "already-queued");
    assert_eq!(snapshot["attempts"][0]["text"], WORDS);
    Ok(())
}

#[test]
fn receipt_and_read_are_independent() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    attempt(&mut db, send())?;
    let read = ID.parse()?;
    for p in [
        Proof::Queue("q".into()),
        Proof::Miss,
        Proof::Read(read, "i".into()),
        Proof::Queue("q".into()),
        Proof::Miss,
    ] {
        record(&mut db, ID, &binding(), p)?;
    }
    assert!(attempt(&mut db, send())?.is_none());
    let a = lookup(&db, ID)?.unwrap();
    assert_eq!(a.evidence, Evidence::Read(read));
    assert_eq!(a.item.as_deref(), Some("i"));
    assert_eq!(a.queue.as_deref(), Some("q"));
    assert!(a.diagnostic.is_none());
    Ok(())
}

#[test]
fn one_retry_and_no_automatic_resume() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    attempt(&mut db, send())?;
    let mut r = send();
    r.client = RIG.into();
    r.source = Source::Again {
        view: current().view,
        parent: 1,
    };
    assert!(attempt(&mut db, r.clone()).is_err());
    record(&mut db, ID, &binding(), Proof::Miss)?;
    attempt(&mut db, r.clone())?;
    r.client = crate::conversations::uuid()?;
    assert!(attempt(&mut db, r.clone()).is_err());
    r.source = Source::Wake {
        request: None,
        news: None,
    };
    assert!(
        claim(
            &mut Live::default(),
            &mut db,
            r,
            12,
            |_, _, _| Ok(()),
            |_| Ok(Current {
                held: true,
                ..current()
            })
        )
        .is_err()
    );
    Ok(())
}

fn stage(name: &str) {
    if env::var("ACT_KILL").as_deref() == Ok(name) {
        std::fs::write(
            std::path::PathBuf::from(env::var("HOME").unwrap()).join("stage"),
            name,
        )
        .unwrap();
        std::thread::park();
    }
}

#[test]
#[ignore = "only via the disposable lab in experiments/codex/act.py"]
fn private_act() -> Result<()> {
    let home = std::path::PathBuf::from(env::var("HOME")?).canonicalize()?;
    ensure!(
        home.join("act-test").is_file()
            && home.join(".codex").canonicalize()? == home.join("codex"),
        "Not a private lab"
    );
    let b = Binding {
        root: home.join("codex").display().to_string(),
        cwd: home.join("work").display().to_string(),
        thread: env::var("ACT_THREAD")?,
        imported: false,
    };
    let mut db = Connection::open(home.join("act.db"))?;
    if !db.table_exists(None, "attempt")? {
        init(&mut db, &b)?
    }
    let op = env::var("ACT_OP")?;
    let id = env::var("ACT_ID")?;
    let mut c = Current {
        binding: b.clone(),
        running: env::var("ACT_RUNNING").is_ok(),
        ..current()
    };
    c.view.turn = Some(env::var("ACT_TURN")?);
    let mut s = Session::open(b.clone())?;
    let see = See::default();
    match op.as_str() {
        "partial" => ensure!(
            s.observe(&see, &mut db, &[&id, &env::var("ACT_OLDER")?])
                .is_err(),
            "Expected loss on page two"
        ),
        "observe" => {
            s.observe(&see, &mut db, &[&id])?;
        }
        "stop" => s.stop(
            Stop {
                view: c.view.clone(),
            },
            &c,
        )?,
        "remove" => ensure!(
            s.remove(
                &mut db,
                Remove {
                    client: id.clone(),
                    queue: env::var("ACT_QUEUE")?,
                },
            )?,
            "Removal unconfirmed"
        ),
        "allow" | "deny" => approval::trial(s, &mut db, RIG, &c.view, op == "allow")?,
        _ => {
            let r = Send {
                client: id.clone(),
                mode: if op == "later" {
                    Mode::Later
                } else {
                    Mode::Now
                },
                ..send()
            };
            if lookup(&db, &id)?.is_none() {
                // Simulate a different screen and a fresh claim after preparation.
                s.prepare(
                    &r,
                    &mut Current {
                        binding: b.clone(),
                        running: !c.running,
                        ..current()
                    },
                )?;
                c.view.change = env::var("ACT_CHANGE")?.parse()?;
            }
            stage("before-claim");
            let result = claim(
                &mut Live::default(),
                &mut db,
                r,
                1,
                |_, _, _| Ok(()),
                |_| Ok(c),
            )?;
            if let Some(permit) = result {
                stage("after-claim");
                let proof = s.submit(permit);
                if op == "later" {
                    ensure!(
                        matches!(proof, Proof::Receipt(_)),
                        "Missing add receipt: {proof:?}"
                    );
                    stage("receipt");
                }
                record(&mut db, &id, &b, proof)?;
                stage("saved");
            }
        }
    }
    if let Some(a) = lookup(&db, &id)? {
        println!(
            "RESULT {:?} {:?} {:?} {:?}",
            a.evidence, a.queue, a.removal, a.diagnostic
        )
    }
    Ok(())
}

#[test]
fn concurrent_clients_receive_only_one_permit() -> Result<()> {
    let f = tempfile::NamedTempFile::new()?;
    init(&mut Connection::open(f.path())?, &binding())?;
    let start = std::sync::Barrier::new(2);
    let count = std::thread::scope(|scope| {
        let run = || {
            let mut db = Connection::open(f.path()).unwrap();
            start.wait();
            usize::from(attempt(&mut db, send()).unwrap().is_some())
        };
        let other = scope.spawn(run);
        run() + other.join().unwrap()
    });
    assert_eq!(count, 1);
    Ok(())
}

#[test]
fn failed_receipt_save_preserves_words_and_cannot_rearm() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    attempt(&mut db, send())?;
    db.execute_batch("PRAGMA query_only=on")?;
    assert!(record(&mut db, ID, &binding(), Proof::Queue("q".into())).is_err());
    db.execute_batch("PRAGMA query_only=off")?;
    assert!(attempt(&mut db, send())?.is_none());
    let saved = lookup(&db, ID)?.unwrap();
    assert_eq!(saved.request.text, WORDS);
    assert_eq!(saved.evidence, Evidence::Pending);
    assert_eq!(saved.queue, None);
    Ok(())
}

#[test]
fn fresh_typing_follows_the_current_turn() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    let mut fresh = current();
    fresh.view.change += 1;
    fresh.view.turn = Some(ID.into());
    fresh.running = true;
    let Some(p) = claim(
        &mut Live::default(),
        &mut db,
        Send {
            mode: Mode::Now,
            ..send()
        },
        0,
        |_, _, _| Ok(()),
        |_| Ok(fresh),
    )?
    else {
        panic!()
    };
    assert_eq!(p.current.view.turn.as_deref(), Some(ID));
    Ok(())
}

#[test]
fn conflicts_and_failed_scans_cannot_replace_the_original_confirmation() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    attempt(&mut db, send())?;
    for proof in [
        Proof::Receipt("first".into()),
        Proof::Checking("offline".into()),
    ] {
        record(&mut db, ID, &binding(), proof)?;
    }
    let a = lookup(&db, ID)?.unwrap();
    assert_eq!(a.evidence, Evidence::Queued);
    assert_eq!(a.diagnostic.as_deref(), Some("offline"));
    record(
        &mut db,
        ID,
        &binding(),
        Proof::Read(ID.parse()?, "item".into()),
    )?;
    record(&mut db, ID, &binding(), Proof::Queue("second".into()))?;
    let a = lookup(&db, ID)?.unwrap();
    assert_eq!(a.queue.as_deref(), Some("first"));
    assert!(a.confirmed);
    assert_eq!(a.evidence, Evidence::Read(ID.parse()?));
    assert!(a.conflict.is_some());
    Ok(())
}

#[test]
fn resume_after_new_work_is_refused() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    let mut r = send();
    r.source = Source::Resume {
        view: current().view,
    };
    r.mode = Mode::Now;
    r.text = "Continue.".into();
    assert!(
        claim(
            &mut Live::default(),
            &mut db,
            r,
            11,
            |_, _, _| Ok(()),
            |_| Ok(Current {
                running: true,
                resume: Some("Continue."),
                ..current()
            })
        )
        .is_err()
    );
    assert!(lookup(&db, ID)?.is_none());
    Ok(())
}

#[test]
fn only_fresh_queue_evidence_reopens_an_interrupted_removal() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    attempt(&mut db, send())?;
    record(&mut db, ID, &binding(), Proof::Receipt("item".into()))?;
    db.execute("UPDATE attempt SET removal='requested'", [])?;
    record(&mut db, ID, &binding(), Proof::Miss)?;
    assert_eq!(
        lookup(&db, ID)?.unwrap().removal.as_deref(),
        Some("requested")
    );
    record(&mut db, ID, &binding(), Proof::Queue("item".into()))?;
    assert!(lookup(&db, ID)?.unwrap().removal.is_none());
    Ok(())
}

#[test]
fn same_words_only_the_exact_read_item_has_a_sender() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    for expected in ["Window", "Command", "Wake"] {
        let client = crate::conversations::uuid()?;
        attempt(
            &mut db,
            Send {
                client: client.clone(),
                ..send()
            },
        )?;
        // Existing provider entries retain their original attribution.
        if expected != "Window" {
            let source = if expected == "Command" {
                json!({"Agent":{}})
            } else {
                json!({"Wake":{"coordinator":RIG,"deadline":1000}})
            };
            db.execute(
                "UPDATE attempt SET request=json_set(request,'$.source',json(?)) WHERE client=?",
                params![source.to_string(), client],
            )?;
        }
        let user = json!({"turn":ID,"client":client,"item":"a","texts":[WORDS]});
        let mut item = user.clone();
        talk::attribute(&db, RIG, &binding(), &mut item)?;
        assert!(item.get("source").is_none());
        record(
            &mut db,
            &client,
            &binding(),
            Proof::Read(ID.parse()?, "a".into()),
        )?;
        for field in ["item", "turn", "client"] {
            let mut other = user.clone();
            other[field] = json!("unrelated");
            talk::attribute(&db, RIG, &binding(), &mut other)?;
            assert!(other.get("source").is_none());
        }
        talk::attribute(&db, RIG, &binding(), &mut item)?;
        assert_eq!(item["source"], expected);
    }
    Ok(())
}

// Only the provider is absent. Use the same transaction and saved view as an idle wake.
pub(crate) fn wake(
    db: &mut Connection,
    live: &mut Live,
    rig: &str,
    client: &str,
    at: u64,
) -> Result<Option<String>> {
    let Some(wake) = delivery::eligible(db, live, rig)? else {
        return Ok(None);
    };
    let send = Send {
        rig: rig.into(),
        client: client.into(),
        source: Source::Wake {
            request: wake.request.clone(),
            news: None,
        },
        mode: Mode::Later,
        text: String::new(),
        reply_to: None,
    };
    let permit = claim(
        live,
        db,
        send,
        (at * 1000).try_into()?,
        |tx, _, _| {
            ensure!(
                delivery::ready(tx, rig)?.as_ref() == Some(&wake),
                "Wait changed"
            );
            Ok(())
        },
        |tx| Ok(lane::observed(tx, rig)?.current),
    )?
    .context("Reused wake client")?;
    Ok(Some(permit.request.text))
}

pub(crate) enum Outcome {
    Queued,
    Entered(TurnId),
    QueueError,
    Refused,
}

pub(crate) fn outcome(db: &mut Connection, see: &See, client: &str, result: Outcome) -> Result<()> {
    let proof = match result {
        Outcome::Queued => Proof::Receipt(format!("queue-{client}")),
        Outcome::Entered(turn) => Proof::Read(turn, format!("item-{client}")),
        Outcome::Refused => Proof::Refused,
        Outcome::QueueError => Proof::Checking("Queue reply lost".into()),
    };
    let binding = lookup(db, client)?.context("Missing attempt")?.binding;
    see.deciding(|live| {
        record(db, client, &binding, proof)?;
        live.submissions.remove(client);
        Ok(())
    })
}

#[test]
fn promotion_claims_only_the_displayed_waiting_revision_once() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    accept_words(&db, &Live::default(), &send(), 10)?;
    save(&db, RIG, "new draft")?;
    let promote = |text: &str, client: &str| Send {
        client: client.into(),
        mode: Mode::Now,
        text: text.into(),
        source: Source::Promote { request: ID.into() },
        ..send()
    };
    mail::revise(&mut db, RIG, ID, WORDS, "edited")?;
    assert!(attempt(&mut db, promote(WORDS, RIG)).is_err());
    assert!(lookup(&db, RIG)?.is_none());
    assert!(attempt(&mut db, promote("edited", RIG))?.is_some());
    assert!(attempt(&mut db, promote("edited", ID)).is_err());
    assert!(lookup(&db, ID)?.is_none());
    assert_eq!(draft(&db, RIG)?, "new draft");
    Ok(())
}

#[test]
fn claude_can_claim_a_follow_up_once_during_work() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let mut db = Connection::open(dir.path().join("test.db"))?;
    init(&mut db, &binding())?;
    let turn = "019abc00-0000-7000-8000-000000000001";
    db.execute("UPDATE conversations SET provider='claude'", [])?;
    db.execute(
        "INSERT INTO see(rig,turn,phase,started) VALUES(?,?,json_object('Running',null),1)",
        [RIG, turn],
    )?;
    let mut live = Live::checked(&[RIG]);
    accept_words(&db, &live, &send(), 10)?;
    assert!(claim_claude(&mut db, &mut live, RIG)?.is_none());
    let last = delivery::last_waiting(&db, together::number(&db, RIG)?)?.unwrap();
    live.follow_up.insert(RIG.into(), (turn.into(), last));
    let message = claim_claude(&mut db, &mut live, RIG)?.unwrap();
    assert_eq!(message["text"], WORDS);
    assert_eq!(message["personal"], true);
    acknowledge_claude(
        &mut db,
        &mut live,
        RIG,
        &json!({"client":message["client"],"ok":true,"turn":turn}),
    )?;
    assert!(claim_claude(&mut db, &mut live, RIG)?.is_none());
    Ok(())
}
