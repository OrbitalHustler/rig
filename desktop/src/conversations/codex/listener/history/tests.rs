use super::*;
use std::env;

fn reader() -> Reader<'static> {
    Reader {
        root: "",
        thread: "fixture",
        known: &|_, _, _| None,
    }
}
const TURN: &str = "01a2a5cc-3724-7e01-97fa-7298fb010e88";
fn headers() -> Value {
    json!({"itemsRevision":"one","data":[{"id":TURN,"status":"completed","completedAt":3}],"nextCursor":null})
}
fn line() -> Value {
    json!({"turnId":TURN,"item":{"type":"commandExecution","command":"cat log | sort","commandActions":[{"type":"read"},{"type":"unknown"}],"status":"completed","id":"a","aggregatedOutput":"only on request"}})
}
#[test]
fn output_is_scoped_and_not_in_a_page() {
    let mut item = line();
    item["item"]["cwd"] = json!("/work");
    let page = reader()
        .read(None, |method, p| {
            if method == "thread/turns/list" {
                assert_eq!(p["itemsView"], "notLoaded");
                return Ok(headers());
            }
            assert_eq!(p["deferOutput"]["commandExecution"], true);
            Ok(json!({"data":[item],"nextCursor":null}))
        })
        .unwrap();
    assert_eq!(page.folders[0].turn, TURN);
    assert_eq!(page.folders[0].dirs, HashSet::from(["/work".to_owned()]));
    let saved = json!(page.turns);
    assert!(!saved.to_string().contains("only on request"));
    assert_eq!(saved[0]["items"][0]["action"], "command");
    let reply = json!({"data":[item]});
    assert!(detail(&reply, TURN, "b").is_err());
    assert!(detail(&reply, "else", "a").is_err());
    assert!(detail(&json!({"data":[item,item]}), TURN, "a").is_err());
    assert!(
        json!(detail(&reply, TURN, "a").unwrap())
            .to_string()
            .contains("only on request")
    );
}
#[test]
fn unfinished_read_never_returns_a_short_page() {
    for failure in ["lost", "changed", "repeat", "wrong"] {
        let mut i = 0;
        let result = reader().read(None, |_, _| {
            i += 1;
            match i {
                1 => Ok(headers()),
                2 if failure == "wrong" => {
                    Ok(json!({"data":[{"turnId":"other"}],"nextCursor":null}))
                }
                2 => Ok(json!({"data":[line()],"nextCursor":"more"})),
                3 if failure == "lost" => anyhow::bail!("offline"),
                3 if failure == "repeat" => Ok(json!({"data":[],"nextCursor":"more"})),
                3 => Ok(json!({"data":[],"nextCursor":null})),
                _ => {
                    let mut h = headers();
                    h["itemsRevision"] = json!("two");
                    Ok(h)
                }
            }
        });
        assert!(result.is_err(), "{failure}");
    }
}
#[test]
fn voices_use_only_the_recorded_identity() {
    let row = json!({"type":"userMessage","id":"m","content":[{"type":"text","text":"From Guide pilot"},{"type":"image","url":"https://invalid.example/"},{"type":"skill","name":"map"},{"type":"mention","name":"paper"}]});
    let reader = Reader {
        known: &|thread, t, i| {
            (thread == "fixture" && t == TURN && i == "m")
                .then(|| Attribution::From(Person { id: "7".into() }))
        },
        ..reader()
    };
    let mut copy = row.clone();
    copy["id"] = json!("copy");
    let page=reader.read(None,|m,_|if m=="thread/turns/list"{Ok(headers())}else{Ok(json!({"data":[{"turnId":TURN,"item":row},{"turnId":TURN,"item":copy}],"nextCursor":null}))}).unwrap();
    let items = &json!(page.turns)[0]["items"];
    assert_eq!(items[0]["from"]["id"], "7");
    assert_eq!(items[1]["from"], "user");
    assert_eq!(items[0]["parts"][2]["text"], "map");
    assert!(!items.to_string().contains("invalid.example"));
}
#[test]
fn no_hidden_reasoning_or_live_work_after_cut() {
    let v = json!({"type":"reasoning","summary":["Finding the map"],"content":["not for display"]});
    assert_eq!(
        json!(project::detail(&v).unwrap()),
        json!([{"kind":"text","text":"Finding the map"}])
    );
    let mut command = line();
    command["item"]["status"] = json!("inProgress");
    assert_eq!(
        json!(project::body(&command["item"], None, false).unwrap())["state"],
        "interrupted"
    );
}

