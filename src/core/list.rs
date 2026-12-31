use super::*;
use rig_pages::{ConversationList, valid_uuid};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use transport::{Header, LIST_LIMIT as LIMIT, Request, frame, send};

const IO: Duration = Duration::from_secs(2);

pub(super) async fn listen(
    listener: UnixListener,
    owner: &Owner,
    store: &Arc<CoreStore>,
    storage_stop: &CancellationToken,
    headless: bool,
) -> Result<()> {
    let server = Arc::new(Storage {
        headless,
        owner: owner.clone(),
        store: Arc::clone(store),
        grant: admission::grant(&owner.profile.path)
            .inspect_err(|error| eprintln!("Cannot prepare Core write access: {error}"))
            .ok(),
        stop: storage_stop.clone(),
        windows: Default::default(),
    });
    let mut clients = JoinSet::new();
    loop {
        tokio::select! {
            biased;
            _ = storage_stop.cancelled() => break,
            Some(_) = clients.join_next(), if !clients.is_empty() => (),
            result = listener.accept(), if clients.len() < 8 => {
                let (socket, _) = result?;
                clients.spawn(server.clone().serve(socket));
            },
        }
    }
    while clients.join_next().await.is_some() {}
    Ok(())
}

struct Storage {
    headless: bool,
    owner: Owner,
    store: Arc<CoreStore>,
    grant: Option<admission::Identity>,
    stop: CancellationToken,
    windows: std::sync::Mutex<
        std::collections::HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>,
    >,
}

impl Storage {
    fn execute(&self, op: rig_pages::PageOperation, role: transport::StoragePeer) -> Result<Value> {
        op.execute(&self.store, role, &|sequence, page| {
            self.store.publish(sequence, page)
        })
    }

    async fn serve(self: Arc<Self>, mut socket: UnixStream) -> Result<()> {
        peer(&socket)?;
        let request: Request = timeout(IO, frame(&mut socket)).await??;
        ensure!(valid_uuid(&request.id) && *request.header.profile() == self.owner.profile);
        let window = match request.header {
            Header::Relay(_) => {
                ensure!(self.headless);
                true
            }
            Header::Window(_) => {
                ensure!(!self.headless);
                true
            }
            _ => false,
        };
        let role = if matches!(request.header, Header::ListV1(_)) {
            None
        } else {
            Some(timeout(IO, transport::storage_peer(&socket, &request.header)).await??)
        };
        timeout(IO, send(&mut socket, &self.owner)).await??;
        let payload = if let Some(limit) = request.header.payload_limit() {
            Some(timeout(IO, read_payload(&mut socket, limit)).await??)
        } else {
            None
        };
        let grant = if window || matches!(request.header, Header::Pages(_)) {
            Some(self.grant.context("No write grant")?)
        } else {
            None
        };
        admission::admit(&mut socket, self.owner.profile.database, grant, window).await?;
        if window {
            // A relay greeting uses a stable laptop ID. Serialize replacements
            // from that laptop while permitting independent authenticated peers.
            let key = if self.headless {
                request.id
            } else {
                String::new()
            };
            let session = {
                let mut sessions = self.windows.lock().unwrap();
                sessions.retain(|_, lock| lock.strong_count() > 0);
                let entry = sessions.entry(key).or_default();
                let mutex = entry.upgrade().unwrap_or_default();
                *entry = Arc::downgrade(&mutex);
                mutex
            };
            let _guard = session.lock().await;
            return self.serve_window(socket).await;
        }
        let bytes = tokio::task::spawn_blocking(move || -> Result<_> {
            let reader = &self.store.reader;
            let owner = self.owner.clone();
            if let Some(payload) = payload {
                let role = role.context("Missing storage peer")?;
                if matches!(request.header, Header::Read(_)) {
                    let query: rig_pages::ReadQuery = serde_json::from_slice(&payload)?;
                    return request.reply(owner, query.kind(), query.execute(reader, role));
                }
                let operation: rig_pages::PageOperation = serde_json::from_slice(&payload)?;
                return request.reply(owner, operation.kind(), self.execute(operation, role));
            }
            request.reply(
                owner,
                "conversation_list_v1",
                reader.conversation_list(LIMIT),
            )
        })
        .await??;
        write_reply(socket, &bytes).await
    }
}

mod provider;
mod window;

async fn read_payload(socket: &mut UnixStream, limit: usize) -> Result<Vec<u8>> {
    let size = socket.read_u32().await? as usize;
    ensure!(size <= limit);
    let mut bytes = vec![0; size];
    socket.read_exact(&mut bytes).await?;
    Ok(bytes)
}

async fn write_reply(mut socket: UnixStream, bytes: &[u8]) -> Result<()> {
    timeout(IO, socket.write_all(bytes)).await??;
    Ok(())
}

pub(crate) fn client(dir: &Path) -> Result<ConversationList> {
    let runtime = rig_pages::runtime()?;
    let profile = Profile::open(dir).context("Cannot open profile")?;
    let reader = RollbackReader::open(&profile.path).context("Cannot open profile")?;
    let mut local = false;
    runtime
        .block_on(transport::exchange(
            Header::ListV1(profile),
            "conversation_list_v1",
            reader.file(),
            (),
            |()| {
                local = true;
                reader.conversation_list(usize::MAX)
            },
        ))
        .map_err(|(_, e)| {
            if local {
                e
            } else {
                e.context("Cannot list conversations through Core")
            }
        })
}

#[tokio::test]
async fn stalled_output_releases_the_reader() -> Result<()> {
    let (server, _silent) = UnixStream::pair()?;
    rustix::net::sockopt::set_socket_send_buffer_size(&server, 8192)?;
    let result = timeout(IO * 2, write_reply(server, &vec![0; LIMIT])).await?;
    assert!(result.is_err_and(|e| e.is::<tokio::time::error::Elapsed>()));
    Ok(())
}
