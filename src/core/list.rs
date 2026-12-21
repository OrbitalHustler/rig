use super::*;
use rig_pages::{ConversationList, valid_uuid};
use tokio_util::sync::CancellationToken;
use transport::{Header, Route, connect, frame, prove, send, verify_owner};

const LIMIT: usize = 1024 * 1024;
const IO: Duration = Duration::from_secs(2);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    owner: Owner,
    conversation_list_v1: ConversationList,
}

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
    let pid = peer(&socket)?;
    let header: Header = timeout(IO, frame(&mut socket)).await??;
    let profile = header.profile();
    ensure!(*profile == owner.profile, "Wrong profile");
    profile.verify(&profile.path)?;
    let pages = matches!(header, Header::Pages(_));
    if pages {
        transport::sibling(pid.context("Missing peer")?, "rig-pages")?;
    }
    timeout(IO, send(&mut socket, owner)).await??;
    let payload = if pages {
        Some(timeout(IO, read_pages(&mut socket)).await??)
    } else {
        None
    };
    admission::admit(&mut socket, profile.database, pages).await?;
    let reader = Arc::clone(reader);
    let owner = owner.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<_> {
        let profile = &owner.profile;
        profile.verify(&profile.path)?;
        if let Some(payload) = payload {
            let operation: rig_pages::PageOperation = serde_json::from_slice(&payload)?;
            let value = operation.execute(&reader)?;
            profile.verify(&profile.path)?;
            return Ok(serde_json::to_vec(&(owner, value))?);
        }
        let list = reader.conversation_list(LIMIT)?;
        profile.verify(&profile.path)?;
        let mut bytes = vec![0; LIMIT];
        let mut output = bytes.as_mut_slice();
        serde_json::to_writer(
            &mut output,
            &Reply {
                owner,
                conversation_list_v1: list,
            },
        )?;
        let used = LIMIT - output.len();
        bytes.truncate(used);
        Ok(bytes)
    })
    .await??;
    // On failure close without sending any partial result or diagnostic.
    write_reply(socket, &bytes).await
}

async fn read_pages(socket: &mut UnixStream) -> Result<Vec<u8>> {
    let size = socket.read_u32().await? as usize;
    ensure!(size <= transport::PAGE_LIMIT);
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
    const FAILURE: &str = "Cannot list conversations through Core";
    timeout(Duration::from_secs(4), async {
        match connect(&Header::ListV1(profile.clone()))
            .await
            .context(FAILURE)?
        {
            Route::Offline(_lock) => reader.conversation_list(usize::MAX),
            Route::Online(mut socket) => {
                prove(&mut socket, reader.file()).await.context(FAILURE)?;
                receive(socket, &profile).await.context(FAILURE)
            }
        }
    })
    .await
    .context(FAILURE)?
}

async fn receive(socket: UnixStream, profile: &Profile) -> Result<ConversationList> {
    let pid = peer(&socket)?;
    let mut bytes = Vec::new();
    timeout(IO, socket.take(LIMIT as u64 + 1).read_to_end(&mut bytes)).await??;
    let reply = decode(&bytes)?;
    verify_owner(&reply.owner, pid, profile)?;
    Ok(reply.conversation_list_v1)
}

fn decode(bytes: &[u8]) -> Result<Reply> {
    ensure!(bytes.len() <= LIMIT, "Oversized list");
    let reply: Reply =
        serde_json::from_slice(bytes).map_err(|_| anyhow::anyhow!("Invalid list"))?;
    // Serde also decodes positional arrays as structs and null as an
    // absent name. Only accept the exact object encoding emitted above.
    ensure!(
        serde_json::to_vec(&reply)? == bytes,
        "Invalid list encoding"
    );
    let rows = &reply.conversation_list_v1.conversations;
    let mut ids = std::collections::HashSet::new();
    ensure!(
        rows.iter()
            .all(|r| valid_uuid(&r.id) && ids.insert(&r.id) && r.number > 0 && r.page > 0)
            && rows.windows(2).all(|pair| pair[0].number < pair[1].number),
        "Invalid list"
    );
    Ok(reply)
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
    let good = json!({
        "owner":{"pid":1,"fd":3,"profile":{"path":"/test","directory":[1,2],"database":[1,3]}},
        "conversation_list_v1":{"conversations":[
            {"id":id,"number":1,"page":1,"title":"Title"},
            {"id":second,"number":2,"page":1,"title":"Title"}
        ]}
    });
    let encode = |value: Value| serde_json::to_vec(&serde_json::from_value::<Reply>(value)?);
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
        bad["conversation_list_v1"]["conversations"][1][field] = value;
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
    large["conversation_list_v1"]["conversations"][0]["title"] =
        "x".repeat(LIMIT + 1 - size + "Title".len()).into();
    let bytes = encode(large)?;
    assert_eq!(bytes.len(), LIMIT + 1);
    assert!(decode(&bytes).is_err());
    Ok(())
}
