use super::*;
use crate::conversations::codex::listener::now;
use adapter::Session;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;
use window::{Network, Permission};

const COMMAND: &str = "item/commandExecution/requestApproval";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub enum Choice {
    Accept,
    Decline,
}

#[derive(Serialize, Deserialize)]
struct Decision {
    key: String,
    choice: Choice,
}

// Only the socket receiving this exact request owns its live capability.
struct Live {
    key: String,
    request: Value,
}

impl Live {
    fn register(
        db: &Connection,
        rig: &str,
        b: &Binding,
        daemon: &str,
        view: &View,
        request: Value,
    ) -> Result<Self> {
        let p = &request["params"];
        ensure!(
            request["method"] == COMMAND
                && (request["id"].is_i64() || request["id"].is_string())
                && p["threadId"] == b.thread
                && p["turnId"] == view.turn.as_deref().context("Missing turn")?
                && p["kind"] == "command"
                && ["itemId", "cwd", "command"]
                    .iter()
                    .all(|k| p[*k].as_str().is_some_and(|s| !s.trim().is_empty()))
                && p.get("environmentId").is_some(),
            "Answer in the terminal"
        );
        let key = db.query_one("INSERT INTO approval(key,rig,binding,daemon,request) VALUES(?,?,?,?,?)
            ON CONFLICT(rig,binding,daemon,request) DO UPDATE SET key=key WHERE resolved IS NULL RETURNING key",
            params![crate::conversations::uuid()?,rig,serde_json::to_string(b)?,daemon,
                    serde_json::to_string(&request)?],|r|r.get(0))?;
        Ok(Self { key, request })
    }

    fn decide(&self, db: &mut Connection, d: &Decision, now: i64) -> Result<()> {
        ensure!(d.key == self.key, "Request changed");
        if d.choice == Choice::Accept {
            ensure!(
                self.request["params"]["availableDecisions"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|x| x == "accept")),
                "Accept not offered"
            );
        }
        let tx = db.transaction_with_behavior(Immediate)?;
        ensure!(
            tx.execute(
                "UPDATE approval SET choice=?,decided=?
             WHERE key=? AND choice IS NULL AND resolved IS NULL",
                params![serde_json::to_value(d.choice)?.as_str(), now, self.key]
            )? == 1,
            "Already decided"
        );
        tx.commit()?;
        Ok(())
    }

    fn resolved(&self, event: &Value) -> bool {
        event["method"] == "serverRequest/resolved"
            && event["params"]["requestId"] == self.request["id"]
            && event["params"]["threadId"] == self.request["params"]["threadId"]
    }
}

impl Session {
    fn write(&mut self, message: Value) -> Result<()> {
        self.budget.wait(async {
            self.client
                .socket
                .send(Message::text(message.to_string()))
                .await?;
            Ok(())
        })
    }

    fn receive(&mut self) -> Result<Value> {
        self.budget.wait(async {
            while let Some(frame) = self.client.socket.next().await {
                if let Message::Text(text) = frame? {
                    return Ok(serde_json::from_str(&text)?);
                }
            }
            bail!("Disconnected")
        })
    }

    // Serialize the status check and immediate join with Rig's Stop. Codex
    // has no atomic conditional join. A terminal can still interrupt in between.
    pub(super) fn join_active(
        &mut self,
        approval: bool,
        mut news: impl FnMut(Value) -> Result<()>,
    ) -> Result<()> {
        let status = &self.metadata()?["status"];
        ensure!(
            status["type"] == "active"
                && (!approval
                    || status["activeFlags"]
                        .as_array()
                        .is_some_and(|a| a.iter().any(|f| f == "waitingOnApproval"))),
            "Not active"
        );
        for method in ["thread/resume", "thread/read"]
            .into_iter()
            .take(if approval { 2 } else { 1 })
        {
            self.client.next += 1;
            let mut params = json!({"threadId":self.binding.thread});
            if method == "thread/resume" {
                params["excludeTurns"] = json!(true)
            }
            self.write(json!({"id":self.client.next,"method":method,"params":params}))?;
            loop {
                let m = self.receive()?;
                if m.get("method").is_none() {
                    ensure!(
                        m["id"] == self.client.next
                            && m["result"]["thread"]["id"] == self.binding.thread,
                        "Cannot join"
                    );
                    break;
                }
                news(m)?;
            }
        }
        Ok(())
    }

    // A fresh join reissues outstanding requests. Use a following metadata
    // reply as the boundary, retaining requests received during both calls.
    fn permissions(&mut self, db: &Connection, rig: &str, view: &View) -> Result<Vec<Live>> {
        let daemon = serde_json::to_string(&self.client.daemon)?;
        let mut pending = Vec::<Live>::new();
        let binding = self.binding.clone();
        self.join_active(true, |m| {
            if m["method"] == COMMAND {
                pending.push(Live::register(db, rig, &binding, &daemon, view, m)?);
            } else if let Some(i) = pending.iter().position(|a| a.resolved(&m)) {
                db.execute(
                    "UPDATE approval SET resolved=unixepoch() WHERE key=?",
                    [pending.remove(i).key],
                )?;
            }
            Ok(())
        })?;
        ensure!(!pending.is_empty(), "Answer in the terminal");
        Ok(pending)
    }

