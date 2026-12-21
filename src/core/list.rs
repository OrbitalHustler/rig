use super::*;
use rig_pages::{ConversationList, valid_uuid};
use tokio_util::sync::CancellationToken;
use transport::{Header, LIST_LIMIT as LIMIT, Request, frame, send};

const IO: Duration = Duration::from_secs(2);

pub(super) async fn listen(
    listener: UnixListener,
    owner: &Owner,
    reader: &Arc<RollbackReader>,
    checks: &Arc<journal::Checks>,
    background_stop: &CancellationToken,
    storage_stop: &CancellationToken,
) -> Result<()> {
    loop {
        let (stream, _) = tokio::select! {
            biased;
            _ = storage_stop.cancelled() => return Ok(()),
            result = listener.accept() => result?,
        };
        // Drain the admitted exchange (including verifier reap) on shutdown.
        let _ = serve_storage(owner, reader, checks, background_stop, stream).await;
    }
}

async fn serve_storage(
    owner: &Owner,
    reader: &Arc<RollbackReader>,
    checks: &Arc<journal::Checks>,
    background_stop: &CancellationToken,
    mut socket: UnixStream,
) -> Result<()> {
    peer(&socket)?;
    let request: Request = timeout(IO, frame(&mut socket)).await??;
    ensure!(valid_uuid(&request.id));
    let profile = request.header.profile();
    ensure!(*profile == owner.profile, "Wrong profile");

    let pages = matches!(request.header, Header::Pages(_));
    let private = match request.header.payload_limit() {
        Some(limit) => Some((transport::storage_peer(&socket)?, limit)),
        None => None,
    };
    timeout(IO, send(&mut socket, owner)).await??;
    let payload = if let Some((role, limit)) = private {
        Some((role, timeout(IO, read_payload(&mut socket, limit)).await??))
    } else {
        None
    };
    admission::admit(&mut socket, profile.database, pages).await?;
    let reader = Arc::clone(reader);
    let checks = Arc::clone(checks);
    let background_stop = background_stop.clone();
    let owner = owner.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<_> {
        if let Some((role, payload)) = payload {
            if matches!(request.header, Header::Read(_)) {
                let query: rig_pages::ReadQuery = serde_json::from_slice(&payload)?;
                let kind = query.kind();
                let snapshot = query.execute(&reader, role)?;
                return request.reply(owner, kind, snapshot);
            }
            let operation: rig_pages::PageOperation = serde_json::from_slice(&payload)?;
            let kind = operation.kind();
            // Storage outlives automatic checks during shutdown.
            let failed = |rig: &str, version: &str| checks.failed(rig, version);
            let value = operation.execute(
                &reader,
                role,
                (!background_stop.is_cancelled()).then_some(&failed),
            )?;
            return request.reply(owner, kind, value);
        }
        let list = reader.conversation_list(LIMIT)?;
        request.reply(owner, "conversation_list_v1", list)
    })
    .await??;
    // On failure close without sending any partial result or diagnostic.
    write_reply(socket, &bytes).await
}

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

#[tokio::main(flavor = "current_thread")]
pub(crate) async fn client(dir: &Path) -> Result<ConversationList> {
    let profile = Profile::open(dir).context("Cannot open profile")?;
    let reader = RollbackReader::open(&profile.path).context("Cannot open profile")?;
    let mut local = false;
    transport::exchange(
        Header::ListV1(profile),
        "conversation_list_v1",
        reader.file(),
        (),
        |()| {
            local = true;
            reader.conversation_list(usize::MAX)
        },
    )
    .await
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
