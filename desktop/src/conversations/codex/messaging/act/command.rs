//! Commands can only queue text. A wake also needs its permanent file
//! claim, including for waits registered before attempts existed.
use super::*;
use crate::{
    Bound, CoreStore, Outcome, PageOperation,
    conversations::cli::saved_bound,
    storage,
    transport::{Failure, Profile, Refusal},
};
use std::{
    fs,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};

pub(super) fn now_ms() -> Result<i64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}

#[derive(Serialize, Deserialize)]
pub struct Wake {
    pub worker: String,
    pub task: String,
    pub coordinator: String,
    pub turn: String,
    pub client: String,
    pub deadline: u64,
    pub links: [Bound; 2],
}

impl Wake {
    pub fn text(&self) -> String {
        format!(
            "RIGwake worker {} request {} completed turn {}",
            self.worker, self.task, self.turn
        )
    }
    pub fn claim(&self) -> Value {
        json!({"worker":self.worker,"task":self.task,"coordinator":self.coordinator,"turn":self.turn,"clientId":self.client})
    }
    fn publish(&self, dir: &Path) -> Result<()> {
        let path = dir.join(format!(".wake-{}-{}.json", self.worker, self.task));
        let mut file = tempfile::NamedTempFile::new_in(dir)?;
        serde_json::to_writer(&mut file, &self.claim())?;
        file.as_file().sync_all()?;
        file.persist_noclobber(path).map_err(|e| e.error)?;
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    }
    pub fn submit(
        self,
        profile: &Profile,
        core: Option<&CoreStore>,
        recover: bool,
    ) -> Result<Value> {
        let delivery = Delivery::Wake {
            wake: self,
            recover,
        };
        match core {
            Some(store) => delivery.execute(store, &mut store.writer()?.0),
            None => storage::request(profile, PageOperation::Deliver(Box::new(delivery)))
                .map_err(|(_, e)| e),
        }
    }
}

#[derive(Serialize, Deserialize)]
pub enum Delivery {
    Agent {
        rig: String,
        client: String,
        text: String,
        target: Bound,
        caller: Option<(String, Bound)>,
    },
    Wake {
        wake: Wake,
        recover: bool,
    },
}

impl Delivery {
    pub(crate) fn agent(
        profile: &Profile,
        rig: &str,
        client: &str,
        text: String,
        target: Bound,
        caller: Option<(String, Bound)>,
        thread: &str,
    ) -> Result<Outcome> {
        let op = Self::Agent {
            rig: rig.into(),
            client: client.into(),
            text,
            target,
            caller,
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

    fn verify(&self, db: &Connection) -> Result<()> {
        let unchanged = match self {
            Self::Agent {
                rig,
                target,
                caller: Some((id, source)),
                ..
            } => Bound::saved_pair(db, rig, id)? == [target.clone(), source.clone()],
            Self::Agent { rig, target, .. } => saved_bound(db, rig)? == *target,
            Self::Wake { wake: w, .. } => {
                Bound::saved_pair(db, &w.worker, &w.coordinator)? == w.links
            }
        };
        ensure!(unchanged, "Conversation changed");
        Ok(())
    }

    pub(crate) fn execute(self, store: &CoreStore, db: &mut Connection) -> Result<Value> {
        let send = match &self {
            Self::Agent {
                rig,
                client,
                text,
                caller,
                ..
            } => Send {
                rig: rig.clone(),
                client: client.clone(),
                text: text.clone(),
                mode: Mode::Later,
                source: Source::Agent {
                    coordinator: caller.as_ref().map(|(id, _)| id.clone()),
                },
            },
            Self::Wake { wake: w, .. } => Send {
                rig: w.coordinator.clone(),
                client: w.client.clone(),
                text: w.text(),
                mode: Mode::Later,
                source: Source::Wake {
                    coordinator: w.coordinator.clone(),
                    deadline: w.deadline.try_into()?,
                },
            },
        };
        let lane = store.see.lanes.get(&send.rig);
        let _guard = lane.provider.lock().unwrap();
        let client = send.client.clone();
        let receipt = if matches!(&self, Self::Wake { recover: true, .. }) {
            self.verify(db)?;
            let saved = lookup(db, &client)?
                .filter(|a| a.request == send)
                .context("No matching receipt")?;
            // The one definite wake refusal occurs before any outbound call.
            if saved.evidence == Evidence::Refused {
                return Ok(json!({"delivery":"expired"}));
            }
            saved.receipt()
        } else {
            let receipt = lane::deliver(
                lane::observed(db, &send.rig)?.current,
                db,
                send,
                |tx| self.verify(tx),
                || {
                    if let Self::Wake { wake, .. } = &self {
                        ensure!(now_ms()? < wake.deadline as i64, "Wake expired");
                        wake.publish(store.reader.path.parent().context("Missing profile")?)
                            .context("Could not save the local wake claim")?;
                    }
                    Ok(())
                },
            )
            .map_err(|e| Refusal(e.to_string()))?;
            store.see.changed();
            receipt
        };
        let saved = lookup(db, &client)?.context("Delivery uncertain")?;
        let r = saved.request;
        let mut reply = json!({"id":r.rig,"threadId":saved.binding.thread,"clientId":r.client,"delivery":"uncertain"});
        if let Some(queue) = receipt {
            reply["delivery"] = json!("queued");
            reply["queueId"] = json!(queue);
            if let Source::Agent {
                coordinator: Some(coordinator),
            } = r.source
            {
                reply["coordinator"] = json!(coordinator);
                let linked=db.query_one(
                    "SELECT EXISTS(SELECT 1 FROM delegations d JOIN attempt a ON a.client=d.client
                     WHERE d.coordinator=? AND d.worker=? AND a.id>=?)",
                    params![coordinator,r.rig,saved.id],|row|row.get::<_,bool>(0)).unwrap_or(false);
                reply["delegationSaved"] = json!(linked);
                if !linked {
                    reply["warning"] =
                        json!("Queued but could not confirm the delegation link. Do not resend.");
                }
            }
        }
        Ok(reply)
    }
}
