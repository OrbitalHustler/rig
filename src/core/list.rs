use super::*;
use rig_pages::{ConversationList, valid_uuid};
use tokio_util::sync::CancellationToken;
use transport::{Header, LIST_LIMIT as LIMIT, Request, frame, send};

const IO: Duration = Duration::from_secs(2);

pub(super) async fn listen(
    listener: UnixListener,
    owner: &Owner,
    reader: &Arc<RollbackReader>,
    stop: &CancellationToken,
) -> Result<()> {
    loop {
        let (stream, _) = tokio::select! {
            biased;
            _ = stop.cancelled() => return Ok(()),
            result = listener.accept() => result?,
        };
        // Drain the admitted exchange (including verifier reap) on shutdown.
        let _ = serve_storage(owner, reader, stream).await;
    }
}

async fn serve_storage(
    owner: &Owner,
    reader: &Arc<RollbackReader>,
    mut socket: UnixStream,
) -> Result<()> {
    peer(&socket)?;
    let request: Request = timeout(IO, frame(&mut socket)).await??;
    ensure!(valid_uuid(&request.id));
    let profile = request.header.profile();
    ensure!(*profile == owner.profile, "Wrong profile");
    profile.verify(&profile.path)?;
    let pages = matches!(request.header, Header::Pages(_));
    let private = match request.header.payload_limit() {
        Some(limit) => Some((transport::storage_peer(&socket)?, limit)),
        None => None,
    };
    timeout(IO, send(&mut socket, owner)).await??;
    let payload = if let Some((role, limit)) = private {
        Some((
            role,
            limit,
            timeout(IO, read_payload(&mut socket, limit)).await??,
        ))
    } else {
        None
    };
    admission::admit(&mut socket, profile.database, pages).await?;
    let reader = Arc::clone(reader);
    let owner = owner.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<_> {
        owner.profile.verify(&owner.profile.path)?;
        if let Some((role, limit, payload)) = payload {
            if matches!(request.header, Header::Read(_)) {
                let query: rig_pages::ReadQuery = transport::canonical(&payload, limit)?;
                let kind = query.kind();
                let snapshot = query.execute(&reader, role)?;
                owner.profile.verify(&owner.profile.path)?;
                return request.reply(owner, kind, Ok(snapshot));
            }
            let operation: rig_pages::PageOperation = transport::canonical(&payload, limit)?;
            let kind = operation.kind();
            owner.profile.verify(&owner.profile.path)?;
            let value = operation.execute(&reader, role)?;
            owner.profile.verify(&owner.profile.path)?;
            return request.reply(owner, kind, value);
        }
        let list = reader.conversation_list(LIMIT)?;
        owner.profile.verify(&owner.profile.path)?;
        request.reply(owner, "conversation_list_v1", Ok(list))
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
            reader.conversation_list(usize::MAX).map(Ok)
        },
        |result| match result {
            Ok(list) => validate(list),
            Err(_) => anyhow::bail!("Invalid list rejection"),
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

fn validate(list: &ConversationList) -> Result<()> {
    let rows = &list.conversations;
    let mut ids = std::collections::HashSet::new();
    ensure!(
        rows.iter()
            .all(|r| valid_uuid(&r.id) && ids.insert(&r.id) && r.number > 0 && r.page > 0)
            && rows.windows(2).all(|pair| pair[0].number < pair[1].number),
        "Invalid list"
    );
    Ok(())
}

#[tokio::test]
async fn stalled_output_releases_the_reader() -> Result<()> {
    let (server, _silent) = UnixStream::pair()?;
    rustix::net::sockopt::set_socket_send_buffer_size(&server, 8192)?;
    let result = timeout(IO * 2, write_reply(server, &vec![0; LIMIT])).await?;
    assert!(result.is_err_and(|e| e.is::<tokio::time::error::Elapsed>()));
    Ok(())
}

#[test]
fn only_complete_canonical_public_rows() -> Result<()> {
    let id = "aaaaaaaa-1111-2222-3333-444444444444";
    let second = "bbbbbbbb-1111-2222-3333-444444444444";
    let good = json!({"conversations":[
        {"id":id,"number":1,"page":1,"title":"Title"},
        {"id":second,"number":2,"page":1,"title":"Title"}
    ]});
    let encode =
        |value: Value| serde_json::to_vec(&serde_json::from_value::<ConversationList>(value)?);
    let decode = |bytes: &[u8]| -> Result<()> {
        let list: ConversationList = transport::canonical(bytes, LIMIT)?;
        validate(&list)
    };
    let mut bytes = encode(good.clone())?;
    decode(&bytes)?;
    bytes.pop();
    assert!(decode(&bytes).is_err());
    for (field, value) in [
        ("id", json!(id)),
        ("id", json!("private")),
        ("page", json!(0)),
        ("number", json!(1)),
    ] {
        let mut bad = good.clone();
        bad["conversations"][1][field] = value;
        assert!(decode(&encode(bad)?).is_err());
    }
    for extra in [r#""threadId":"private","#, r#""name":null,"#] {
        let bad = String::from_utf8(encode(good.clone())?)?.replacen(
            r#""id":"#,
            &format!(r#"{extra}"id":"#),
            1,
        );
        assert!(decode(bad.as_bytes()).is_err_and(|e| !e.to_string().contains("private")));
    }
    let mut large = good;
    let size = encode(large.clone())?.len();
    large["conversations"][0]["title"] = "x".repeat(LIMIT + 1 - size + "Title".len()).into();
    let bytes = encode(large)?;
    assert_eq!(bytes.len(), LIMIT + 1);
    assert!(decode(&bytes).is_err());
    Ok(())
}
