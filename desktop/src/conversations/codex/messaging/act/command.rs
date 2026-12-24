//! Commands can only queue text. Core admits the CLI, then Act owns the
//! same claim and receipt as a window send.
use super::*;
use crate::{
    Bound, CoreStore, Outcome, PageOperation,
    conversations::cli::saved_bound,
    storage,
    transport::{Failure, Profile, Refusal},
};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn now_ms() -> Result<i64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

#[derive(Serialize, Deserialize)]
pub struct Delivery {
    rig: String,
    client: String,
    text: String,
    target: Bound,
}

impl Delivery {
    pub(crate) fn agent(
        profile: &Profile,
        rig: &str,
        client: &str,
        text: String,
        target: Bound,
    ) -> Result<Outcome> {
        let thread = target.thread.clone();
        let op = Self {
            rig: rig.into(),
            client: client.into(),
            text,
            target,
        };
        match storage::request(profile, PageOperation::Deliver(Box::new(op))) {
            Ok(v) if v["delivery"] == "queued" => Ok(Outcome::Success(v)),
            Ok(v) => Ok(Outcome::Uncertain(v)),
            Err((_, e)) if e.is::<Refusal>() => Err(e),
            Err((Failure::Unknown, _)) => Ok(Outcome::Uncertain(
                json!({"id":rig,"threadId":thread,"clientId":client,"delivery":"uncertain"}),
            )),
            Err((_, e)) => Err(e),
        }
    }

    pub(crate) fn execute(self, store: &CoreStore, db: &mut Connection) -> Result<Value> {
        let Self {
            rig,
            client,
            text,
            target,
        } = self;
        let lane = store.see.lanes.get(&rig);
        let _guard = lane.provider.lock().unwrap();
        store.see.deciding(|live| Ok(live.revoke(&rig)))?;
        let send = Send {
            rig: rig.clone(),
            client: client.clone(),
            text,
            mode: Mode::Later,
            source: Source::Agent {},
            reply_to: None,
        };
        let receipt = lane::deliver(
            &store.see,
            lane::observed(db, &rig)?.current,
            db,
            send,
            |tx| {
                ensure!(saved_bound(tx, &rig)? == target, "Conversation changed");
                Ok(())
            },
        )
        .map_err(|e| Refusal(e.to_string()))?;
        store.see.changed();
        let saved = lookup(db, &client)?.context("Delivery uncertain")?;
        let mut reply = json!({"id":rig,"threadId":saved.binding.thread,"clientId":client,"delivery":"uncertain"});
        if let Some(queue) = receipt {
            reply["delivery"] = json!("queued");
            reply["queueId"] = json!(queue);
        }
        Ok(reply)
    }
}
