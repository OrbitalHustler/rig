use super::{
    Live,
    record::{Record, SOURCE, Selection},
};
use crate::conversations::codex::act::window;
use crate::{conversations::codex::listener::TurnLine, pages::read_outline};
use anyhow::Result;
use rig_rules::{
    Section, Time, Watch,
    dashboard::{Action, Dashboard, Details, Line, Named, NodeRef},
};
use rusqlite::Transaction;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    #[serde(flatten)]
    dashboard: Dashboard,
    checked_ids: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    issues: Vec<window::DeliveryIssue>,
    put_away_undo: Vec<Selection>,
}

impl From<TurnLine> for Line {
    fn from(value: TurnLine) -> Self {
        match value {
            TurnLine::Reply(text) => Line::Reply { text },
            TurnLine::Task(text) => Line::Task {
                text,
                asked_by: None,
            },
            TurnLine::Goal(text) => Line::Goal { text },
        }
    }
}

pub(super) fn dashboard(
    tx: &Transaction<'_>,
    live: &Live,
    now: Time,
) -> Result<(Value, Option<Time>)> {
    let tree = read_outline(tx, None, None)?;
    let order: HashMap<_, _> = tree
        .pages
        .iter()
        .enumerate()
        .map(|(i, p)| (p.id, i))
        .collect();
    let path = |mut i: usize| {
        let mut nodes = Vec::new();
        loop {
            let node = &tree.pages[i];
            nodes.push(NodeRef {
                id: node.id.to_string(),
                name: if node.title.is_empty() {
                    "Untitled".into()
                } else {
                    node.title.clone()
                },
            });
            let Some(parent) = node.parent else { break };
            i = order[&parent];
        }
        nodes.reverse();
        nodes
    };
    let mut links = HashMap::<String, Vec<usize>>::new();
    let mut query = tx.prepare("SELECT rig,node FROM links")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let indices = links.entry(r.get(0)?).or_default();
        if let Some(&i) = order.get(&r.get::<_, i64>(1)?) {
            indices.push(i)
        }
    }
    let mut query = tx.prepare(&format!("{SOURCE} ORDER BY c.number"))?;
    let mut rows = query.query([])?;
    let mut chats = Vec::new();
    let mut next = None;
    let mut view = View {
        issues: window::issues(tx)?,
        ..View::default()
    };
    while let Some(r) = rows.next()? {
        let key = r.get_ref("rig")?.as_str()?;
        let places = links.remove(key);
        let hidden = places.as_ref().is_some_and(Vec::is_empty);
        let number = r.get::<_, u64>("number")?;
        let id = number.to_string();
        let name = r.get::<_, Option<String>>("name")?;
        if r.get_ref("provider")?.as_str()? == "claude" {
            if !hidden {
                view.dashboard.terminal.push(Named {
                    id,
                    name: name.unwrap_or_else(|| format!("Claude #{number}")),
                });
            }
            continue;
        }
        let mut record = Record::read(r)?;
        let rows = &mut record.rows;
        rows.watch = live.watch(key);
        if let Some(at) = rows.next_change(now) {
            next = Some(next.map_or(at, |old: Time| old.min(at)));
        }
        if rows.watch == Watch::Current {
            view.checked_ids.push(id.clone());
            if hidden
                && rows.view(now).section == Some(Section::Done)
                && let Some((turn, _)) = rows.done
            {
                view.put_away_undo.push(Selection {
                    id,
                    turn: turn.to_string(),
                    history: record.history.to_string(),
                    action: Action::Undo,
                });
            }
        }
        let mut indices = places.unwrap_or_default();
        indices.sort_unstable();
        let details = Details {
            history: record.history,
            put_away: hidden,
            order: indices.first().copied().unwrap_or(usize::MAX),
            name: name.unwrap_or_else(|| format!("Codex #{number}")),
            nodes: indices.into_iter().map(path).collect(),
            line: record.line.map(Into::into),
            started: record.started,
            ..Details::default()
        };
        chats.push((number, record.rows, details));
    }
    chats.sort_unstable_by_key(|(number, _, d)| (d.order, *number));
    for (number, rows, d) in chats {
        view.dashboard.push(number, &rows, now, d)
    }
    Ok((serde_json::to_value(view)?, next))
}
