use agent_client_protocol::{self as acp, Agent as _, SessionUpdate};
use anyhow::{Result, ensure};
use futures::{FutureExt, StreamExt, channel::mpsc::unbounded};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap},
    path::Path,
    time::Duration,
};
use tokio::{
    process::Child,
    sync::{mpsc, oneshot, watch},
    time::timeout,
};
use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Command {
    Prompt {
        turn: u64,
        text: String,
        mode: Option<String>,
    },
    Cancel {
        turn: u64,
    },
    Choose {
        request: u64,
        option: String,
    },
    Mode {
        turn: u64,
        id: String,
    },
}

// A dropped receipt means the command never reached prompt admission.
pub type Input = (Command, oneshot::Sender<()>);

#[derive(Serialize, Default, PartialEq, Debug, Clone, Copy)]
enum Status {
    #[default]
    Starting,
    Ready,
    Switching,
    Streaming,
    Cancelling,
    Complete,
    Cancelled,
    Failed,
    Offline,
}
impl Status {
    fn active(&self) -> bool {
        matches!(self, Self::Streaming | Self::Cancelling)
    }

    fn idle(&self) -> bool {
        matches!(
            self,
            Self::Ready | Self::Complete | Self::Cancelled | Self::Failed
        )
    }
}

#[derive(Serialize)]
struct Approval {
    title: String,
    input: Option<serde_json::Value>,
    options: Vec<acp::PermissionOption>,
    #[serde(skip)]
    reply: oneshot::Sender<acp::PermissionOptionId>,
}

#[derive(Default, Serialize)]
pub struct Chat {
    pub workspace: String,
    pub agent: String,
    status: Status,
    turn: u64,
    messages: Vec<Message>,
    modes: Option<acp::SessionModeState>,
    #[serde(skip)]
    mode_revision: u64,
    #[serde(skip)]
    startup_modes: HashMap<acp::SessionId, acp::SessionModeId>,
    pending: BTreeMap<u64, Approval>,
    #[serde(skip)]
    next_request: u64,
    #[serde(skip)]
    session: Option<acp::SessionId>,
}
#[derive(Serialize)]
struct Message {
    role: &'static str,
    text: String,
    tools: BTreeMap<String, Tool>,
    outcome: Option<Status>,
}

#[derive(Default, Serialize)]
struct Tool {
    title: String,
    status: ToolStatus,
}

#[derive(Default, Serialize, PartialEq, Debug)]
enum ToolStatus {
    #[default]
    Pending,
    InProgress,
    Completed,
    Failed,
    Interrupted,
}

impl From<acp::ToolCallStatus> for ToolStatus {
    fn from(status: acp::ToolCallStatus) -> Self {
        match status {
            acp::ToolCallStatus::Completed => Self::Completed,
            acp::ToolCallStatus::Failed => Self::Failed,
            acp::ToolCallStatus::InProgress => Self::InProgress,
            _ => Self::Pending,
        }
    }
}

impl Chat {
    fn accepts_mode(&self, expected: Option<&str>) -> bool {
        match &self.modes {
            None => expected.is_none(),
            Some(m) => {
                expected == Some(m.current_mode_id.0.as_ref())
                    && m.available_modes
                        .iter()
                        .any(|option| option.id == m.current_mode_id)
            }
        }
    }

    pub fn new(workspace: &Path, agent: String) -> Self {
        Self {
            workspace: workspace.display().to_string(),
            agent,
            ..Self::default()
        }
    }
    pub fn offline(&mut self) {
        self.transition(Status::Offline)
    }
    fn transition(&mut self, status: Status) {
        tracing::info!(turn = self.turn, ?status, "transition");
        if self.status.active()
            && !status.active()
            && let Some(message) = self.messages.last_mut()
        {
            message.outcome = Some(status);
            for tool in message.tools.values_mut() {
                if matches!(tool.status, ToolStatus::Pending | ToolStatus::InProgress) {
                    tool.status = ToolStatus::Interrupted;
                }
            }
        }
        if status != Status::Streaming {
            self.pending.clear();
        }
        self.status = status;
    }
    fn choose(&mut self, request: u64, option: String) {
        if let Some(item) = self.pending.get(&request)
            && let Some(choice) = item
                .options
                .iter()
                .find(|o| o.option_id.0.as_ref() == option)
        {
            let id = choice.option_id.clone();
            tracing::info!(turn=self.turn,request,kind=?choice.kind,"decision");
            if let Some(item) = self.pending.remove(&request) {
                let _ = item.reply.send(id);
            }
        }
    }
    fn report_mode(&mut self, id: acp::SessionModeId) {
        self.mode_revision += 1;
        match &mut self.modes {
            Some(modes) => modes.current_mode_id = id,
            None => self.modes = Some(acp::SessionModeState::new(id, vec![])),
        }
    }

