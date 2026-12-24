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
    let page=reader.read(None,|m,_|if m=="thread/turns/list"{Ok(headers())}else{Ok(json!({"data":[{"turnId":TURN,"item":copy},{"turnId":TURN,"item":row}],"nextCursor":null}))}).unwrap();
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
    if let Ok(anchor) = env::var("RIG_TEST_ANCHOR") {
        let now = std::time::Instant::now();
        let head = source.page(None).unwrap();
        let elapsed = now.elapsed();
        let last = head.turns.last().unwrap();
        let key = last.id.clone();
        let seek = |item: String, forward: bool| {
            source
                .page(Some(&Edge {
                    turn: key.clone(),
                    item: Some(item),
                    around: !forward,
                    forward,
                    ..Edge::default()
                }))
                .unwrap()
        };
        let now = std::time::Instant::now();
        let middle = seek(anchor, false);
        println!("first {:?} around {:?}", elapsed, now.elapsed());
        assert_eq!(last.items.len(), 48);
        assert_eq!(middle.turns[0].items.len(), 49);
        assert!(
            seek(last.items.last().unwrap().id.clone(), true).turns[0]
                .items
                .is_empty()
        );
        return;
    }
    let mut earlier = None;
    loop {
        let page = source.page(earlier.as_ref()).unwrap();
        println!("PAGE {}", json!(page.turns));
        earlier = page.slice.earlier;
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

#[test]
fn seek_by_item_and_update_only_open_steps() {
    let mut edge = Edge {
        turn: TURN.into(),
        item: Some("4000".into()),
        around: true,
        ..Edge::default()
    };
    let mut calls = vec![];
    let mut query = |edge: &Edge, rev: &str| {
        let page = reader()
            .read(Some(edge), |method, p| {
                if method == "thread/turns/list" {
                    let mut h = headers();
                    h["itemsRevision"] = json!(rev);
                    return Ok(h);
                }
                let ids = if method == "thread/items/read" {
                    p["itemIds"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|i| i.as_str().unwrap().parse().unwrap())
                        .collect::<Vec<i32>>()
                } else {
                    let a: i32 = p["cursor"]["itemId"].as_str().unwrap().parse().unwrap();
                    let sign = if p["sortDirection"] == "asc" { 1 } else { -1 };
                    (1..=p["limit"].as_i64().unwrap() as i32)
                        .map(|i| a + sign * i)
                        .collect()
                };
                calls.push(ids.len());
                let items = ids
                    .into_iter()
                    .map(|i| {
                        let mut v = line();
                        v["item"]["id"] = json!(i.to_string());
                        v["item"]["command"] = json!("界".repeat(500));
                        v
                    })
                    .collect::<Vec<_>>();
                Ok(json!({"data":items,"nextCursor":"more"}))
            })
            .unwrap();
        assert!(page.slice.more);
        json!(page.turns)[0]["items"].clone()
    };
    let part = query(&edge, "a");
    assert_eq!(part[0]["id"], "3976");
    assert_eq!(part[48]["id"], "4024");
    assert_eq!(part[24]["label"].as_str().unwrap().chars().count(), 201);
    edge.item = Some("4024".into());
    edge.around = false;
    edge.forward = true;
    edge.open.push("3980".into());
    let delta = query(&edge, "b");
    assert_eq!(delta[0]["id"], "3980");
    assert_eq!(delta[1]["id"], "4025");
    assert_eq!(calls, [24, 24, 1, 48, 1]);
}

#[test]
fn short_turns_cross_header_pages_in_both_directions() -> Result<()> {
    let read = |edge: Option<&Edge>| {
        let mut ids = vec![];
        let slice = slice(
            "chat",
            edge,
            |method, p| {
                if method == "thread/turns/list" {
                    let from = p["cursor"].as_str().unwrap_or("0").parse::<usize>()?;
                    let end = 110.min(from + p["limit"].as_u64().unwrap() as usize);
                    let rows = (from..end)
                        .map(|n| json!({"id":n.to_string()}))
                        .collect::<Vec<_>>();
                    return Ok(json!({"data":rows,"nextCursor":(end<110).then(||end.to_string())}));
                }
                let mut rows = vec![];
                if p["cursor"].is_null() {
                    rows.push(json!({"turnId":p["turnId"],"item":{"id":"one"}}))
                }
                Ok(json!({"data":rows,"nextCursor":null}))
            },
            |header, items, _, _, _| {
                assert_eq!(items.len(), 1);
                ids.push(id(header)?.parse::<usize>()?);
                Ok(())
            },
        )?;
        Ok::<_, anyhow::Error>((ids, slice))
    };
    let mut edge = None;
    let mut all = vec![];
    loop {
        let (part, slice) = read(edge.as_ref())?;
        all.extend(part.into_iter().rev());
        edge = slice.earlier;
        if edge.is_none() {
            break;
        }
    }
    assert_eq!(all, (0..110).collect::<Vec<_>>());
    let (middle, page) = read(Some(&Edge {
        turn: "96".into(),
        item: Some("one".into()),
        around: true,
        ..Edge::default()
    }))?;
    assert_eq!(middle, (85..=107).rev().collect::<Vec<_>>());
    assert!(page.more);
    assert_eq!(read(page.earlier.as_ref())?.0, [109, 108]);
    Ok(())
}

#[test]
fn missing_anchor_resets_but_transport_failure_does_not() {
    let edge = Edge {
        turn: TURN.into(),
        item: Some("gone".into()),
        forward: true,
        open: vec!["open".into()],
        ..Edge::default()
    };
    for missing in [false, true] {
        let result = reader().read(Some(&edge), |method, _| {
            if method == "thread/turns/list" {
                return Ok(headers());
            }
            assert_eq!(method, "thread/items/list");
            if missing {
                return Err(super::super::super::MissingAnchor.into());
            }
            anyhow::bail!("Disconnected")
        });
        if missing {
            assert!(result.unwrap().slice.reset)
        } else {
            assert!(result.is_err())
        }
    }
}
