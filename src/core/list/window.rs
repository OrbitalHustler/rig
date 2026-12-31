use super::*;
use futures::{SinkExt, StreamExt};
use rig_pages::PageOperation;
use tokio_util::codec::LengthDelimitedCodec;
use transport::{PAGE_LIMIT, StoragePeer, TREE_LIMIT};

#[derive(Deserialize)]
struct Call {
    id: u64,
    #[serde(flatten)]
    operation: Operation,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Operation {
    Talk {
        rig: String,
        talk: rig_pages::talk::Request,
    },
    Reader(Reader),
    Asset(rig_pages::Asset),
    Provider(provider::Job),
    Storage(PageOperation),
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "op", rename_all = "camelCase", deny_unknown_fields)]
enum Reader {
    SuggestTitles { data: Value },
    SummarizeNode { data: Value },
}

impl Storage {
    pub(super) async fn serve_window(self: Arc<Self>, mut socket: UnixStream) -> Result<()> {
        let mut changes = self.store.changes();
        let mut dashboard = self.store.dashboard_changes();
        let mut activity = self.store.activity_changes();
        let mut observing = false;
        timeout(IO, socket.write_u8(b'W')).await??;
        let (read, write) = socket.into_split();
        let mut input = LengthDelimitedCodec::builder()
            .max_frame_length(PAGE_LIMIT)
            .new_read(read);
        let mut output = LengthDelimitedCodec::builder()
            .max_frame_length(TREE_LIMIT)
            .new_write(write);
        let mut calls = JoinSet::new();
        let (talk, mut news) = rig_pages::talk::window();
        let result = async {
            loop {
                let bytes = tokio::select! {
                    _ = self.stop.cancelled() => break,
                    Some(reply) = calls.join_next(), if !calls.is_empty() => {
                        let (frame, subscribe) = reply??;
                        observing |= subscribe;
                        frame
                    },
                    // The admitted sender limits ordinary calls to four. Keep
                    // reading leaves and EOF even while every call is blocked.
                    next = input.next() => {
                        let Some(frame) = next else { break };
                        let frame = frame?;
                        let server = self.clone();
                        let talk=talk.clone();
                        let runtime = tokio::runtime::Handle::current();
                        calls.spawn_blocking(move || -> Result<_> {
                            let Call { id, operation } = serde_json::from_slice(&frame)?;
                            let subscribe = matches!(operation, Operation::Storage(PageOperation::Dashboard));
                            let result=match operation {
                                Operation::Talk{rig,talk:request}=>talk.execute(&server.store,id,&rig,request),
                                Operation::Reader(reader)=>runtime.block_on(journal::suggest(serde_json::to_vec(&reader)?,server.headless)),
                                Operation::Provider(job)=>runtime.block_on(job.run(&server.owner.profile.path)),
                                Operation::Asset(asset)=>asset.execute(&server.owner.profile.path),
                                Operation::Storage(operation)=>server.execute(operation, StoragePeer::Window),
                            };
                            let reply = match result {
                                Ok(value) => json!({"id":id,"value":value}),
                                Err(_) => json!({"id":id,"error":true}),
                            };
                            Ok((serde_json::to_vec(&reply)?, subscribe))
                        });
                        continue;
                    }
                    Some(event)=news.recv()=>serde_json::to_vec(&json!({"talk":event}))?,
                    changed = activity.changed(), if observing => {
                        changed?;
                        br#"{"dashboardChanged":true}"#.to_vec()
                    }
                    changed = dashboard.changed(), if observing => {
                        changed?;
                        br#"{"dashboardChanged":true}"#.to_vec()
                    }
                    changed = changes.changed() => {
                        changed?;
                        let (sequence, page) = *changes.borrow_and_update();
                        serde_json::to_vec(&json!({"changed":sequence,"page":page}))?
                    }
                };
                timeout(IO, output.send(bytes.as_slice())).await??;
            }
            Ok(())
        }
        .await;
        talk.close();
        while calls.join_next().await.is_some() {}
        result
    }
}