    fn update(&mut self, args: acp::SessionNotification) {
        if let SessionUpdate::CurrentModeUpdate(change) = args.update {
            if self.session.as_ref() == Some(&args.session_id) {
                self.report_mode(change.current_mode_id);
            } else if self.session.is_none() && self.status == Status::Starting {
                // SDK callbacks can run before new_session returns its session ID.
                self.startup_modes
                    .insert(args.session_id, change.current_mode_id);
            }
            return;
        }
        if self.session.as_ref() != Some(&args.session_id) {
            return;
        }
        if !self.status.active() {
            return;
        }
        let Some(message) = self.messages.last_mut() else {
            return;
        };
        match args.update {
            SessionUpdate::AgentMessageChunk(chunk) => {
                tracing::info!(
                    turn = self.turn,
                    ignored = self.status == Status::Cancelling,
                    "chunk"
                );
                if self.status == Status::Streaming
                    && let acp::ContentBlock::Text(text) = chunk.content
                {
                    message.text.push_str(&text.text)
                }
            }
            SessionUpdate::ToolCall(call) => {
                message.tools.insert(
                    call.tool_call_id.to_string(),
                    Tool {
                        title: call.title,
                        status: call.status.into(),
                    },
                );
            }
            SessionUpdate::ToolCallUpdate(change) => {
                let tool = message
                    .tools
                    .entry(change.tool_call_id.to_string())
                    .or_default();
                if let Some(title) = change.fields.title {
                    tool.title = title
                }
                if let Some(status) = change.fields.status {
                    tool.status = status.into()
                }
            }
            _ => {}
        }
    }
}

type State = watch::Sender<Chat>;
struct Client(State);
#[async_trait::async_trait(?Send)]
impl acp::Client for Client {
    async fn session_notification(&self, args: acp::SessionNotification) -> acp::Result<()> {
        self.0.send_modify(|chat| chat.update(args));
        Ok(())
    }
    async fn request_permission(
        &self,
        args: acp::RequestPermissionRequest,
    ) -> acp::Result<acp::RequestPermissionResponse> {
        let turn = self.0.borrow().turn;
        let (reply, wait) = oneshot::channel();
        self.0.send_modify(move |chat| {
            if chat.status == Status::Streaming && chat.session.as_ref() == Some(&args.session_id) {
                chat.next_request += 1;
                tracing::info!(turn = chat.turn, request = chat.next_request, "permission");
                chat.pending.insert(
                    chat.next_request,
                    Approval {
                        title: args
                            .tool_call
                            .fields
                            .title
                            .unwrap_or_else(|| args.tool_call.tool_call_id.to_string()),
                        input: args.tool_call.fields.raw_input,
                        options: args.options,
                        reply,
                    },
                );
            }
        });
        // Cancellation can overtake a choice while its ACP callback is suspended.
        let choice = wait.await;
        let chat = self.0.borrow();
        let outcome = match choice {
            Ok(id) if chat.turn == turn && chat.status == Status::Streaming => {
                acp::RequestPermissionOutcome::Selected(acp::SelectedPermissionOutcome::new(id))
            }
            _ => acp::RequestPermissionOutcome::Cancelled,
        };
        Ok(acp::RequestPermissionResponse::new(outcome))
    }
}

pub async fn run(
    child: &mut Child,
    workspace: &Path,
    state: State,
    mut commands: mpsc::Receiver<Input>,
) -> Result<()> {
    let (spawn, tasks) = unbounded();
    let (conn, io) = acp::ClientSideConnection::new(
        Client(state.clone()),
        child.stdin.take().unwrap().compat_write(),
        child.stdout.take().unwrap().compat(),
        move |mut task| {
            // Start synchronous notification handlers inline, in wire order.
            // A permission can suspend, so keep polling unfinished tasks.
            if task.as_mut().now_or_never().is_none() {
                let _ = spawn.unbounded_send(task);
            }
        },
    );
    // SDK 0.10 dispatches callbacks separately from responses. Drain ready
    // callbacks first, including when the final chunk and response share a read.
    tokio::select! {
        biased;
        exit = child.wait() => anyhow::bail!("adapter exit {:?}", exit?),
        result = io => { result?; anyhow::bail!("ACP disconnected") }
        _ = tasks.for_each_concurrent(None, |task| task) => anyhow::bail!("dispatcher ended"),
        result = conversation(&conn, workspace, &state, &mut commands) => result,
    }
}

