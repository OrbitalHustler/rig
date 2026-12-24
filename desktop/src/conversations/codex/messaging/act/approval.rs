use super::*;
use adapter::Session;
use futures_util::{SinkExt, StreamExt};
use tokio_tungstenite::tungstenite::Message;

const COMMAND: &str = "item/commandExecution/requestApproval";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, ts_rs::TS)]
#[serde(rename_all = "lowercase")]
pub(super) enum Choice {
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

    fn permission(&mut self, db: &Connection, rig: &str, view: &View) -> Result<Live> {
        let status = &self.metadata()?["status"];
        ensure!(
            status["type"] == "active"
                && status["activeFlags"]
                    .as_array()
                    .is_some_and(|a| a.iter().any(|f| f == "waitingOnApproval")),
            "No approval waiting"
        );
        self.client.next += 1;
        self.write(json!({"id":self.client.next,"method":"thread/resume",
            "params":{"threadId":self.binding.thread,"excludeTurns":true}}))?;
        let daemon = serde_json::to_string(&self.client.daemon)?;
        let mut joined = false;
        let mut live = None;
        loop {
            let m = self.receive()?;
            if m.get("method").is_none() && m["id"] == self.client.next {
                ensure!(
                    m["result"]["thread"]["id"] == self.binding.thread,
                    "Cannot join"
                );
                joined = true;
            } else if m["method"] == COMMAND {
                ensure!(live.is_none(), "Multiple requests, answer in the terminal");
                live = Some(Live::register(db, rig, &self.binding, &daemon, view, m)?);
            } else if let Some(ref a) = live
                && a.resolved(&m)
            {
                db.execute(
                    "UPDATE approval SET resolved=unixepoch() WHERE key=?",
                    [&a.key],
                )?;
                bail!("Resolved elsewhere")
            }
            if joined && let Some(a) = live {
                return Ok(a);
            }
        }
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

pub(super) fn trial(
    mut s: Session,
    db: &mut Connection,
    rig: &str,
    view: &View,
    allow: bool,
) -> Result<()> {
    let live = s.permission(db, rig, view)?;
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
