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
    let mut rows = Vec::new();
    let now = 1_798_000_000;
    for (i, line) in chats.lines().enumerate() {
        let [pilot, state, count, nodes, name]: [&str; 5] =
            line.split('|').collect::<Vec<_>>().try_into().unwrap();
        let id = i as Id + 1;
        let turn = TurnId::from_u128(id.into());
        let phase = match state {
            "cut" => Phase::Abandoned,
            "working" => Phase::Running(None),
            "approval" => Phase::Running(Some(Need::Permission)),
            "waiting" | "done" | "returned" | "yours" => Phase::Completed(now - 1),
            _ => panic!("unknown example"),
        };
        let r = Rows {
            watch: Watch::Current,
            latest: Some(Snapshot {
                turn: Some(Turn { id: turn, phase }),
                goal: None,
            }),
            done: (state == "done").then_some((turn, now)),
            ..Rows::default()
        };
        let questions: usize = count.parse().unwrap();
        let mut row = r
            .dashboard(
                id,
                now,
                Details {
                    pilot: (pilot != "0").then(|| pilot.parse().unwrap()),
                    reported: state == "returned",
                    personal: (questions > 0).then_some(Status::Answer),
                    last_activity: (questions > 0).then_some(now),
                    waiting_for: (state == "waiting").then(|| {
                        // The packing chain watches the next worker. Other waits use a timer.
                        if (56..63).contains(&id) {
                            vec![(id + 1).to_string()]
                        } else {
                            vec![]
                        }
                    }),
                    name: name.into(),
                    history: 1,
                    started: Some(now - 60 * id),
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
                },
            )
            .unwrap();
        row.questions = questions;
        row.mail = vec![Status::Answer; questions.saturating_sub(1)];
        rows.push(row);
    }
    // Only the synthetic node preview needs this inherited location.
    let mut people = vec![];
    for row in &rows {
        if matches!(row.section, Placement::Done | Placement::Member) {
            continue;
        }
        let mut owner = row;
        while owner.nodes.is_empty() {
            let Some(pilot) = &owner.pilot else { break };
            owner = &rows[pilot.parse::<usize>().unwrap() - 1];
        }
        if owner.id != row.id && !ATTENTION.contains(&row.section) {
            continue;
        }
        people.push(Person {
            id: row.id.clone(),
            name: row.name.clone(),
            agent: Agent::Codex,
            section: row.section,
            activity: row.activity,
            reason: row.reason,
            questions: row.questions,
            nodes: owner
                .nodes
                .iter()
                .map(|path| path.last().unwrap().id.clone())
                .collect(),
        });
    }
    people.sort_by_key(|p| URGENCY.iter().position(|s| *s == p.section));
    (Nodes { tree, people }, rows)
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