async fn conversation(
    conn: &acp::ClientSideConnection,
    workspace: &Path,
    state: &State,
    commands: &mut mpsc::Receiver<Input>,
) -> Result<()> {
    let session = timeout(Duration::from_secs(60), async {
        let init = conn
            .initialize(acp::InitializeRequest::new(acp::ProtocolVersion::V1))
            .await?;
        ensure!(
            init.protocol_version == acp::ProtocolVersion::V1,
            "unsupported ACP"
        );
        Ok::<_, anyhow::Error>(
            conn.new_session(acp::NewSessionRequest::new(workspace))
                .await?,
        )
    })
    .await??;
    let id = session.session_id;
    tracing::info!(session=%id,"connected");
    state.send_modify(|chat| {
        chat.session = Some(id.clone());
        chat.modes = session.modes;
        if let Some(mode) = std::mem::take(&mut chat.startup_modes).remove(&id) {
            chat.report_mode(mode);
        }
        chat.transition(Status::Ready)
    });
    while let Some((command, accepted)) = commands.recv().await {
        match command {
            Command::Mode { turn, id: mode }
                if turn == state.borrow().turn
                    && state.borrow().modes.as_ref().is_some_and(|m| {
                        m.available_modes.iter().any(|o| o.id.0.as_ref() == mode)
                    }) =>
            {
                let revision = state.borrow().mode_revision;
                state.send_modify(|chat| chat.transition(Status::Switching));
                let result = timeout(
                    Duration::from_secs(30),
                    conn.set_session_mode(acp::SetSessionModeRequest::new(
                        id.clone(),
                        mode.clone(),
                    )),
                )
                .await?;
                state.send_modify(|chat| {
                    if result.is_ok() {
                        // The adapter can report a fallback before acknowledging the request.
                        if revision == chat.mode_revision
                            && let Some(modes) = &mut chat.modes
                        {
                            modes.current_mode_id = mode.into()
                        }
                        chat.transition(Status::Ready)
                    } else {
                        chat.transition(Status::Failed)
                    }
                });
            }
            Command::Prompt { turn, text, mode }
                if !text.trim().is_empty()
                    && turn == state.borrow().turn
                    && state.borrow().status.idle()
                    && state.borrow().accepts_mode(mode.as_deref()) =>
            {
                state.send_modify(|chat| {
                    chat.turn += 1;
                    for (role, text) in [("user", text.clone()), ("assistant", String::new())] {
                        chat.messages.push(Message {
                            role,
                            text,
                            tools: BTreeMap::new(),
                            outcome: None,
                        })
                    }
                    chat.transition(Status::Streaming)
                });
                let _ = accepted.send(());
                let request = acp::PromptRequest::new(id.clone(), vec![text.into()]);
                let response = run_turn(conn, state, commands, request).await?;
                state.send_modify(|chat| {
                    let status = match response.map(|r| r.stop_reason) {
                        Ok(acp::StopReason::Cancelled) => Status::Cancelled,
                        Ok(acp::StopReason::EndTurn) if chat.status == Status::Streaming => {
                            Status::Complete
                        }
                        Ok(acp::StopReason::EndTurn) => Status::Cancelled,
                        _ => Status::Failed,
                    };
                    chat.transition(status)
                });
            }
            _ => {}
        }
    }
    Ok(())
}

