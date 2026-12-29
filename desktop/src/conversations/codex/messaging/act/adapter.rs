use super::*;
use std::collections::BTreeMap;

pub(super) struct Session {
    pub(super) client: Client,
    pub(super) binding: Binding,
    pub(super) budget: Budget,
    folder: Option<String>,
    choice: crate::conversations::bridge::Choice,
}

impl Session {
    pub(super) fn workspace(&mut self, db: &Connection, rig: &str) -> Result<()> {
        self.choice = crate::conversations::bridge::Choice::read(db, rig)?;
        if !self.binding.imported {
            self.folder = crate::conversations::beginning::workspace(db, rig)?;
        }
        Ok(())
    }
    pub(super) fn resume_for_delivery(
        &mut self,
        db: &Connection,
        rig: &str,
        beginning: Option<i64>,
    ) -> Result<()> {
        let mut params = json!({"excludeTurns":true});
        crate::conversations::bridge::Choice::read(db, rig)?.codex(&mut params);
        if let Some(node) = beginning {
            let guidance = self.client.guidance(&self.budget, &self.binding.cwd)?;
            params["developerInstructions"] = json!(crate::conversations::beginning::instructions(
                db, rig, node, &guidance
            )?);
        }
        self.call("thread/resume", params)?;
        Ok(())
    }

    pub(super) fn open(binding: Binding) -> Result<Self> {
        let budget = Budget::new()?;
        let client = Client::open(&budget, &binding.root, Purpose::Messaging)?;
        let mut s = Self {
            client,
            binding,
            folder: None,
            choice: Default::default(),
            budget,
        };
        s.metadata()?;
        ensure!(
            !s.binding.imported || crate::profile::directory(&s.binding.cwd),
            "Invalid working directory"
        );
        Ok(s)
    }

    pub(super) fn metadata(&mut self) -> Result<Value> {
        let b = &self.binding;
        self.client.metadata(
            &self.budget,
            &b.root,
            &b.cwd,
            &b.thread,
            ThreadKind::for_link(b.imported),
        )
    }

    pub(super) fn call(&mut self, method: &str, mut args: Value) -> Result<Value> {
        if matches!(method, "thread/resume" | "turn/start")
            && let Some(folder) = &self.folder
        {
            args["runtimeWorkspaceRoots"] = json!([self.binding.cwd, folder]);
        }
        args["threadId"] = json!(self.binding.thread);
        self.budget.wait(self.client.call(method, args))
    }

    pub(super) fn latest(&mut self, agent: bool) -> Result<(Option<String>, bool)> {
        let last = self
            .client
            .latest_turn(&self.budget, &self.binding.thread)?;
        if agent {
            match last.map(|t| t.phase) {
                Some(rig_rules::Phase::UsageLimited) => {
                    bail!("Usage limited. Mathieu can resume it in Rig")
                }
                Some(rig_rules::Phase::Abandoned) => {
                    bail!("Conversation cut off, Mathieu can resume it in Rig")
                }
                Some(rig_rules::Phase::Interrupted(_)) => {
                    bail!("Conversation stopped, Mathieu can resume it in Rig")
                }
                _ => (),
            }
        }
        Ok((
            last.map(|t| t.id.to_string()),
            last.is_some_and(|t| matches!(t.phase, rig_rules::Phase::Running(_))),
        ))
    }

    fn check(&mut self, current: &Current) -> Result<()> {
        ensure!(
            current.binding == self.binding
                && self.latest(false)? == (current.view.turn.clone(), current.running),
            "Turn changed"
        );
        Ok(())
    }

