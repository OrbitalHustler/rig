use rig_rules::{dashboard::*, team::*, *};
use ts_rs::TS;

// Synthetic "Try: a lot" from the mockup. One-based positions in each list.
// parent|tasks|title, then pilot|state|questions|node IDs|name.
const MANY: &str = include_str!("many.txt");
fn scene(input: &str) -> (Nodes, Vec<Conversation>) {
    let (pages, chats) = input.split_once("\n\n").unwrap();
    let tree: Vec<_> = pages
        .lines()
        .enumerate()
        .map(|(i, line)| {
            let [parent, tasks, name]: [&str; 3] =
                line.split('|').collect::<Vec<_>>().try_into().unwrap();
            Node {
                id: (i + 1).to_string(),
                name: name.into(),
                parent: (parent != "0").then(|| parent.into()),
                tasks: tasks.parse().unwrap(),
            }
        })
        .collect();
    let mut t = Team::default();
    let mut details = std::collections::BTreeMap::new();
    let mut done = vec![];
    let now = 1_798_000_000;
    for (i, line) in chats.lines().enumerate() {
        let [pilot, state, count, nodes, name]: [&str; 5] =
            line.split('|').collect::<Vec<_>>().try_into().unwrap();
        let id = i as Id + 1;
        let turn = TurnId::from_u128(id.into());
        let chat = t.chats.entry(id).or_default();
        chat.pilot = (pilot != "0").then(|| pilot.parse().unwrap());
        chat.see.watch = Watch::Current;
        let phase = match state {
            "cut" => Phase::Abandoned,
            "working" => Phase::Running(None),
            "approval" => Phase::Running(Some(Need::Permission)),
            "waiting" => {
                chat.wait = Some((
                    turn,
                    Wait {
                        until: Some(now + 3600),
                        ..Wait::default()
                    },
                ));
                Phase::Completed(now - 1)
            }
            "done" => {
                done.push((id, turn));
                Phase::Completed(now - 1)
            }
            "returned" | "yours" => Phase::Completed(now - 1),
            _ => panic!("unknown example"),
        };
        chat.see.latest.get_or_insert_default().turn = Some(Turn { id: turn, phase });
        for j in 0..count.parse::<u64>().unwrap() {
            t.ask(
                id,
                100 * id + j,
                Question {
                    text: format!("Question {j}"),
                    why: None,
                    choices: vec![],
                },
                now,
            )
            .unwrap();
        }
        details.insert(id, (name, nodes));
    }
    // The packing chain waits on its next worker. Other sleeps use the timer.
    for i in 56..63 {
        if let Some((_, wait)) = t.chats.get_mut(&i).and_then(|c| c.wait.as_mut()) {
            wait.targets.insert(i + 1, None);
        }
    }
    t.settle(now);
    for (id, turn) in done {
        t.decide(Event::Observe(id, Input::Done(turn)), now)
            .unwrap();
    }
    let describe = |i| {
        let (name, nodes) = details[&i];
        Details {
            name: name.into(),
            history: 1,
            started: Some(now - 60 * i),
            nodes: nodes
                .split_terminator(',')
                .map(|n| {
                    let mut path = vec![];
                    let mut id = Some(n);
                    while let Some(s) = id {
                        let node = &tree[s.parse::<usize>().unwrap() - 1];
                        path.push(NodeRef {
                            id: node.id.clone(),
                            name: node.name.clone(),
                        });
                        id = node.parent.as_deref();
                    }
                    path.reverse();
                    path
                })
                .collect(),
            ..Details::default()
        }
    };
    let rows = t.dashboard(now, describe);
    (
        t.nodes(
            tree.iter()
                .map(|n| Node {
                    id: n.id.clone(),
                    name: n.name.clone(),
                    parent: n.parent.clone(),
                    tasks: n.tasks,
                })
                .collect(),
            now,
            describe,
        ),
        rows,
    )
}

#[test]
fn busy_tree() {
    let (nodes, _) = scene(MANY);
    assert_eq!(nodes.tree.len(), 63);
    let person = |name: &str| nodes.people.iter().find(|p| p.name == name).unwrap();
    assert_eq!(person("Move pilot").questions, 10);
    assert_eq!(person("Move pilot").activity, Activity::Working);
    assert_eq!(person("Guide pilot").activity, Activity::Asleep);
    assert_eq!(person("Guide pilot").questions, 2);
    assert_eq!(person("Guide pilot").section, Placement::YourTurn);
    assert_eq!(person("Migration tests").activity, Activity::Waiting);
    assert_eq!(person("Migration tests").nodes, ["8"]);
    assert_eq!(person("Address change").nodes.len(), 6);
    assert!(person("Goal check").nodes.is_empty());
    assert_eq!(person("Quick open resize fix").section, Placement::YourTurn);
    assert!(!nodes.people.iter().any(|p| matches!(
        p.name.as_str(),
        "Trip planning" | "Movers search" | "Conversation view mockups"
    )));
    assert!(
        nodes
            .people
            .iter()
            .map(|p| URGENCY.iter().position(|s| *s == p.section).unwrap())
            .is_sorted()
    );
}

#[test]
fn generated_nodes() {
    let mut file = String::from(
        "// biome-ignore-all format: Generated by rules/tests/nodes.rs\nimport type { Activity, Agent, Conversation, Placement, Status } from '../dashboard/generated';\n",
    );
    for decl in [Node::decl(), Person::decl(), Nodes::decl()] {
        file += &format!("export {decl}\n");
    }
    let (nodes, rows) = scene(MANY);
    file += "export const many: Nodes = {tree:[\n";
    for node in nodes.tree {
        file += &format!("{},\n", serde_json::to_string(&node).unwrap());
    }
    file += "],people:[\n";
    for person in nodes.people {
        file += &format!("{},\n", serde_json::to_string(&person).unwrap());
    }
    file += "]};\n";
    file += "export const manyRows: Conversation[] = [\n";
    for row in rows {
        file += &format!("{},\n", serde_json::to_string(&row).unwrap());
    }
    file += "];\n";
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../desktop/nodes/generated.ts");
    if std::env::var_os("RIG_UPDATE_DASHBOARD").is_some() {
        #[expect(
            clippy::disallowed_methods,
            reason = "Opt-in preview fixture generator"
        )]
        std::fs::write(path, file).unwrap();
    } else {
        assert_eq!(include_str!("../../desktop/nodes/generated.ts"), file);
    }
}

#[test]
fn an_interrupted_worker_inherits_its_pilots_node_before_quiet_work() {
    let (nodes, _) = scene(
        "0|0|Root\n\n0|working|0|1|Pilot\n1|cut|0||Worker\n0|yours|0|1|First\n0|yours|0|1|Second\n0|yours|0|1|Third\n0|yours|0|1|Fourth",
    );
    let order: Vec<_> = nodes.people.iter().map(|p| p.name.as_str()).collect();
    assert_eq!(
        order,
        ["First", "Second", "Third", "Fourth", "Worker", "Pilot"]
    );
    let worker = &nodes.people[4];
    assert_eq!(worker.section, Placement::Interrupted);
    assert!(ATTENTION.contains(&worker.section));
    assert_eq!(worker.nodes, ["1"]);
}
