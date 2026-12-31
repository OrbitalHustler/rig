use crate::pages::history::Publication;
use crate::{
    CoreStore,
    conversations::{self, journal},
    pages::{Change, Edit, Page, PageCommand},
    transport::{self, Failure, Header, Outcome, Profile},
};
use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::OpenOptionsExt, path::Path};

#[derive(Deserialize, Serialize)]
pub struct NoteEdit {
    revision: i64,
    body: String,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
pub enum PageOperation {
    App(crate::apps::AppOperation),
    State {
        request: conversations::state::Request,
    },
    JournalLinks {
        page: Option<i64>,
        rig: Option<String>,
    },
    SetJournalLink(journal::links::Change),
    TitleEvidence(conversations::titles::Source),
    NodeReview {
        node: i64,
    },
    SaveReview(conversations::review::Commit),
    Organize(conversations::home::Change),
    WorkLink(conversations::work::Change),
    JournalAuto(journal::auto::Request),
    Journal {
        rig: String,
    },
    JournalCommit(journal::Commit),
    List,
    Dashboard,
    Workspaces {
        refresh: bool,
    },
    Team {
        request: conversations::together::door::Submission,
        from: conversations::together::door::Origin,
    },
    Deliver(Box<conversations::together::mail::Terminal>),
    Act {
        rig: String,
        request: conversations::codex::act::window::ActRequest,
    },
    PilotChange {
        request: String,
        accept: bool,
    },
    Summaries {
        enabled: bool,
    },
    PauseWakes {
        paused: bool,
    },
    DashboardAction {
        click: conversations::see::Selection,
    },
    SeeHistory {
        number: u64,
    },
    Snapshot,
    Command {
        command: PageCommand,
        publication: Publication,
    },
    NodeGit {
        request: conversations::folders::Changes,
    },
    NodeFiles {
        request: conversations::node_files::Request,
    },
    Living {
        node: i64,
        after: i64,
        append: Option<Value>,
    },
    PageHistory {
        command: PageCommand,
    },
    Note {
        owner: String,
        edit: Option<NoteEdit>,
    },
    NodeDraft {
        edit: String,
        request: String,
        text: String,
    },
    Remember {
        layout: Value,
    },
    Change {
        change: Change,
        #[serde(rename = "treeVersion")]
        tree_version: i64,
    },
    Create {
        token: String,
        copy: Option<crate::pages::PageCopy>,
        #[serde(rename = "treeVersion")]
        tree_version: i64,
        parent: Option<i64>,
    },
    Save {
        page: Page,
    },
}

impl PageOperation {
    pub fn kind(&self) -> &'static str {
        use journal::auto::Request::*;
        match self {
            Self::State { request } => request.kind(),
            Self::JournalLinks { .. } => "journalLinks",
            Self::WorkLink(_) => "workLink",
            Self::Organize(_) => "organize",
            Self::TitleEvidence(_) => "titleEvidence",
            Self::NodeReview { .. } => "nodeReview",
            Self::SaveReview(_) => "saveReview",
            Self::SetJournalLink(_) => "setJournalLink",
            Self::JournalAuto(Status { .. }) => "status",
            Self::JournalAuto(Set { .. }) => "set",
            Self::JournalAuto(Claim { .. }) => "claim",
            Self::Journal { .. } => "journal",
            Self::JournalCommit(_) => "journalCommit",
            Self::App(_) => "app",
            Self::List => "list",
            Self::Dashboard => "dashboard",
            Self::Workspaces { .. } => "workspaces",
            Self::PilotChange { .. } => "pilotChange",
            Self::Summaries { .. } => "summaries",
            Self::PauseWakes { .. } => "pauseWakes",
            Self::Team { .. } => "team",
            Self::Deliver(_) => "deliver",
            Self::Act { .. } => "act",
            Self::DashboardAction { .. } => "dashboardAction",
            Self::SeeHistory { .. } => "seeHistory",
            Self::Snapshot => "snapshot",
            Self::Command { .. } => "command",
            Self::NodeGit { .. } => "nodeGit",
            Self::NodeFiles { .. } => "nodeFiles",
            Self::Living { .. } => "living",
            Self::PageHistory { .. } => "pageHistory",
            Self::Note { .. } => "note",
            Self::NodeDraft { .. } => "nodeDraft",
            Self::Remember { .. } => "remember",
            Self::Change {
                change: Change::Move { .. },
                ..
            } => "move",
            Self::Change {
                change: Change::Delete { .. },
                ..
            } => "delete",
            Self::Change {
                change: Change::Restore { .. },
                ..
            } => "restore",
            Self::Create { .. } => "create",
            Self::Save { .. } => "save",
        }
    }