    // Targeted actions must still match the turn on this connection.
    pub(super) fn prepare(&mut self, request: &Send, current: &mut Current) -> Result<()> {
        ensure!(current.binding == self.binding, "Binding changed");
        if request.mode == Mode::Now
            || (self.folder.is_some() && self.metadata()?["status"]["type"] == "notLoaded")
        {
            let mut params = json!({"excludeTurns":true});
            if !current.running {
                self.choice.codex(&mut params);
            }
            self.call("thread/resume", params)?;
        }
        let metadata = self.metadata()?;
        let loaded = matches!(metadata["status"]["type"].as_str(), Some("idle" | "active"));
        ensure!(
            loaded
                || (request.mode == Mode::Later
                    && matches!(request.source, Source::Window | Source::Again { .. })
                    && metadata["status"]["type"] == "notLoaded"),
            "Thread unavailable"
        );
        ensure!(
            metadata["canAcceptDirectInput"].is_null() || metadata["canAcceptDirectInput"] == true,
            "Input unavailable"
        );
        if matches!(request.source, Source::Window) {
            (current.view.turn, current.running) = self.latest(false)?;
        } else {
            self.check(current)?;
        }
        Ok(())
    }

    pub(super) fn submit(&mut self, permit: Permit) -> Proof {
        let Permit {
            request: r,
            expected,
            input,
            current,
        } = permit;
        if current.binding != self.binding {
            return Proof::Refused;
        }
        let mut args = json!({"clientUserMessageId":r.client,"input":input});
        let method = match r.mode {
            Mode::Later => "thread/queue/add",
            Mode::Now if current.running => {
                let Some(turn) = current.view.turn else {
                    return Proof::Refused;
                };
                args["expectedTurnId"] = json!(turn);
                args["threadId"] = json!(self.binding.thread);
                let reply = self.budget.wait(self.client.exchange("turn/steer", args));
                return match reply {
                    Ok(m) if m.get("result").is_none() && refused_steer(&m["error"], &turn) => {
                        Proof::Refused
                    }
                    Ok(m) if m.get("error").is_none() && m["result"].is_object() => Proof::Accepted,
                    _ => Proof::Checking("Steer unconfirmed".into()),
                };
            }
            Mode::Now => "turn/start",
        };
        match self.call(method, args) {
            Ok(reply) if r.mode == Mode::Later => match receipt(reply, &r.client, &expected) {
                Ok(q) => Proof::Receipt(q),
                Err(e) => Proof::Checking(e.to_string()),
            },
            Ok(_) => Proof::Accepted,
            Err(e) => Proof::Checking(e.to_string()),
        }
    }

    pub(super) fn stop(&mut self, Stop { view: shown }: Stop, current: &Current) -> Result<()> {
        ensure!(shown == current.view && current.running, "Stale stop");
        self.check(current)?;
        self.call(
            "turn/interrupt",
            json!({"turnId":shown.turn.as_ref().context("Missing turn")?}),
        )?;
        Ok(())
    }

    pub(super) fn remove(
        &mut self,
        db: &mut Connection,
        Remove { client, queue }: Remove,
    ) -> Result<bool> {
        let tx = db.transaction_with_behavior(Immediate)?;
        let n = tx.execute(
            "UPDATE attempt SET removal='requested'
             WHERE client=? AND binding=? AND queue=? AND evidence='queued'
             AND conflict IS NULL AND removal IS NULL",
            params![client, serde_json::to_string(&self.binding)?, queue],
        )?;
        ensure!(n == 1, "Queue changed");
        tx.commit()?;
        let reply = self.call("thread/queue/delete", json!({"queuedSubmissionId":queue}));
        if !reply.is_ok_and(|v| v["deleted"] == true) {
            return Ok(false);
        }
        let tx = db.transaction_with_behavior(Immediate)?;
        if tx.execute(
            "UPDATE attempt SET removal='deleted'
             WHERE client=? AND removal='requested' AND evidence!='read'",
            [&client],
        )? == 1
        {
            crate::conversations::together::delivery::removed(&tx, &client)?;
        }
        tx.commit()?;
        Ok(true)
    }

