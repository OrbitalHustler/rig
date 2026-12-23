use super::*;
use rig_rules::{Rows, State};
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
    let threads: BTreeSet<_> = env::var("RIG_TEST_THREADS")
        .unwrap()
        .split(',')
        .map(str::to_owned)
        .collect();
    let mut rows = BTreeMap::<String, Rows>::new();
    listen(
        &root,
        &threads,
        |pid, start| println!("PEER {pid} {start}"),
        |t, input| {
            let row = rows.entry(t.to_owned()).or_default();
            row.decide(input, now());
            let v = row.view(now());
            let state = match v.state {
                State::NoTurns => "empty".to_owned(),
                State::Working(work) => format!("{work:?}"),
                State::NeedsYou(need) => format!("{need:?}"),
                State::Finished(a) | State::CutOff(a) => format!("{:?}", a.reason),
                State::Done { .. } => "done".to_owned(),
            };
            println!(
                "SNAP {}",
                json!({"thread":t,"id":row.latest.turn.map(|t|t.id.to_string()),"state":state,"goal":v.goal.map(|g|format!("{g:?}")),"watch":format!("{:?}",v.watch),"resume":v.resume_all()})
            );
        },
        || false,
    );
}

#[test]
fn read_only_flags_apply_only_to_a_running_turn() {
    let metadata = json!({"thread":{"id":"t","status":{"type":"active","activeFlags":["waitingOnUserInput"]}}});
    let mut history = json!({"data":[{"id":"019abc00-0000-7000-8000-000000000001","status":"inProgress","completedAt":null}]});
    let snapshot =
        facts::snapshot("t", metadata.clone(), history.clone(), json!({"goal":null})).unwrap();
    assert_eq!(
        snapshot.turn.unwrap().phase,
        rig_rules::Phase::Running(Some(rig_rules::Need::Answer))
    );
    history["data"][0]["status"] = json!("interrupted");
    let snapshot =
        facts::snapshot("t", metadata.clone(), history.clone(), json!({"goal":null})).unwrap();
    assert_eq!(snapshot.turn.unwrap().phase, rig_rules::Phase::Abandoned);
    history["data"][0]["id"] = json!("019abc00-0000-4000-8000-000000000001");
    assert!(facts::snapshot("t", metadata, history, json!({"goal":null})).is_err());
}