    fn validate_input(&self) -> Result<()> {
        match self {
            Self::Save { page } => page.validate()?,
            Self::Command {
                command,
                publication,
            } => {
                command.validate()?;
                publication.validate()?
            }
            Self::Create { token, copy, .. } => {
                ensure!(!token.is_empty(), "missing creation token");
                if let Some(copy) = copy {
                    crate::pages::validate_title(&copy.title)?;
                }
            }
            Self::Change {
                change: Change::Move { roots, .. } | Change::Delete { roots, .. },
                ..
            } => ensure!(!roots.is_empty(), "missing roots"),
            _ => (),
        }
        Ok(())
    }

    pub fn execute(
        self,
        store: &CoreStore,
        role: transport::StoragePeer,
        publish: &impl Fn(i64, Option<i64>),
    ) -> Result<Value> {
        use transport::StoragePeer;
        ensure!(
            match &self {
                Self::App(request) => request.allowed(role),
                Self::JournalLinks { .. }
                | Self::SetJournalLink(_)
                | Self::Journal { .. }
                | Self::JournalAuto(
                    journal::auto::Request::Status { .. } | journal::auto::Request::Set { .. },
                ) => matches!(role, StoragePeer::Window | StoragePeer::Bridge),
                Self::State { request } => role != StoragePeer::Window && request.allowed(role),
                Self::Team { .. } | Self::Deliver(_) | Self::Command { .. } =>
                    role == StoragePeer::Cli,
                Self::Living { .. } => role == StoragePeer::Window,
                Self::PageHistory { command } =>
                    role == StoragePeer::Window
                        && matches!(
                            command,
                            PageCommand::History { .. }
                                | PageCommand::Version { .. }
                                | PageCommand::Revert { .. }
                        ),
                Self::NodeGit { .. }
                | Self::NodeFiles { .. }
                | Self::List
                | Self::Snapshot
                | Self::Dashboard
                | Self::Workspaces { .. }
                | Self::Act { .. }
                | Self::PilotChange { .. }
                | Self::Summaries { .. }
                | Self::PauseWakes { .. }
                | Self::DashboardAction { .. }
                | Self::NodeReview { .. }
                | Self::SaveReview(_)
                | Self::TitleEvidence(_)
                | Self::Organize(_)
                | Self::WorkLink(_)
                | Self::SeeHistory { .. }
                | Self::Note { .. }
                | Self::NodeDraft { .. }
                | Self::Remember { .. }
                | Self::Change { .. }
                | Self::Create { .. }
                | Self::Save { .. } => role == StoragePeer::Window,
                _ => role == StoragePeer::Bridge,
            },
            "Unauthorized storage operation"
        );
        if role == StoragePeer::Window {
            self.validate_input()?;
        }
        if let Self::NodeGit { request } = self {
            return request.read(&store.reader);
        }
        if let Self::NodeFiles { request } = self {
            return request.read(&store.reader);
        }
        let _foreground = matches!(
            &self,
            Self::Act { .. }
                | Self::Team { .. }
                | Self::Deliver(_)
                | Self::Command { .. }
                | Self::DashboardAction { .. }
        )
        .then(|| store.folders.foreground());
        let pages = &mut store.writer().map_err(|e| {
            if matches!(self, Self::Deliver(_)) {
                transport::Refusal("Could not open storage for delivery".into()).into()
            } else {
                e
            }
        })?;
        let value = match self {
            Self::Note { owner, edit } => {
                use rusqlite::OptionalExtension;
                ensure!(crate::valid_uuid(&owner));
                let tx = pages
                    .0
                    .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let (mut revision, mut body) = tx
                    .query_row(
                        "SELECT revision,body FROM conversation_note WHERE owner=?",
                        [&owner],
                        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
                    )
                    .optional()?
                    .unwrap_or_default();
                if let Some(edit) = edit
                    && body != edit.body
                {
                    ensure!(
                        revision == edit.revision && edit.body.len() <= 1024 * 1024,
                        "Conversation note changed"
                    );
                    revision += 1;
                    body = edit.body;
                    tx.execute("INSERT INTO conversation_note VALUES(?,?,?) ON CONFLICT(owner) DO UPDATE SET revision=excluded.revision,body=excluded.body", rusqlite::params![owner,revision,body])?;
                }
                tx.commit()?;
                return Ok(json!({"revision":revision,"body":body}));
            }
            Self::Living {
                node,
                after,
                append,
            } => crate::living::events(&mut pages.0, &store.see, node, after, append)?,
            Self::App(request) => request.execute(&mut pages.0)?,
            Self::NodeGit { .. } | Self::NodeFiles { .. } => unreachable!(),
            Self::Team { request, from } => return request.execute(store, &mut pages.0, from),
            Self::Deliver(delivery) => delivery.execute(store, &mut pages.0)?,
            Self::Act { rig, request } => return request.execute(&store.see, &mut pages.0, &rig),
            Self::Workspaces { refresh } => {
                store.folders.expand(refresh);
                return Ok(json!(true));
            }
            Self::Dashboard => return store.see.dashboard(&mut pages.0),
            Self::PilotChange { request, accept } => {
                return conversations::together::team::decide(
                    store,
                    &mut pages.0,
                    &request,
                    accept,
                );
            }
            Self::Summaries { enabled } => return store.set_summaries(&mut pages.0, enabled),
            Self::PauseWakes { paused } => return store.see.pause_wakes(&pages.0, paused),
            Self::DashboardAction { click } => return store.see.act(&mut pages.0, click),
            Self::SeeHistory { number } => return store.see.history(&pages.0, number),
            Self::State { request } => {
                use conversations::state::Request;
                let binding = matches!(request, Request::Bind { .. } | Request::Import { .. });
                let reserved = matches!(request, Request::Reserve { .. });
                let result = request.apply(&mut pages.0)?;
                if reserved {
                    store.see.changed();
                }
                if binding && pages.0.total_changes() > 0 {
                    store.see.reload();
                }
                result
            }
            Self::JournalLinks { page, rig } => journal::links::list(&mut pages.0, page, rig)?,
            Self::NodeReview { node } => conversations::review::read(&pages.0, node)?,
            Self::SaveReview(result) => conversations::review::commit(&mut pages.0, result)?,
            Self::TitleEvidence(source) => conversations::titles::evidence(&pages.0, source)?,
            Self::Organize(change) => {
                let result = conversations::home::change(&mut pages.0, change)?;
                store.see.changed();
                result
            }
            Self::WorkLink(change) => {
                let result = store.see.watched(&change.rig, |watch| {
                    conversations::work::change(&mut pages.0, &change, watch)
                })?;
                store.see.changed();
                result
            }
            Self::SetJournalLink(change) => journal::links::set(&mut pages.0, change)?,
            Self::JournalAuto(request) => journal::auto::handle(&mut pages.0, request)?,
            Self::Journal { rig } => journal::list(&mut pages.0, &rig)?,
            Self::JournalCommit(commit) => journal::append(&mut pages.0, commit)?,
            Self::Change {
                change,
                tree_version,
            } => {
                return pages.commit(
                    Edit::Change {
                        change,
                        version: tree_version,
                    },
                    publish,
                );
            }
            Self::List | Self::Snapshot => pages.snapshot(matches!(self, Self::List))?,
            Self::NodeDraft {
                edit,
                request,
                text,
            } => {
                ensure!(
                    conversations::valid_uuid(&edit) && conversations::valid_uuid(&request),
                    "Invalid chat draft"
                );
                ensure!(
                    pages.0.execute(
                        "UPDATE node_draft SET edit=?,text=? WHERE request=?",
                        rusqlite::params![edit, text, request]
                    )? == 1,
                    "Draft already submitted"
                );
                Value::Null
            }
            Self::Remember { layout } => json!(pages.remember(layout)?),
            Self::Create {
                copy,
                token,
                parent,
                tree_version,
            } => {
                return pages.commit(
                    Edit::Create {
                        version: tree_version,
                        copy,
                        token,
                        parent,
                    },
                    publish,
                );
            }
            Self::Save { page } => return pages.commit(Edit::Save(page), publish),
            Self::Command {
                command,
                publication,
            } => return pages.commit(Edit::Command(command, Some(publication)), publish),
            Self::PageHistory { command } => {
                return pages.commit(Edit::Command(command, None), publish);
            }
        };
        // Other tables share the page sequence, including conversation rows.
        if pages.0.total_changes() > 0
            && let Ok(sequence) = crate::versions::sequence(&pages.0)
        {
            publish(sequence, None);
        }
        Ok(value)
    }
}

