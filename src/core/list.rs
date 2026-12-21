// Private proof only. The fixture supplies both endpoints. A peer on the
// public wake socket has no equivalent evidence of database read authority.
use super::*;
use rig_pages::{ConversationList, conversation_list, valid_uuid};
use rusqlite::Connection;

const LIMIT: usize = 1024 * 1024;
const IO: Duration = Duration::from_secs(2);

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
enum Read {
    #[serde(rename = "conversation_list_v1")]
    ListV1(Profile),
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Reply {
    owner: Owner,
    conversation_list_v1: ConversationList,
}

async fn serve_list(owner: &Owner, mut socket: UnixStream) -> Result<()> {
    peer(&socket)?;
    let Read::ListV1(profile) = timeout(IO, read(&mut socket)).await??;
    ensure!(profile == owner.profile, "Wrong profile");
    let owner = owner.clone();
    let bytes = tokio::task::spawn_blocking(move || -> Result<_> {
        let profile = &owner.profile;
        profile.verify(&profile.path)?;
        let list = conversation_list(&profile.path, LIMIT)?;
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
    timeout(IO, socket.write_all(&bytes)).await??;
    Ok(())
}

async fn request(socket: &mut UnixStream, profile: &Profile) -> Result<()> {
    let bytes = serde_json::to_vec(&Read::ListV1(profile.clone()))?;
    timeout(IO, socket.write_all(&bytes)).await??;
    socket.shutdown().await?;
    Ok(())
}

async fn receive(socket: UnixStream, profile: &Profile) -> Result<ConversationList> {
    let pid = peer(&socket)?;
    let mut bytes = Vec::new();
    timeout(IO, socket.take(LIMIT as u64 + 1).read_to_end(&mut bytes)).await??;
    ensure!(bytes.len() <= LIMIT, "Oversized list");
    let reply: Reply =
        serde_json::from_slice(&bytes).map_err(|_| anyhow::anyhow!("Invalid list"))?;
    let owner = &reply.owner;
    ensure!(
        pid == Some(std::process::id() as i32)
            && owner.pid == std::process::id()
            && &owner.profile == profile,
        "Wrong list owner"
    );
    owner.verify_lock()?;
    profile.verify(&profile.path)?;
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
    Ok(reply.conversation_list_v1)
}

async fn roundtrip(owner: &Owner) -> Result<Value> {
    let (server, mut client) = UnixStream::pair()?;
    let (served, received) = tokio::join!(serve_list(owner, server), async {
        request(&mut client, &owner.profile).await?;
        receive(client, &owner.profile).await
    });
    served?;
    Ok(serde_json::to_value(received?)?)
}

const ID: &str = "aaaaaaaa-1111-2222-3333-444444444444";
const THREAD: &str = "bbbbbbbb-1111-2222-3333-444444444444";

#[tokio::test]
async fn private_list() -> Result<()> {
    let root = tempfile::tempdir()?;
    let dir = root.path().canonicalize()?;
    let path = dir.join("pages.sqlite");
    let db = Connection::open(&path)?;
    db.execute_batch(
        "PRAGMA user_version=6;
        CREATE TABLE pages(id INTEGER PRIMARY KEY,title,body,deleted);
        CREATE TABLE conversations(rig,number,page,provider,session);
        INSERT INTO pages VALUES(1,'Title','private',NULL),(2,'Deleted','private',1);
        INSERT INTO conversations VALUES('hidden',1,2,'codex','hidden'),
        ('pending',5,1,'codex',NULL),('other',3,1,'claude','other');",
    )?;
    drop(db);
    let lock = fs::File::open(&dir)?;
    lock.try_lock()?;
    let owner = Owner {
        pid: std::process::id(),
        fd: lock.as_raw_fd(),
        profile: Profile::open(&dir)?,
    };
    let reader = Arc::new(JournalReader::open(&owner.profile.path)?);
    tokio::select! {
        biased;
        result = run_executor(owner.clone(), false, &reader) => panic!("Core stopped early: {result:?}"),
        result = exercise(&owner, &path) => result,
    }
}

async fn exercise(owner: &Owner, path: &Path) -> Result<()> {
    let profile = &owner.profile;
    let dir = &profile.path;
    let mut public = UnixStream::connect(profile.address()).await?;
    request(&mut public, profile).await?;
    assert_eq!(timeout(IO, public.read(&mut [0])).await??, 0);
    assert_eq!(roundtrip(owner).await?, json!({"conversations":[]}));
    let writer = Connection::open(path)?;
    writer.execute(
        "INSERT INTO conversations VALUES(?,4,1,'codex',?)",
        [ID, THREAD],
    )?;
    let mut expected = json!({"conversations":[{"id":ID,"number":4,"page":1,"title":"Title"}]});
    assert_eq!(roundtrip(owner).await?, expected);
    writer.execute_batch("CREATE TABLE conversation_names(rig,name);")?;
    writer.execute("INSERT INTO conversation_names VALUES(?,'Worker')", [ID])?;
    expected["conversations"][0]["name"] = "Worker".into();
    assert_eq!(roundtrip(owner).await?, expected);
    assert_eq!(
        serde_json::to_value(conversation_list(dir, usize::MAX)?)?,
        expected
    );

    let earlier = "cccccccc-1111-2222-3333-444444444444";
    writer.execute(
        "INSERT INTO conversations VALUES(?,2,1,'codex',?)",
        [earlier, "dddddddd-1111-2222-3333-444444444444"],
    )?;
    expected["conversations"]
        .as_array_mut()
        .unwrap()
        .insert(0, json!({"id":earlier,"number":2,"page":1,"title":"Title"}));
    drop(writer);
    assert_eq!(roundtrip(owner).await?, expected);
    let writer = Connection::open(path)?;
    let good = json!({"owner":owner,"conversation_list_v1":expected});
    for (field, value) in [
        ("/owner/pid", json!(0)),
        ("/owner/fd", json!(-1)),
        ("/owner/profile/database", json!([0, 0])),
        ("/conversation_list_v1/conversations/0/id", json!("private")),
    ] {
        let mut bad = good.clone();
        *bad.pointer_mut(field).unwrap() = value;
        let reply: Reply = serde_json::from_value(bad)?;
        reject(profile, serde_json::to_vec(&reply)?).await?;
    }
    let mut bad = good.clone();
    bad["conversation_list_v1"]["conversations"][0]["threadId"] = THREAD.into();
    reject(profile, serde_json::to_vec(&bad)?).await?;
    let mut truncated = serde_json::to_vec(&good)?;
    truncated.pop();
    reject(profile, truncated).await?;
    reject(profile, br#"{"private":"secret"}"#.to_vec()).await?;
    // A canonical reply one byte over the cap would otherwise be valid.
    let mut oversized = good;
    let title = &mut oversized["conversation_list_v1"]["conversations"][0]["title"];
    *title = "".into();
    let overhead = serde_json::to_vec(&oversized)?.len();
    oversized["conversation_list_v1"]["conversations"][0]["title"] =
        "x".repeat(LIMIT + 1 - overhead).into();
    let reply: Reply = serde_json::from_value(oversized)?;
    let bytes = serde_json::to_vec(&reply)?;
    assert_eq!(bytes.len(), LIMIT + 1);
    reject(profile, bytes).await?;

    for bad in [
        json!({"op":"status","profile":profile}),
        json!({"conversation_list_v1":profile,"extra":true}),
        json!({"conversation_list_v1":{"path":dir,"directory":[0,0],"database":[0,0]}}),
    ] {
        let (server, mut client) = UnixStream::pair()?;
        client.write_all(&serde_json::to_vec(&bad)?).await?;
        client.shutdown().await?;
        assert!(serve_list(owner, server).await.is_err());
        assert_eq!(client.read(&mut [0]).await?, 0);
    }

    writer.execute("DELETE FROM conversations WHERE rig=?", [earlier])?;
    writer.execute("UPDATE pages SET title=? WHERE id=1", ["x".repeat(700_000)])?;
    assert_eq!(
        roundtrip(owner).await?["conversations"][0]["title"]
            .as_str()
            .unwrap()
            .len(),
        700_000
    );
    let (server, mut client) = UnixStream::pair()?;
    socket2::SockRef::from(&server).set_send_buffer_size(8192)?;
    request(&mut client, profile).await?;
    let (held, _silent) = UnixStream::pair()?;
    let (served, stalled, checked) = tokio::join!(
        serve_list(owner, server),
        serve_list(owner, held),
        timeout(IO / 2, async {
            // First byte proves snapshot completion. Leave the rest unread.
            assert_eq!(client.read_u8().await?, b'{');
            writer.execute_batch("BEGIN EXCLUSIVE; ROLLBACK;")?;
            for query in [
                json!({"op":"status","profile":profile}),
                json!({"profile":profile,"worker":ID,"task":THREAD}),
            ] {
                let mut probe = UnixStream::connect(profile.address()).await?;
                probe.write_all(&serde_json::to_vec(&query)?).await?;
                probe.shutdown().await?;
                let reply: Value = read(&mut probe).await?;
                if query.get("op").is_some() {
                    assert_eq!(reply["Ok"], json!(owner));
                } else {
                    assert_eq!(reply, json!({"Err":"Unknown wait"}));
                }
            }
            Ok::<_, anyhow::Error>(())
        })
    );
    checked??;
    assert!(stalled.unwrap_err().is::<tokio::time::error::Elapsed>());
    assert!(served.unwrap_err().is::<tokio::time::error::Elapsed>());
    for title in ["x".repeat(LIMIT + 1), "\n".repeat(LIMIT / 2)] {
        writer.execute("UPDATE pages SET title=? WHERE id=1", [title])?;
        let (server, mut client) = UnixStream::pair()?;
        request(&mut client, profile).await?;
        assert!(serve_list(owner, server).await.is_err());
        assert_eq!(client.read(&mut [0]).await?, 0);
    }
    Ok(())
}

async fn reject(profile: &Profile, bytes: Vec<u8>) -> Result<()> {
    let (mut server, client) = UnixStream::pair()?;
    let (sent, received) = tokio::join!(
        async move { server.write_all(&bytes).await },
        receive(client, profile)
    );
    sent?;
    assert!(received.is_err_and(|e| !e.to_string().contains("private")));
    Ok(())
}
