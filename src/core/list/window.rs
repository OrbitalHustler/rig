use super::*;
use futures::{SinkExt, StreamExt};
use rig_pages::PageOperation;
use tokio_util::codec::LengthDelimitedCodec;
use transport::{PAGE_LIMIT, StoragePeer, TREE_LIMIT};

#[derive(Deserialize)]
struct Call {
    id: u64,
    #[serde(flatten)]
    operation: PageOperation,
}

impl Storage {
    pub(super) async fn serve_window(self: Arc<Self>, mut socket: UnixStream) -> Result<()> {
        // The first read on a replacement socket must see all saves admitted
        // on the previous one, even if their receipts were lost.
        let _session = self.window.lock().await;
        let mut changes = self.changes.subscribe();
        let mut dashboard = self.store.dashboard_changes();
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
        let result = async {
            loop {
                let bytes = tokio::select! {
                    _ = self.stop.cancelled() => break,
                    Some(reply) = calls.join_next(), if !calls.is_empty() => {
                        let (frame, subscribe) = reply??;
                        observing |= subscribe;
                        frame
                    },
                    next = input.next(), if calls.len() < 4 => {
                        let Some(frame) = next else { break };
                        let frame = frame?;
                        let server = self.clone();
                        calls.spawn_blocking(move || -> Result<_> {
                            let Call { id, operation } = serde_json::from_slice(&frame)?;
                            let subscribe = matches!(operation, PageOperation::Dashboard);
                            let reply = match server.execute(operation, StoragePeer::Window) {
                                Ok(value) => json!({"id":id,"value":value}),
                                Err(_) => json!({"id":id,"error":true}),
                            };
                            Ok((serde_json::to_vec(&reply)?, subscribe))
                        });
                        continue;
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
        while calls.join_next().await.is_some() {}
        result
    }
}
