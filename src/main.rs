mod chat;
mod machine;
mod server;

use anyhow::{Context, Result, ensure};
use axum::{
    Router,
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::get,
};
use chat::{Chat, Command, Input};
use nix::{
    sys::{
        prctl,
        signal::{Signal, killpg},
        wait::waitpid,
    },
    unistd::Pid,
};
use std::{
    env, fs,
    path::PathBuf,
    process::Stdio,
    sync::atomic::{AtomicU64, Ordering},
};
use tokio::{
    net::TcpListener,
    process::Command as Process,
    signal::unix::{SignalKind, signal},
    sync::{mpsc, watch},
};
use tower_http::services::ServeDir;

#[derive(Clone)]
struct App {
    host: String,
    state: watch::Receiver<Chat>,
    commands: mpsc::Sender<Input>,
}

async fn upgrade(
    State(app): State<App>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> impl IntoResponse {
    let matches = |key: &str, value: &str| {
        headers
            .get_all(key)
            .iter()
            .map(|v| v.as_bytes())
            .eq([value.as_bytes()])
    };
    if !matches("host", &app.host) || !matches("origin", &format!("http://{}", app.host)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    ws.max_message_size(65536)
        .on_upgrade(move |socket| connect(socket, app))
}
async fn connect(mut socket: WebSocket, mut app: App) {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let connection = NEXT.fetch_add(1, Ordering::Relaxed);
    tracing::info!(connection, "open");
    app.state.mark_changed();
    loop {
        tokio::select! {
            result = app.state.changed() => {
                if result.is_err() { break }
                let Ok(json) = serde_json::to_string(&*app.state.borrow_and_update()) else { break };
                if socket.send(Message::Text(json.into())).await.is_err() { break }
            }
            message = socket.recv() => match message {
                Some(Ok(Message::Text(text))) => {
                    let Ok(command) = serde_json::from_str(&text) else { break };
                    let prompt = matches!(command, Command::Prompt { .. });
                    let (accepted, receipt) = tokio::sync::oneshot::channel();
                    if app.commands.try_send((command,accepted)).is_err() { break }
                    if prompt {
                        let reply = serde_json::json!({"accepted":receipt.await.is_ok()});
                        if socket.send(Message::Text(reply.to_string().into())).await.is_err() { break }
                    }
                }
                Some(Ok(Message::Ping(_) | Message::Pong(_))) => {}
                _ => break,
            }
        }
    }
    tracing::info!(connection, "close");
}

fn main() {
    rig_pages::install_cli_diagnostics();
    let mut args = env::args_os().skip(1);
    let live = match args.next() {
        Some(arg) if arg == "machine" => {
            std::process::exit(machine::main(env::args().skip(2).collect()))
        }
        Some(arg) if arg == "server-activate" || arg == "server-status" => {
            if let Err(e) = server::run(arg == "server-status", env::args().skip(2).collect()) {
                eprintln!("{e:#}");
                std::process::exit(1);
            }
            return;
        }
        Some(arg) if arg == "connect" => {
            if let [flag, dir] = args.collect::<Vec<_>>().as_slice()
                && flag == "--profile"
            {
                if let Err(error) = rig_pages::transport::relay(dir.as_ref()) {
                    eprintln!("Cannot connect to headless Core: {error}");
                    std::process::exit(1);
                }
                return;
            }
            eprintln!("Usage: rig connect --profile DIR");
            std::process::exit(1);
        }
        None => false,
        Some(arg) if arg == "--live" && args.next().is_none() => true,
        _ => std::process::exit(rig::cli()),
    };
    let mut announced = false;
    if let Err(error) =
        rig_pages::runtime().and_then(|rt| rt.block_on(legacy(live, &mut announced)))
    {
        if announced {
            // The startup receipt is already on stdout.
            eprintln!("{error}");
            std::process::exit(2);
        }
        std::process::exit(rig::startup_result(Err(error)));
    }
}

async fn legacy(live: bool, announced: &mut bool) -> Result<()> {
    let mut term = signal(SignalKind::terminate())?;
    let mut interrupt = signal(SignalKind::interrupt())?;
    let data = tempfile::Builder::new().prefix("rig-").tempdir_in(
        env::var_os("RIG_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(env::temp_dir),
    )?;
    let root = data.path().canonicalize()?;
    root.to_str().context("Expected a UTF-8 data directory")?;
    let instance = root.file_name().unwrap().to_string_lossy();
    let workspace = env::var_os("RIG_WORKSPACE")
        .map(PathBuf::from)
        .unwrap_or_else(|| root.join("workspace"));
    fs::create_dir_all(&workspace)?;
    let workspace = workspace.canonicalize()?;
    workspace.to_str().context("Expected a UTF-8 workspace")?;
    let reservation = fs::File::open(&workspace)?;
    reservation
        .try_lock()
        .context("workspace is in use or cannot be locked")?;
    ensure!(
        workspace.read_dir()?.next().is_none(),
        "use an empty scratch workspace"
    );
    let log = root.join("server.jsonl");
    // SDK diagnostics can contain raw frames. Only record Rig events.
    tracing_subscriber::fmt()
        .json()
        .with_writer(fs::File::create(&log)?)
        .with_env_filter("rig=info")
        .with_target(false)
        .init();
    let port = env::var("RIG_PORT")
        .unwrap_or_else(|_| "0".into())
        .parse::<u16>()?;
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port)).await?;
    let host = listener.local_addr()?.to_string();
    let agent = if live { "Claude" } else { "Simulator" };
    let mut process = if live {
        let mut p = Process::new(env::current_dir()?.join("node_modules/.bin/claude-agent-acp"));
        p.env("CLAUDE_AGENT_ACP_PROTOCOL", "v1");
        p
    } else {
        let mut p = if let Some(path) = env::var_os("RIG_AGENT") {
            Process::new(fs::canonicalize(path)?)
        } else {
            let mut p = Process::new(which::which("node")?.canonicalize()?);
            p.arg(env::current_dir()?.join("scripts/agent.mjs"));
            p
        };
        p.env_clear()
            .env("HOME", &root)
            .env("TMPDIR", &root)
            .env("PATH", "/usr/bin:/bin")
            .env("RIG_LOG", root.join("agent.jsonl"));
        p
    };
    prctl::set_child_subreaper(true)?;
    let mut child = process
        .current_dir(&workspace)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .process_group(0)
        .kill_on_drop(true)
        .spawn()?;
    let pid = child.id().unwrap();
    *announced = true;
    let code = rig::startup_result(Ok(
        serde_json::json!({"url":format!("http://{host}"),"instance":instance,"data":root,"workspace":workspace,"log":log,"agent":agent,"pid":pid}),
    ));
    ensure!(code == 0, "Cannot write startup receipt");
    let (state, rx) = watch::channel(Chat::new(&workspace, agent.into()));
    let (commands, input) = mpsc::channel(32);
    let app = Router::new()
        .route("/ws", get(upgrade))
        .fallback_service(ServeDir::new("dist"))
        .with_state(App {
            state: rx,
            commands,
            host,
        });
    let server = axum::serve(listener, app).into_future();
    tokio::pin!(server);
    let stop = async {
        tokio::select! {_=term.recv()=>{},_=interrupt.recv()=>{}}
    };
    tokio::pin!(stop);
    let _span = tracing::info_span!("instance",%instance,host="local",chat=1,pid).entered();
    let mut offline = false;
    let result = tokio::select! {
        result = &mut server => result,
        _ = &mut stop => Ok(()),
        result = chat::run(&mut child, &workspace, state.clone(), input) => {
            tracing::warn!(failed=result.is_err(), "agent disconnected");
            state.send_modify(Chat::offline);
            offline = true;
            Ok(())
        }
    };
    let group = Pid::from_raw(pid as i32);
    match killpg(group, Signal::SIGKILL) {
        Ok(()) | Err(nix::errno::Errno::ESRCH) => {}
        Err(error) => return Err(error.into()),
    }
    let exit = child.wait().await?;
    loop {
        match waitpid(Some(Pid::from_raw(-group.as_raw())), None) {
            Err(nix::errno::Errno::ECHILD) => break,
            Ok(_) | Err(nix::errno::Errno::EINTR) => continue,
            Err(error) => return Err(error.into()),
        }
    }
    tracing::info!(%exit,"reaped");
    result?;
    if offline {
        tokio::select! {result=server=>result?,_=stop=>{}}
    }
    Ok(())
}