    fn answer(&mut self, db: &Connection, live: Live) -> Result<()> {
        let choice: String = db.query_one(
            "SELECT choice FROM approval
            WHERE key=? AND resolved IS NULL AND daemon=? AND binding=?",
            params![
                live.key,
                serde_json::to_string(&self.client.daemon)?,
                serde_json::to_string(&self.binding)?
            ],
            |r| r.get(0),
        )?;
        self.write(json!({"id":live.request["id"],"result":{"decision":choice}}))?;
        loop {
            if live.resolved(&self.receive()?) {
                db.execute(
                    "UPDATE approval SET resolved=unixepoch() WHERE key=?",
                    [live.key],
                )?;
                return Ok(());
            }
        }
    }
}

#[cfg(test)]
pub(super) fn trial(
    mut s: Session,
    db: &mut Connection,
    rig: &str,
    view: &View,
    allow: bool,
) -> Result<()> {
    let live = s.permissions(db, rig, view)?.remove(0);
    let d = Decision {
        key: live.key.clone(),
        choice: if allow {
            Choice::Accept
        } else {
            Choice::Decline
        },
    };
    live.decide(db, &d, 1)?;
    ensure!(live.decide(db, &d, 2).is_err(), "Second choice accepted");
    s.answer(db, live)
}

#[test]
fn command_and_daemon_and_typed_id_all_belong_to_the_click() -> Result<()> {
    let mut db = Connection::open_in_memory()?;
    let b = super::tests::binding();
    super::tests::init(&mut db, &b)?;
    let rig = super::tests::RIG;
    let view = View {
        turn: Some("t".into()),
        change: 2,
    };
    let request = json!({"method":COMMAND,"id":5,"params":{"kind":"command","threadId":b.thread,
        "turnId":"t","itemId":"i","approvalId":null,"cwd":"/work","environmentId":null,
        "command":"printf 'hello'","availableDecisions":["accept","cancel"]}});
    let register = |db: &Connection, peer: &str, r| Live::register(db, rig, &b, peer, &view, r);
    let live = register(&db, "a", request.clone())?;
    let click = Decision {
        key: live.key.clone(),
        choice: Choice::Accept,
    };
    let mut string = request.clone();
    string["id"] = json!("5");
    let mut changed = request.clone();
    changed["params"]["command"] = json!("other");
    for new in [
        register(&db, "a", string)?,
        register(&db, "a", changed)?,
        register(&db, "b", request.clone())?,
    ] {
        assert!(new.decide(&mut db, &click, 1).is_err());
    }
    live.decide(&mut db, &click, 2)?;
    let replay = register(&db, "a", request.clone())?;
    assert_eq!(replay.key, live.key);
    assert!(replay.decide(&mut db, &click, 3).is_err());
    let mut limited = request;
    limited["params"]["availableDecisions"] = json!(["cancel"]);
    let denied = register(&db, "a", limited)?;
    assert!(
        denied
            .decide(
                &mut db,
                &Decision {
                    key: denied.key.clone(),
                    choice: Choice::Accept
                },
                3
            )
            .is_err()
    );
    Ok(())
}

pub(super) fn inspect(db: &Connection, rig: &str, current: &Current) -> Result<Vec<Permission>> {
    let mut s = lane::session(&current.binding)?;
    let mut requests = vec![];
    for live in s.permissions(db, rig, &current.view)? {
        let p = &live.request["params"];
        let answering = db.query_one(
            "SELECT choice IS NOT NULL FROM approval WHERE key=?",
            [&live.key],
            |r| r.get(0),
        )?;
        let opt = |k: &str| p[k].as_str().map(str::to_owned);
        let network = &p["networkApprovalContext"];
        requests.push(Permission::Command {
            key: live.key.clone(),
            command: p["command"].as_str().unwrap().into(),
            cwd: p["cwd"].as_str().unwrap().into(),
            reason: opt("reason"),
            environment_id: opt("environmentId"),
            network: if network.is_null() {
                None
            } else {
                Some(Network {
                    host: network["host"].as_str().context("Missing host")?.into(),
                    protocol: network["protocol"]
                        .as_str()
                        .context("Missing protocol")?
                        .into(),
                })
            },
            additional: p.get("additionalPermissions").cloned(),
            accept: p["availableDecisions"]
                .as_array()
                .is_some_and(|a| a.iter().any(|v| v == "accept")),
            answering,
        });
        if answering {
            s.answer(db, live)?
        }
    }
    Ok(requests)
}

pub(super) fn respond(
    state: lane::Observed,
    db: &mut Connection,
    rig: &str,
    key: String,
    choice: Choice,
) -> Result<()> {
    ensure!(
        state.need == Some(rig_rules::Need::Permission),
        "No permission waiting"
    );
    let mut s = lane::session(&state.current.binding)?;
    let live = s
        .permissions(db, rig, &state.current.view)?
        .into_iter()
        .find(|l| l.key == key)
        .context("Request changed")?;
    ensure!(lane::binding(db, rig)? == s.binding, "Binding changed");
    live.decide(db, &Decision { key, choice }, now() as i64)?;
    s.answer(db, live).context("Decision unconfirmed")
}
