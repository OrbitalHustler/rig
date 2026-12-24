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
        text: WORDS.into(),
        mode: Mode::Later,
    }
}

fn attempt(db: &mut Connection, r: Send) -> Result<Claim> {
    claim(db, r, 10, |_, _| Ok(()), |_| Ok(current()))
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
    let Claim::New(batch) = attempt(
        &mut db,
        Send {
            source: Source::Wake { request: None },
            text: String::new(),
            ..send()
        },
    )?
    else {
        panic!("expected a new report")
    };
    assert_eq!(batch.request.text.matches(&words).count(), 48);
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
    assert!(matches!(attempt(&mut db, r.clone())?, Claim::New(_)));
    assert_eq!(draft(&db, RIG)?, "");
    save(&db, RIG, "new")?;
    assert!(matches!(
        claim(&mut db, r.clone(), 11, |_, _| Ok(()), |_| panic!())?,
        Claim::Replay(_)
    ));
    assert!(
        claim(
            &mut db,
            r.clone(),
            11,
            |_, _| bail!("no authority"),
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
    let Claim::Replay(a) = attempt(&mut db, send())? else {
        panic!()
    };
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
    r.source = Source::Agent {};
    assert!(
        claim(
            &mut db,
            r,
            12,
            |_, _| Ok(()),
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
    match op.as_str() {
        "partial" => ensure!(
            s.observe(&mut db, &[&id]).is_err(),
            "Expected loss on page two"
        ),
        "observe" => {
            s.observe(&mut db, &[&id])?;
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
            let result = claim(&mut db, r, 1, |_, _| Ok(()), |_| Ok(c))?;
            if let Claim::New(permit) = result {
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
            usize::from(matches!(attempt(&mut db, send()).unwrap(), Claim::New(_)))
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
    let Claim::Replay(saved) = attempt(&mut db, send())? else {
        panic!()
    };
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
    let Claim::New(p) = claim(
        &mut db,
        Send {
            mode: Mode::Now,
            ..send()
        },
        0,
        |_, _| Ok(()),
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
            &mut db,
            r,
            11,
            |_, _| Ok(()),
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
fn replay_of_a_command_has_its_own_receipt_and_keeps_the_window_draft() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    let mut r = send();
    r.source = Source::Agent {};
    attempt(&mut db, r.clone())?;
    let newer = crate::conversations::uuid()?;
    r.client = newer.clone();
    attempt(&mut db, r.clone())?;
    record(&mut db, ID, &binding(), Proof::Miss)?;
    record(&mut db, &newer, &binding(), Proof::Queue("new".into()))?;
    assert!(lookup(&db, &newer)?.unwrap().receipt().is_none());
    record(
        &mut db,
        ID,
        &binding(),
        Proof::Read(ID.parse()?, "late".into()),
    )?;
    record(
        &mut db,
        &newer,
        &binding(),
        Proof::Read(RIG.parse()?, "next".into()),
    )?;
    let Claim::Replay(saved) = attempt(&mut db, r)? else {
        panic!()
    };
    assert!(saved.receipt().is_none());
    assert_eq!(draft(&db, RIG)?, WORDS);
    Ok(())
}

#[test]
fn same_words_only_the_exact_read_item_has_a_sender() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    init(&mut db, &binding())?;
    for (source, expected) in [
        (Source::Window, "Window"),
        (Source::Agent {}, "Command"),
        (Source::Agent {}, "Wake"),
    ] {
        let client = crate::conversations::uuid()?;
        attempt(
            &mut db,
            Send {
                client: client.clone(),
                source,
                ..send()
            },
        )?;
        if expected == "Wake" {
            // An existing receipt must still identify its sender after the switch.
            db.execute(
                "UPDATE attempt SET request=json_set(request,'$.source',json(?)) WHERE client=?",
                params![
                    json!({"Wake":{"coordinator":RIG,"deadline":1000}}).to_string(),
                    client
                ],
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
