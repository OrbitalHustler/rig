use super::TurnLine;
use anyhow::{Context, Result, bail, ensure};
use rig_rules::{Goal, GoalSnapshot, Need, Phase, Snapshot, Turn, TurnId};
use serde_json::Value;

fn waiting(status: &Value) -> Result<Option<Need>> {
    match status["type"].as_str() {
        Some("idle" | "notLoaded") => Ok(None),
        Some("active") => {
            let flags = status["activeFlags"]
                .as_array()
                .context("Missing active flags")?;
            Ok(if flags.iter().any(|f| f == "waitingOnApproval") {
                Some(Need::Permission)
            } else if flags.iter().any(|f| f == "waitingOnUserInput") {
                Some(Need::Answer)
            } else {
                None
            })
        }
        _ => bail!("Thread status unavailable"),
    }
}

pub(in crate::conversations::codex) fn turn(value: &Value, need: Option<Need>) -> Result<Turn> {
    let id = TurnId::parse_str(value["id"].as_str().context("Missing turn ID")?)?;
    ensure!(
        id.get_version_num() == 7 && id.as_bytes()[8] & 0xc0 == 0x80,
        "Unsupported turn ID"
    );
    let end = value
        .get("completedAt")
        .context("Missing completion evidence")?;
    let phase = match (value["status"].as_str(), end.as_u64()) {
        (Some("inProgress"), _) => Phase::Running(need),
        (Some("completed" | "failed" | "interrupted"), None) if end.is_null() => Phase::Abandoned,
        (Some("completed"), Some(at)) => Phase::Completed(at),
        (Some("interrupted"), Some(at)) => Phase::Interrupted(at),
        (Some("failed"), Some(_)) if value["error"]["codexErrorInfo"] == "usageLimitExceeded" => {
            Phase::UsageLimited
        }
        (Some("failed"), Some(at)) => Phase::Failed(at),
        _ => bail!("Unknown turn outcome"),
    };
    Ok(Turn { id, phase })
}

fn goal(reply: &Value) -> Result<Option<GoalSnapshot>> {
    let goal = reply.get("goal").context("Missing goal")?;
    if goal.is_null() {
        return Ok(None);
    }
    let status = match goal["status"].as_str() {
        Some("active") => Goal::Active,
        Some("complete") => Goal::Complete,
        Some("blocked") => Goal::Blocked,
        Some("paused") => Goal::Paused,
        Some("budgetLimited") => Goal::BudgetLimited,
        Some("usageLimited") => Goal::UsageLimited,
        _ => bail!("Unknown goal status"),
    };
    let updated = goal["updatedAt"].as_u64().context("Missing goal time")?;
    Ok(Some(GoalSnapshot { status, updated }))
}

pub(super) fn snapshot(
    t: &str,
    metadata: Value,
    history: Value,
    current: Value,
) -> Result<(Snapshot, Option<TurnLine>)> {
    let thread = &metadata["thread"];
    ensure!(thread["id"] == t, "Thread unavailable");
    let need = waiting(&thread["status"])?;
    let turns = history["data"].as_array().context("Missing turn history")?;
    let turn = turns.first().map(|v| turn(v, need)).transpose()?;
    let goal = goal(&current)?;
    let words = turns
        .first()
        .and_then(|turn| turn_line(turn, &current["goal"]));
    Ok((Snapshot { turn, goal }, words))
}

pub(super) fn turn_line(turn: &Value, goal: &Value) -> Option<TurnLine> {
    let items = turn["items"].as_array()?;
    if turn["status"] != "inProgress" {
        let reply = items.iter().rfind(|item| item["type"] == "agentMessage")?;
        return excerpt(reply["text"].as_str()?, 480).map(TurnLine::Reply);
    }

    // Steering can add more messages. Only the first started this turn.
    let task = |text: &str| excerpt(text.trim().lines().next()?, 160);
    if let Some(start) = items.iter().find(|item| item["type"] == "userMessage") {
        let part = start["content"]
            .as_array()?
            .iter()
            .find(|part| part["type"] == "text")?;
        task(part["text"].as_str()?).map(TurnLine::Task)
    } else if goal["status"] == "active" {
        task(goal["objective"].as_str()?).map(TurnLine::Goal)
    } else {
        None
    }
}

fn excerpt(text: &str, limit: usize) -> Option<String> {
    let text = text.trim();
    if text.is_empty() {
        return None;
    }
    let mut words: String = text.chars().take(limit).collect();
    if words.len() < text.len() {
        words.pop();
        words.push('…');
    }
    Some(words)
}
