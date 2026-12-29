//! Saved reader data. No provider handles, paths to open or provisional messages.
use serde::Serialize;
use ts_rs::TS;

#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Part {
    Text {
        text: String,
    },
    Image {
        label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        source: Option<String>,
    },
}

#[derive(Serialize, TS)]
pub struct Person {
    pub id: String,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Voice {
    User,
    Agent,
    #[serde(untagged)]
    Peer(Person),
}

#[derive(Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Read,
    Search,
    Command,
    Change,
    Tool,
    Thinking,
    Other,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum State {
    Running,
    Completed,
    Failed,
    Declined,
    Interrupted,
}

#[derive(Serialize, TS)]
pub struct Peer {
    pub id: String,
    pub name: String,
}

#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Body {
    Message {
        from: Voice,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        to: Option<Person>,
        parts: Vec<Part>,
    },
    Step {
        action: Action,
        label: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        state: Option<State>,
        #[serde(rename = "durationMs", skip_serializing_if = "Option::is_none")]
        #[ts(optional, type = "number")]
        duration_ms: Option<u64>,
        #[serde(rename = "exitCode", skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        exit_code: Option<i32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        peer: Option<Peer>,
    },
    Notice {
        text: String,
        error: bool,
    },
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct SavedItem {
    pub id: String,
    #[ts(as = "Option<f64>")]
    pub at_ms: Option<u64>,
    #[serde(flatten)]
    pub body: Body,
}

#[derive(Serialize, TS)]
pub struct Turn {
    pub id: String,
    pub items: Vec<SavedItem>,
}