    // One scan per binding. Only a complete scan can prove absence.
    pub(super) fn observe(&mut self, see: &See, db: &mut Connection, ids: &[&str]) -> Result<()> {
        let mut wanted = BTreeMap::new();
        let mut oldest = u64::MAX;
        for &id in ids {
            let a = lookup(db, id)?.context("Unknown client")?;
            ensure!(a.binding == self.binding, "Binding changed");
            oldest = oldest.min(a.created);
            wanted.insert(id, (screenshots::input(db, &a.request)?, Proof::Miss));
        }
        let binding = &self.binding;
        let mut save = |id: &str, proof| {
            see.deciding(|live| {
                if let Some(rig) = record(db, id, binding, proof)? {
                    live.refresh(rig, &binding.thread);
                }
                Ok(())
            })
        };
        let result = (|| -> Result<()> {
            for (method, queue) in [("thread/queue/list", true), ("thread/items/list", false)] {
                self.client.pages(
                    &self.budget,
                    method,
                    if queue {
                        json!({"threadId":binding.thread})
                    } else {
                        json!({"threadId":binding.thread,"sortDirection":"desc","deferImages":true})
                    },
                    |page| {
                        let mut past = false;
                        for entry in page["data"].as_array().context("Missing messages")? {
                            let id = if queue {
                                &entry["clientUserMessageId"]
                            } else {
                                if entry["item"]["type"] != "userMessage" {
                                    continue;
                                }
                                // Only user messages date their own insertion. An older tool
                                // may have completed after the steer.
                                past |= entry["startedAtMs"]
                                    .as_u64()
                                    .is_some_and(|t| t / 1000 < oldest);
                                &entry["item"]["clientId"]
                            };
                            let Some((expected, found)) =
                                id.as_str().and_then(|id| wanted.get_mut(id))
                            else {
                                continue;
                            };
                            let next = if queue {
                                receipt(
                                    json!({"queuedSubmission":entry}),
                                    id.as_str().unwrap(),
                                    expected,
                                )
                                .map(Proof::Queue)
                            } else {
                                item(entry, expected)
                            };
                            *found = match (&*found, next) {
                                (Proof::Miss, Ok(p)) => p,
                                (Proof::Queue(_), Ok(read @ Proof::Read(..))) => read,
                                _ => Proof::Conflict,
                            };
                        }
                        if !queue {
                            // A read is exact evidence. A timeout on an older page
                            // must not delay or invalidate this client's receipt.
                            for (id, (_, proof)) in
                                wanted.extract_if(.., |_, (_, p)| matches!(p, Proof::Read(..)))
                            {
                                save(id, proof)?;
                                see.changed();
                            }
                        }
                        Ok(!past && !wanted.is_empty())
                    },
                )?;
            }
            Ok(())
        })();
        for (id, (_, proof)) in wanted {
            save(
                id,
                match &result {
                    Ok(()) => proof,
                    Err(e) => Proof::Checking(e.to_string()),
                },
            )?;
        }
        result
    }
}

fn item(entry: &Value, expected: &[Value]) -> Result<Proof> {
    let item = &entry["item"];
    ensure!(
        screenshots::matches(&item["content"], expected, item["clientId"].as_str()),
        "Input mismatch"
    );
    let turn = entry["turnId"]
        .as_str()
        .context("Missing turn ID")?
        .parse()?;
    let id = item["id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .context("Missing item ID")?;
    Ok(Proof::Read(turn, id.to_owned()))
}

// Only the two explicit precondition failures observed on Codex 0.179.0.
// A timeout, disconnect or unfamiliar error never authorizes another send.
fn refused_steer(error: &Value, expected: &str) -> bool {
    error["code"] == -32600
        && error["message"].as_str().is_some_and(|m| {
            m == "no active turn to steer"
                || m.strip_prefix(&format!("expected active turn id `{expected}` but found `"))
                    .and_then(|s| s.strip_suffix('`'))
                    .is_some_and(valid_uuid)
        })
}