#[test]
#[ignore = "private Codex only, run via rules/history.py"]
fn private_history() {
    let root = env::var("RIG_TEST_HOME").unwrap();
    assert_eq!(
        std::fs::canonicalize(&root).unwrap(),
        std::fs::canonicalize(env::var("HOME").unwrap())
            .unwrap()
            .join("codex")
    );
    let thread = env::var("RIG_TEST_THREAD").unwrap();
    let source = Reader {
        root: &root,
        thread: &thread,
        ..reader()
    };
    let mut earlier = None;
    loop {
        let page = source.page(earlier.as_ref()).unwrap();
        println!("PAGE {}", json!(page.turns));
        earlier = page.earlier;
        if earlier.is_none() {
            break;
        }
    }
    for (turn, item) in
        serde_json::from_str::<Vec<(String, String)>>(&env::var("RIG_TEST_DETAILS").unwrap())
            .unwrap()
    {
        println!("DETAIL {}", json!(source.detail(&turn, &item).unwrap()));
    }
}

#[test]
fn command_detail_distinguishes_missing_from_empty() {
    let mut reply = json!({"data":[line()]});
    reply["data"][0]["item"]["cwd"] = json!("/work");
    let read = |r: &Value| detail(r, TURN, "a");
    reply["data"][0]["item"]
        .as_object_mut()
        .unwrap()
        .remove("aggregatedOutput");
    assert!(read(&reply).is_err());
    reply["data"][0]["item"]["aggregatedOutput"] = json!({"invented":"text"});
    assert!(read(&reply).is_err());
    for value in [json!(null), json!(""), json!("value")] {
        reply["data"][0]["item"]["aggregatedOutput"] = value.clone();
        let parts = read(&reply).unwrap();
        assert_eq!(
            json!(parts)[0]["text"],
            value
                .as_str()
                .filter(|s| !s.is_empty())
                .unwrap_or("No output")
        );
    }
    for flag in [json!("false"), json!(true), json!(null)] {
        reply["data"][0]["outputDeferred"] = flag;
        assert!(read(&reply).is_err());
    }
    reply["data"][0]["outputDeferred"] = json!(false);
    assert!(read(&reply).is_ok());
}

#[test]
fn summary_marks_missing_turns_and_numbers_only_supplied_sources() -> Result<()> {
    let huge = json!({"messages":[{"user":"Cabinet plans"},{"agent":"本".repeat(50000)}]});
    let last = (
        ("latest".to_string(), 2),
        json!({"messages":[{"user":"Continue."},{"agent":"Done"}]}),
    );
    let (input, sources) = bounded(
        json!({}),
        vec![(("earlier".into(), 1), huge.clone()), last],
        false,
        true,
    )?;
    assert_eq!(input["partial"], true);
    assert_eq!(input["topicOnly"], "Cabinet plans");
    assert_eq!(input["turns"][0]["turn"], 1);
    assert_eq!(sources, vec![("latest".to_string(), 2)]);
    let (input, _) = bounded(json!({}), vec![(("big".into(), 1), huge)], false, true)?;
    assert_eq!(input["partial"], true);
    assert_eq!(input["topicOnly"], "Cabinet plans");
    assert!(input.to_string().len() < 128 * 1024);
    assert!(messages(vec![line()]).is_empty());
    Ok(())
}