#[cfg(test)]
pub(super) fn open(path: &Path) -> Result<Profile> {
    let dir = path.parent().unwrap();
    crate::validate_profile(dir)?;
    ensure!(path == dir.join("pages.sqlite"));
    crate::pages::Pages::open(path)?;
    Profile::open(dir)
}

pub(super) fn request(profile: &Profile, operation: PageOperation) -> Outcome<Value> {
    operation
        .validate_input()
        .map_err(|e| (Failure::Rejected, e))?;
    let runtime = crate::runtime().map_err(|e| (Failure::NotDispatched, e))?;
    let file = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(profile.path.join("pages.sqlite"))
        .map_err(|e| (Failure::NotDispatched, e.into()))?;
    let kind = operation.kind();
    // Only receipt-backed page commands can be reconciled automatically.
    // Keep the original file proof and exact payload through the second exchange.
    let exchange = || {
        runtime.block_on(transport::exchange(
            Header::Pages(profile.clone()),
            kind,
            &file,
            &operation,
            |_| Err(transport::unavailable()),
        ))
    };
    match exchange() {
        Err((Failure::Unknown, error))
            if error.is::<transport::Refusal>()
                && matches!(&operation, PageOperation::Command { .. }) =>
        {
            Err((Failure::Rejected, error))
        }
        Err((Failure::Unknown, error)) if matches!(&operation,PageOperation::Command{publication,..} if publication.request.is_some()) => {
            exchange().map_err(|_| (Failure::Unknown, error))
        }
        result => result,
    }
}

