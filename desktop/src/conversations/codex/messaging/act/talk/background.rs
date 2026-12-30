// Only Codex's thread inventory establishes liveness. A saved command can
// outlive its process, and a terminal can outlive the turn that created it.
use super::*;
use adapter::Session;
use std::collections::HashSet;

fn inventory(mut fetch: impl FnMut(Value) -> Result<Value>) -> Result<Vec<Value>> {
    let mut cursor = Value::Null;
    let mut seen = HashSet::new();
    let mut rows = vec![];
    for _ in 0..32 {
        let page = fetch(json!({"cursor":cursor,"limit":100}))?;
        for entry in page["data"].as_array().context("Missing terminals")? {
            let field = |name: &str| {
                entry[name]
                    .as_str()
                    .filter(|s| !s.is_empty())
                    .context("Invalid terminal")
            };
            let process = field("processId")?;
            ensure!(seen.insert(process.to_owned()), "Duplicate process");
            rows.push(
                json!({"process":process,"item":field("itemId")?,"command":field("command")?}),
            );
        }
        match page.get("nextCursor") {
            Some(Value::Null) => return Ok(rows),
            Some(Value::String(s)) if !s.is_empty() => cursor = json!(s),
            _ => bail!("Invalid terminal cursor"),
        }
    }
    bail!("Incomplete terminal list")
}

pub(super) fn list(s: &mut Session) -> Result<Value> {
    let rows = inventory(|params| s.call("thread/backgroundTerminals/list", params))?;
    Ok(json!({"thread":s.binding.thread,"rows":rows}))
}

pub(super) fn stop(s: &mut Session, item: &str, process: &str) -> Result<Value> {
    terminate(item, process, |method, params| s.call(method, params))
}

fn terminate(
    item: &str,
    process: &str,
    mut call: impl FnMut(&str, Value) -> Result<Value>,
) -> Result<Value> {
    let rows = inventory(|params| call("thread/backgroundTerminals/list", params))?;
    ensure!(
        rows.iter()
            .any(|r| r["item"] == item && r["process"] == process),
        "Terminal changed"
    );
    let reply = call(
        "thread/backgroundTerminals/terminate",
        json!({"processId":process}),
    )?;
    Ok(json!(reply["terminated"] == true))
}

fn source(entry: &Value, item: &str, turn: Option<&str>) -> Option<Value> {
    let id = entry["turnId"].as_str()?;
    let cmd = &entry["item"];
    if id.is_empty()
        || turn.is_some_and(|t| t != id)
        || cmd["id"] != item
        || cmd["type"] != "commandExecution"
    {
        return None;
    }
    let output = cmd["aggregatedOutput"].as_str().map(|text| {
        let start = text.ceil_char_boundary(text.len().saturating_sub(32768));
        if start == 0 {
            text.to_owned()
        } else {
            format!("…\n{}", &text[start..])
        }
    });
    let started = entry["startedAtMs"]
        .as_u64()
        .or_else(|| cmd["startedAtMs"].as_u64());
    Some(json!({"turn":id,"output":output,"started":started}))
}

pub(super) fn output(s: &mut Session, item: &str, turn: Option<String>) -> Result<Value> {
    if let Some(turn) = turn {
        let page = s.call(
            "thread/items/read",
            json!({"turnId":turn,"itemIds":[item],"deferImages":true}),
        )?;
        let [entry] = page["data"]
            .as_array()
            .context("Missing output")?
            .as_slice()
        else {
            bail!("Ambiguous output")
        };
        return source(entry, item, Some(&turn)).context("Wrong output");
    }
    // The terminal list has no turn ID. Bound discovery outside loaded history.
    let mut cursor = Value::Null;
    for _ in 0..4 {
        let page = s.call(
            "thread/items/list",
            json!({"sortDirection":"desc","cursor":cursor,"limit":50,"deferImages":true}),
        )?;
        if let Some(found) = page["data"]
            .as_array()
            .context("Missing items")?
            .iter()
            .find_map(|e| source(e, item, None))
        {
            return Ok(found);
        }
        cursor = page["nextCursor"].clone();
        if !cursor.is_string() {
            break;
        }
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn background_inventory_requires_complete_unique_pages() {
        let row = json!({"itemId":"i","processId":"p","command":"cargo test"});
        let rows = inventory(|q| {
            Ok(if q["cursor"].is_null() {
                json!({"data":[row],"nextCursor":"more"})
            } else {
                assert_eq!(q["cursor"], "more");
                json!({"data":[],"nextCursor":null})
            })
        })
        .unwrap();
        assert_eq!(
            rows,
            vec![json!({"item":"i","process":"p","command":"cargo test"})]
        );
        assert!(inventory(|_| Ok(json!({"data":[]}))).is_err());
        assert!(inventory(|_| Ok(json!({"data":[row,row],"nextCursor":null}))).is_err());
    }
    #[test]
    fn background_stop_rechecks_item_before_terminating_one_process() {
        let mut stops = 0;
        let mut call = |method: &str, q: Value| match method {
            "thread/backgroundTerminals/list" => Ok(
                json!({"data":[{"itemId":"new","processId":"p","command":"cmd"}],"nextCursor":null}),
            ),
            "thread/backgroundTerminals/terminate" => {
                assert_eq!(q, json!({"processId":"p"}));
                stops += 1;
                Ok(json!({"terminated":true}))
            }
            _ => panic!("unexpected method"),
        };
        assert!(terminate("old", "p", &mut call).is_err());
        assert!(terminate("new", "gone", &mut call).is_err());
        assert_eq!(terminate("new", "p", &mut call).unwrap(), true);
        assert_eq!(stops, 1);
    }
    #[test]
    fn background_output_is_exact_and_bounded() {
        let entry = json!({"turnId":"t","item":{"id":"i","type":"commandExecution","aggregatedOutput":"€".repeat(20000)}});
        assert!(source(&entry, "i", Some("wrong")).is_none());
        assert!(source(&entry, "wrong", None).is_none());
        let result = source(&entry, "i", None).unwrap();
        assert!(result["output"].as_str().unwrap().len() <= 32772);
    }
}
