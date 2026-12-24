use super::*;
use rig_rules::{Input, Rows, State};
use std::env;

#[test]
#[ignore = "run via rules/prove.py with a private Codex"]
fn private_listener() {
    let root = env::var("RIG_TEST_HOME").unwrap();
    assert_eq!(
        std::fs::canonicalize(&root).unwrap(),
        std::fs::canonicalize(env::var("HOME").unwrap())
            .unwrap()
            .join("codex")
    );
    let mut listener = Listener::default();
    for t in env::var("RIG_TEST_THREADS").unwrap().split(',') {
        listener.add(Target {
            thread: t.into(),
            key: t.into(),
            cwd: env::current_dir().unwrap().to_str().unwrap().into(),
            imported: false,
        });
    }
    let mut rows = BTreeMap::<String, (Rows, Option<TurnLine>)>::new();
    let mut peer = None;
    loop {
        listener.poll(&root, |target, update| {
            let t = &target.thread;
            // Both observers compare the same already-enrolled conversations.
            let (row, last) = rows.entry(t.to_owned()).or_insert_with(|| {
                let mut row = Rows::default();
                row.decide(Input::Read(rig_rules::Snapshot::default()), now());
                (row, None)
            });
            row.watch = update.watch(row.watch);
            if let Update::Read(read) = update {
                row.decide(Input::Read(read.snapshot), now());
                *last = read.line;
            }
            let v = row.view(now());
            let state = match v.state {
                State::Settled => "settled".to_owned(),
                State::NoTurns => "empty".to_owned(),
                State::Working(work) => format!("{work:?}"),
                State::NeedsYou(need) => format!("{need:?}"),
                State::Finished(a) | State::CutOff(a) => format!("{:?}", a.reason),
                State::Done { .. } => "done".to_owned(),
            };
            println!(
                "SNAP {}",
                json!({"line":last,"thread":t,"id":row.latest().turn.map(|t|t.id.to_string()),"state":state,"goal":v.goal.map(|g|format!("{g:?}")),"watch":format!("{:?}",v.watch),"resume":v.resume_all()})
            );
        });
        if let Some(session) = &listener.session
            && peer.as_ref() != Some(&session.client.daemon)
        {
            let daemon = &session.client.daemon;
            println!("PEER {} {}", daemon.pid, daemon.start);
            peer = Some(daemon.clone());
        }
    }
}

#[test]
fn read_only_flags_apply_only_to_a_running_turn() {
    let metadata = json!({"thread":{"id":"t","status":{"type":"active","activeFlags":["waitingOnUserInput"]}}});
    let mut history = json!({"data":[{"id":"019abc00-0000-7000-8000-000000000001","status":"inProgress","completedAt":null}]});
    let (snapshot, _) =
        facts::snapshot("t", metadata.clone(), history.clone(), json!({"goal":null})).unwrap();
    assert_eq!(
        snapshot.turn.unwrap().phase,
        rig_rules::Phase::Running(Some(rig_rules::Need::Answer))
    );
    history["data"][0]["status"] = json!("interrupted");
    let (snapshot, _) =
        facts::snapshot("t", metadata.clone(), history.clone(), json!({"goal":null})).unwrap();
    assert_eq!(snapshot.turn.unwrap().phase, rig_rules::Phase::Abandoned);
    history["data"][0]["id"] = json!("019abc00-0000-4000-8000-000000000001");
    assert!(facts::snapshot("t", metadata, history, json!({"goal":null})).is_err());
}

#[test]
fn the_same_turn_switches_from_its_first_task_to_its_last_reply() {
    let read = |status: &str, items: Value| {
        let metadata = json!({"thread":{"id":"t","status":{"type":"idle"}}});
        let history = json!({"data":[{"id":"019abc00-0000-7000-8000-000000000001","status":status,"completedAt":12,"items":items}]});
        facts::snapshot("t", metadata, history, json!({"goal":null}))
            .unwrap()
            .1
    };
    let items = json!([{"type":"agentMessage","text":"early"},{"type":"agentMessage","text":"final"},{"type":"userMessage","content":[{"type":"text","text":"  \nFirst line\nSecond line"}]}, {"type":"userMessage","content":[{"type":"text","text":"later"}]}]);
    assert_eq!(
        read("inProgress", items.clone()),
        Some(TurnLine::Task("First line".into()))
    );
    assert_eq!(
        read("completed", items),
        Some(TurnLine::Reply("final".into()))
    );
    assert_eq!(read("inProgress", json!([])), None);
    let long = json!([{"type":"userMessage","content":[{"type":"text","text":"é".repeat(4000)}]}]);
    assert_eq!(
        read("inProgress", long),
        Some(TurnLine::Task(format!("{}…", "é".repeat(159))))
    );
    assert_eq!(
        read(
            "interrupted",
            json!([{"type":"userMessage","text":"prompt"}])
        ),
        None
    );
}