#[test]
fn storage_excludes_native_and_generation_commands() {
    for request in [
        json!({"op":"conversation","page":1,"request":{"action":"browse"}}),
        json!({"op":"journalNow","rig":"x"}),
        json!({"op":"journalAuto","action":"generate","rig":"x"}),
    ] {
        assert!(serde_json::from_value::<PageOperation>(request).is_err());
    }
}

pub fn page_command(profile: &Path, command: PageCommand) -> Outcome<Value> {
    publish_page(profile, command, None, None)
}
pub fn publish_page(
    profile: &Path,
    command: PageCommand,
    reason: Option<String>,
    id: Option<String>,
) -> Outcome<Value> {
    let profile = Profile::open(profile).map_err(|e| (Failure::NotDispatched, e))?;
    let root = match command {
        PageCommand::Subtree { root, .. } => Some(root),
        _ => None,
    };
    let agent = if command.publishes() {
        conversations::cli::page_author(&profile).map_err(|e| (Failure::NotDispatched, e))?
    } else {
        None
    };
    let publication = Publication {
        agent,
        reason,
        request: id,
    };
    let value = request(
        &profile,
        PageOperation::Command {
            command,
            publication,
        },
    )?;
    if value["status"] == "stale" {
        let error = match root {
            Some(id) => anyhow::anyhow!("Root page {id} not found (missing or deleted)"),
            None => anyhow::anyhow!("Stale page revision, tree version or invalid target"),
        };
        return Err((Failure::Rejected, error));
    }
    Ok(value)
}