async fn run_turn(
    conn: &acp::ClientSideConnection,
    state: &State,
    commands: &mut mpsc::Receiver<Input>,
    request: acp::PromptRequest,
) -> Result<acp::Result<acp::PromptResponse>> {
    let id = request.session_id.clone();
    let prompt = conn.prompt(request);
    tokio::pin!(prompt);
    loop {
        let command = tokio::select! {
            response = &mut prompt => return Ok(response),
            command = commands.recv() => command.map(|(command,_)|command),
        };
        match command {
            Some(Command::Choose { request, option }) => {
                state.send_modify(|chat| chat.choose(request, option))
            }
            Some(Command::Cancel { turn }) if turn == state.borrow().turn => {
                state.send_modify(|chat| chat.transition(Status::Cancelling));
                conn.cancel(acp::CancelNotification::new(id)).await?;
                return Ok(timeout(Duration::from_secs(15), async {
                    loop {
                        tokio::select! {
                            response = &mut prompt => return response,
                            Some(_) = commands.recv() => tracing::info!("ignored during cancellation"),
                        }
                    }
                }).await?);
            }
            None => anyhow::bail!("command channel closed"),
            _ => tracing::info!("ignored stale or busy command"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cancellation_supersedes_a_queued_permission_choice() {
        for successor in [false, true] {
            use acp::Client as _;
            let (state, _) = watch::channel(Chat {
                status: Status::Streaming,
                session: Some("session".into()),
                ..Chat::default()
            });
            let client = Client(state.clone());
            let mut decision = client.request_permission(acp::RequestPermissionRequest::new(
                "session",
                acp::ToolCallUpdate::new("write", Default::default()),
                vec![acp::PermissionOption::new(
                    "yes",
                    "Allow",
                    acp::PermissionOptionKind::AllowOnce,
                )],
            ));
            assert!(decision.as_mut().now_or_never().is_none());
            state.send_modify(|chat| {
                chat.choose(1, "yes".into());
                chat.transition(Status::Cancelling);
                if successor {
                    chat.transition(Status::Cancelled);
                    chat.turn += 1;
                    chat.transition(Status::Streaming);
                }
            });
            assert_eq!(
                decision.await.unwrap().outcome,
                acp::RequestPermissionOutcome::Cancelled
            );
        }
    }

    #[test]
    fn only_advertised_current_modes_are_usable() {
        let mut chat = Chat {
            session: Some("session".into()),
            ..Chat::default()
        };
        assert!(chat.accepts_mode(None));
        assert!(!chat.accepts_mode(Some("auto")));
        let update = acp::SessionNotification::new(
            "session",
            SessionUpdate::CurrentModeUpdate(acp::CurrentModeUpdate::new("unknown")),
        );
        chat.update(update.clone());
        assert!(!chat.accepts_mode(None));
        assert!(!chat.accepts_mode(Some("unknown")));
        chat.modes = Some(acp::SessionModeState::new(
            "default",
            vec![acp::SessionMode::new("default", "Default")],
        ));
        assert!(chat.accepts_mode(Some("default")));
        assert!(!chat.accepts_mode(None));
        chat.update(update);
        assert!(!chat.accepts_mode(Some("default")));
        assert!(!chat.accepts_mode(Some("unknown")));
    }

    #[test]
    fn interruption_only_finishes_active_tools_and_turns() {
        let mut chat = Chat {
            status: Status::Streaming,
            ..Chat::default()
        };
        let tools = [
            ("done", ToolStatus::Completed),
            ("working", ToolStatus::InProgress),
        ]
        .into_iter()
        .map(|(id, status)| {
            (
                id.into(),
                Tool {
                    title: id.into(),
                    status,
                },
            )
        })
        .collect();
        chat.messages.push(Message {
            role: "assistant",
            text: String::new(),
            tools,
            outcome: None,
        });
        chat.transition(Status::Cancelling);
        chat.transition(Status::Cancelled);
        chat.offline();
        let message = &chat.messages[0];
        assert_eq!(message.outcome, Some(Status::Cancelled));
        assert_eq!(message.tools["done"].status, ToolStatus::Completed);
        assert_eq!(message.tools["working"].status, ToolStatus::Interrupted);
    }

    #[test]
    fn only_the_originating_request_can_consume_an_advertised_choice() {
        let mut chat = Chat::default();
        let (reply, mut wait) = oneshot::channel();
        chat.pending.insert(
            2,
            Approval {
                title: "Write".into(),
                input: None,
                options: vec![acp::PermissionOption::new(
                    "yes",
                    "Allow",
                    acp::PermissionOptionKind::AllowOnce,
                )],
                reply,
            },
        );
        chat.choose(1, "yes".into());
        chat.choose(2, "unknown".into());
        assert_eq!(wait.try_recv(), Err(oneshot::error::TryRecvError::Empty));
        chat.choose(2, "yes".into());
        assert_eq!(
            wait.try_recv().unwrap(),
            acp::PermissionOptionId::new("yes")
        );
        assert!(chat.pending.is_empty());
    }
}
