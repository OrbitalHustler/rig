use super::*;
use crate::{conversations::Summary, pages::Tree};
use serde::de::DeserializeOwned;

// Require the exact bridge value, including required nullable fields.
// Serde alone accepts positional arrays and ignores surplus keys.
pub(crate) fn shape<T: DeserializeOwned + Serialize>(value: &Value) -> Result<T> {
    let typed = T::deserialize(value)?;
    ensure!(
        serde_json::to_value(&typed)? == *value,
        "Invalid page reply"
    );
    Ok(typed)
}

#[derive(Serialize, Deserialize)]
struct Snapshot {
    tree: Tree,
    layout: Option<Layout>,
    rows: Vec<Summary>,
}
#[derive(Serialize, Deserialize)]
struct Summaries {
    pages: Vec<Page>,
    rows: Vec<Summary>,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    from: i64,
    to: i64,
    fingerprint: String,
    timestamp_ms: i64,
    body: Option<String>,
    first_turn_id: String,
    last_turn_id: String,
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Journal {
    rig: String,
    thread_id: String,
    observed: i64,
    published: i64,
    entries: Vec<Entry>,
}
#[derive(Serialize, Deserialize)]
struct Progress {
    observed: i64,
    published: i64,
}
#[derive(Serialize, Deserialize)]
struct Incoming {
    rig: String,
    source: i64,
    entry: Entry,
}
#[derive(Serialize, Deserialize)]
struct Outgoing {
    rig: String,
    page: i64,
    to: i64,
}
#[derive(Serialize, Deserialize)]
struct Links {
    incoming: Vec<Incoming>,
    outgoing: Vec<Outgoing>,
}
#[derive(Serialize, Deserialize)]
struct Status {
    version: String,
    enabled: bool,
    off: bool,
    held: bool,
    attempt: Option<String>,
    running: bool,
    observed: i64,
}
#[derive(Serialize, Deserialize)]
struct Next {
    rig: String,
    version: String,
}
#[derive(Serialize, Deserialize)]
struct Claim {
    attempt: String,
}

pub(super) enum Kind {
    State(conversations::state::Expected),
    JournalLinks,
    SetJournalLink,
    Next,
    Status,
    Set,
    Claim,
    Journal,
    JournalCommit,
    List,
    Summaries,
    Remember,
    Move,
    Delete,
    Restore,
    Create(Option<i64>),
    Save,
}

impl Kind {
    pub(super) fn name(&self) -> &'static str {
        match self {
            Self::State(expect) => expect.name,
            Self::JournalLinks => "journalLinks",
            Self::SetJournalLink => "setJournalLink",
            Self::Next => "next",
            Self::Status => "status",
            Self::Set => "set",
            Self::Claim => "claim",
            Self::Journal => "journal",
            Self::JournalCommit => "journalCommit",
            Self::List => "list",
            Self::Summaries => "summaries",
            Self::Remember => "remember",
            Self::Move => "move",
            Self::Delete => "delete",
            Self::Restore => "restore",
            Self::Create(_) => "create",
            Self::Save => "save",
        }
    }
    pub(super) fn validate(&self, value: &Value) -> Result<()> {
        match self {
            Self::State(expect) => expect.validate(value)?,
            Self::Save | Self::Remember => ensure!(value.is_null()),
            Self::Create(parent) => ensure!(shape::<Page>(value)?.parent() == *parent),
            Self::Delete if value.is_null() => (),
            Self::Move | Self::Delete | Self::Restore => {
                shape::<Tree>(value)?;
            }
            Self::List => {
                shape::<Snapshot>(value)?;
            }
            Self::Summaries => {
                shape::<Summaries>(value)?;
            }
            Self::Journal => {
                shape::<Journal>(value)?;
            }
            Self::JournalCommit => {
                shape::<Progress>(value)?;
            }
            Self::JournalLinks => {
                shape::<Links>(value)?;
            }
            Self::SetJournalLink => ensure!(value == true),
            Self::Next if value == &json!({}) => (),
            Self::Next => {
                shape::<Next>(value)?;
            }
            Self::Status | Self::Set => {
                shape::<Status>(value)?;
            }
            Self::Claim => {
                shape::<Claim>(value)?;
            }
        }
        Ok(())
    }
}

#[test]
fn only_delete_can_return_a_missing_tree() -> Result<()> {
    Kind::Delete.validate(&Value::Null)?;
    for kind in [Kind::Move, Kind::Restore, Kind::Delete] {
        kind.validate(&json!({"pages":[],"undo":null}))?;
        for bad in [
            json!({"pages":[]}),
            json!({"pages":[{}],"undo":null}),
            json!([[], null]),
        ] {
            assert!(kind.validate(&bad).is_err());
        }
    }
    for kind in [Kind::Move, Kind::Restore, Kind::Create(None)] {
        assert!(kind.validate(&Value::Null).is_err());
    }
    Ok(())
}
