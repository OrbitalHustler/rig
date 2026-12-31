use super::{
    Live,
    record::{Record, SOURCE, Selection},
};
use crate::conversations::{codex::act::window, together};
use crate::{conversations::codex::listener::TurnLine, pages::read_outline};
use anyhow::Result;
use rig_rules::{
    Section, Time, Watch,
    dashboard::{Action, Dashboard, Details, Line, Named, NodeRef, Status},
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
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    launching: HashMap<String, String>,
    // Includes quiet conversations that have no row on the dashboard.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    last_turns: HashMap<String, Value>,
    // Baseline (null) or Done time, independent of mail activity.
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    settled: HashMap<String, Option<Time>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    former_nodes: Vec<Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    workspaces: Vec<Value>,
    reader: Value,
    wakes_paused: bool,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    waits: HashMap<String, Value>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pilot_changes: Vec<together::team::Change>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    messages: Vec<together::mail::Message>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    paused_goals: HashMap<String, Value>,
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
    let mut first_letters = HashMap::new();
    let mut letters = tx.prepare(
        "SELECT c.rig,m.delivery,m.words,m.submission FROM mail_status m
         JOIN conversations c ON c.number=m.recipient AND m.request=c.rig
         LEFT JOIN see s ON s.rig=c.rig
         WHERE m.personal AND s.turn IS NULL AND m.delivery!='removed'",
    )?;
    for letter in letters.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            (
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
            ),
        ))
    })? {
        let (rig, letter) = letter?;
        first_letters.insert(rig, letter);
    }
    let mut query = tx.prepare("SELECT rig,node FROM current_links")?;
    let mut rows = query.query([])?;
    while let Some(r) = rows.next()? {
        let indices = links.entry(r.get(0)?).or_default();
        if let Some(&i) = order.get(&r.get::<_, i64>(1)?) {
            indices.push(i)
        }
    }
    let mut query = tx.prepare(&format!("{SOURCE} OR EXISTS(SELECT 1 FROM team_mail m WHERE m.request=c.rig AND m.recipient=c.number AND m.personal) ORDER BY c.number"))?;
    let mut rows = query.query([])?;
    let mut chats = Vec::new();
    let paused = together::delivery::paused(tx)?;
    let mut next = None;
    let mut view = View {
        workspaces: crate::conversations::folders::list(tx)?,
        issues: window::issues(tx, (!paused).then_some(&live.idle_since), now, &mut next)?,
        pilot_changes: together::team::changes(tx)?,
        messages: together::mail::for_person(tx, live)?,
        reader: super::super::summary::view(tx, now, &mut next)?,
        wakes_paused: paused,
        ..View::default()
    };
    // Keep ancestors for the paths in All without restoring deleted pages to the outline.
    let mut former = tx.prepare(
        "WITH RECURSIVE gone(id) AS (
            SELECT node FROM links JOIN pages ON pages.id=node WHERE deleted IS NOT NULL
            UNION SELECT p.parent_id FROM pages p JOIN gone g ON p.id=g.id)
         SELECT id,title,parent_id FROM pages WHERE deleted IS NOT NULL AND id IN gone ORDER BY id",
    )?;
    for node in former.query_map([], |r| {
        Ok(serde_json::json!({"id":r.get::<_,i64>(0)?, "title":r.get::<_,String>(1)?, "parent":r.get::<_,Option<i64>>(2)?}))
    })? {
        view.former_nodes.push(node?);
    }
    let mut mail_times =
        tx.prepare("SELECT max(created)/1000 FROM team_mail WHERE recipient=?1 OR sender=?1")?;
    while let Some(r) = rows.next()? {
        let key = r.get_ref("rig")?.as_str()?;
        let places = links.remove(key);
        let hidden = places.as_ref().is_some_and(Vec::is_empty);
        let number = r.get::<_, u64>("number")?;
        let id = number.to_string();
        let name = r.get::<_, Option<String>>("name")?;
        let claude = r.get_ref("provider")?.as_str()? == "claude";
        if claude
            && r.get_ref("enrolled")?.as_str_or_null()?.is_none()
            && r.get_ref("session")?.as_str_or_null()?.is_some()
        {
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
        let mut activity = record
            .activity
            .max(mail_times.query_one([number], |r| r.get::<_, Option<Time>>(0))?);
        if let Some(turn) = rows.latest().turn {
            use rig_rules::Phase;
            let at = match turn.phase {
                Phase::Completed(t) | Phase::Interrupted(t) | Phase::Failed(t) => Some(t),
                _ => record.started,
            };
            activity = activity.max(at);
        }
        if activity.is_some() || rows.latest().turn.is_some() {
            let reply = match &record.line {
                Some(TurnLine::Reply(text)) => Some(text),
                _ => None,
            };
            view.last_turns
                .insert(id.clone(), serde_json::json!({"at":activity,"reply":reply}));
        }
        rows.watch = live.watch(key);
        match rows.view(now).state {
            rig_rules::State::Settled => {
                view.settled.insert(id.clone(), None);
            }
            rig_rules::State::Done { at, .. } => {
                view.settled.insert(id.clone(), Some(at));
                let older = at + 3 * 86400;
                if older > now {
                    next = Some(next.map_or(older, |old: Time| old.min(older)));
                }
            }
            _ => {}
        }
        if let Some(at) = rows.next_change(now) {
            next = Some(next.map_or(at, |old: Time| old.min(at)));
        }
        if rows.watch == Watch::Current {
            view.checked_ids.push(id.clone());
            if rows
                .latest()
                .goal
                .is_some_and(|goal| goal.status == rig_rules::Goal::Paused)
                && !live.permit.contains_key(key)
                && let Some(goal) = together::goals::paused_goal(tx, number)?
            {
                let value: Value = serde_json::from_str(&goal)?;
                view.paused_goals.insert(
                    id.clone(),
                    serde_json::json!({"rig":key, "goal":goal, "objective":value["objective"]}),
                );
            }
            if hidden
                && rows.view(now).section == Some(Section::Done)
                && let Some((turn, _)) = rows.done
            {
                view.put_away_undo.push(Selection {
                    id: id.clone(),
                    turn: turn.to_string(),
                    history: record.history.to_string(),
                    action: Action::Undo,
                });
            }
        }
        let mut indices = places.unwrap_or_default();
        indices.sort_unstable();
        let waiting_for = if together::sleeping(tx, number, rows)? {
            let wait = tx.prepare_cached(
                "SELECT request,deadline,notice IS NOT NULL,client IS NOT NULL FROM team_wait WHERE caller=?",
            )?.query_one([number], |r| {
                Ok(serde_json::json!({
                    "request": r.get::<_, String>(0)?,
                    "deadline": r.get::<_, Option<Time>>(1)?,
                    "ready": r.get::<_, bool>(2)?,
                    "claimed": r.get::<_, bool>(3)?,
                }))
            })?;
            view.waits.insert(id.clone(), wait);
            let mut stmt = tx.prepare_cached(
                "SELECT subject FROM team_target WHERE caller=? ORDER BY subject",
            )?;
            Some(
                stmt.query_map([number], |r| Ok(r.get::<_, u64>(0)?.to_string()))?
                    .collect::<rusqlite::Result<_>>()?,
            )
        } else {
            None
        };
        let mut details = Details {
            agent: if claude {
                rig_rules::dashboard::Agent::Claude
            } else {
                rig_rules::dashboard::Agent::Codex
            },
            pilot: r.get("pilot")?,
            reported: tx
                .prepare_cached(
                    "SELECT 1 FROM team_stop WHERE subject=? AND turn=? AND pilot IS NOT NULL",
                )?
                .exists(rusqlite::params![
                    number,
                    r.get::<_, Option<String>>("turn")?
                ])?,
            pending_mail: tx
                .prepare_cached(
                    "SELECT (SELECT count(*) FROM team_stop WHERE pilot=?1 AND NOT seen) +
                        (SELECT count(*) FROM mail_waiting WHERE recipient=?1)",
                )?
                .query_one([number], |r| r.get(0))?,
            personal: if view.messages.iter().any(|m| m.sender.as_ref() == Some(&id)) {
                Some(Status::Message)
            } else if view.pilot_changes.iter().any(|c| c.worker.id == id) {
                Some(Status::Pilot)
            } else {
                None
            },
            history: record.history,
            waiting_for,
            put_away: hidden,
            order: indices.first().copied().unwrap_or(usize::MAX),
            name: name.unwrap_or_else(|| {
                format!("{} #{number}", if claude { "Claude" } else { "Codex" })
            }),
            nodes: indices.into_iter().map(path).collect(),
            line: record.line.map(Into::into),
            started: record.started,
            last_activity: activity,
            ..Details::default()
        };
        if let Some((delivery, text, client)) = first_letters.remove(key) {
            let issue = if r.get_ref("session")?.as_str_or_null()?.is_none() {
                view.launching.insert(id.clone(), key.to_owned());
                Some(Status::Launch)
            } else {
                match delivery.as_str() {
                    "unknown" | "refused" => Some(Status::Delivery),
                    "pending"
                        if client
                            .as_ref()
                            .and_then(|id| live.submissions.get(id))
                            .is_some_and(Option::is_some) =>
                    {
                        Some(Status::Delivery)
                    }
                    "waiting"
                        if live.start_failures.contains(key)
                            || matches!(rows.watch, Watch::NotWatching { .. }) =>
                    {
                        Some(Status::StartRetry)
                    }
                    _ => None,
                }
            };
            details.starting = issue.is_none();
            details.personal = issue.or(details.personal);
            details.pending_mail = details
                .pending_mail
                .saturating_sub(usize::from(delivery == "waiting"));
            details.line = Some(Line::Task {
                text,
                asked_by: None,
            });
        }
        chats.push((number, record.rows, details));
    }
    // A quiet lead still locates the worker who is asking. Pilot links are acyclic.
    let indices: HashMap<_, _> = chats
        .iter()
        .enumerate()
        .map(|(i, (n, _, _))| (*n, i))
        .collect();
    for i in 0..chats.len() {
        if chats[i].2.personal.is_none() {
            continue;
        }
        let mut parent = chats[i].2.pilot;
        while let Some(&index) = parent.and_then(|n| indices.get(&n)) {
            let d = &mut chats[index].2;
            if d.leads_request {
                break;
            }
            d.leads_request = true;
            parent = d.pilot;
        }
    }
    chats.sort_unstable_by_key(|(number, _, d)| (d.order, *number));
    for (number, rows, d) in chats {
        if d.personal == Some(Status::Launch) {
            view.dashboard.rows.extend(rows.dashboard(number, now, d));
        } else {
            view.dashboard.push(number, &rows, now, d)
        }
    }
    Ok((serde_json::to_value(view)?, next))
}
