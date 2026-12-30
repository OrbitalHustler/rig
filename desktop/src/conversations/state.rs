//! Saved conversation state only. The invoking process owns every native effect.
use super::*;
use crate::{PageOperation, storage};
use serde::de::DeserializeOwned;

#[derive(Serialize, Deserialize)]
pub(super) enum Reservation {
    Fresh,
    Existing,
    Refused(String),
}

pub(super) fn reserve(
    tx: &rusqlite::Transaction<'_>,
    p: &Preview,
    acknowledged: &[String],
    name: Option<&str>,
    pilot: Option<u64>,
    draft: Option<(&str, &str)>,
) -> Result<Reservation> {
    let refuse = |message: &str| Ok(Reservation::Refused(message.into()));
    if inspect(tx, Some(&p.key), &p.nodes)? {
        return Ok(Reservation::Existing);
    }
    let (provider, account, root) = match &p.profile {
        Profile::Claude(profile) => ("claude", profile.name.as_str(), &profile.root),
        Profile::Codex { root } => ("codex", "Local", root),
    };
    // A native thread ID must never select another Codex conversation.
    if matches!(p.profile, Profile::Codex { .. }) && native_selector(tx, &p.key)? {
        return refuse("Request ID is already a native Codex thread ID.");
    }
    if !approved(tx, &p.nodes, acknowledged)? {
        return refuse("Check the uncertain launch before starting another conversation.");
    }
    if let Some((edit, text)) = draft {
        let [node] = p.nodes.as_slice() else {
            anyhow::bail!("Expected launch node")
        };
        if !visible(tx, *node)?
            || tx.execute(
                "DELETE FROM node_draft WHERE request=? AND node=? AND edit=? AND text=?",
                params![p.key, node, edit, text],
            )? != 1
        {
            return refuse("The message changed. Review it before sending.");
        }
        tx.execute(
            "UPDATE conversations SET account=?,root=?,provider=? WHERE rig=? AND session IS NULL",
            params![account, root, provider, p.key],
        )?;
        link_nodes(tx, &p.key, &p.nodes)?;
        return Ok(Reservation::Fresh);
    }
    if tx
        .prepare("SELECT 1 FROM node_draft WHERE request=?")?
        .exists([&p.key])?
    {
        return refuse("That request belongs to a draft.");
    }
    tx.execute(
        "INSERT INTO conversations(rig,cwd,account,root,provider,pilot) VALUES(?,?,?,?,?,?)",
        params![
            p.key,
            managed_folder(&p.key),
            account,
            root,
            provider,
            pilot
        ],
    )?;
    link_nodes(tx, &p.key, &p.nodes)?;
    home::place(tx, &p.key, &p.nodes, pilot)?;
    if let Some(name) = name {
        save_name(tx, &p.key, SavedName(name))?;
    }
    Ok(Reservation::Fresh)
}

#[derive(Serialize, Deserialize)]
pub enum Request {
    Inspect {
        nodes: Vec<i64>,
        key: Option<String>,
    },
    Reserve {
        preview: Preview,
        origin: Origin,
    },
    Bind {
        provider: Provider,
        key: String,
        session: String,
    },
    Discard {
        key: String,
    },
    Load {
        key: String,
    },
    Rows,
    Excluded {
        root: String,
    },
    Import {
        page: Option<i64>,
        root: String,
        id: String,
        cwd: String,
        label: Option<String>,
    },
    Attempt {
        key: String,
        session: String,
        nonce: String,
    },
    Release {
        key: String,
        nonce: String,
        pin: Option<String>,
    },
    Claim {
        key: String,
        nonce: String,
        previous: Option<String>,
        session: String,
        pin: String,
    },
    Enrich {
        key: String,
        nonce: String,
        original: String,
        selector: Selector,
        ticket: Option<String>,
        wait: Duration,
    },
}

impl Request {
    pub(crate) fn kind(&self) -> &'static str {
        match self {
            Self::Inspect { .. } => "inspect",
            Self::Reserve { .. } => "reserve",
            Self::Load { .. } => "load",
            Self::Rows => "rows",
            Self::Excluded { .. } => "excluded",
            Self::Bind { .. } => "bind",
            Self::Discard { .. } => "discard",
            Self::Import { .. } => "import",
            Self::Attempt { .. } => "attempt",
            Self::Release { .. } => "release",
            Self::Claim { .. } => "attachmentClaim",
            Self::Enrich { .. } => "enrich",
        }
    }

    pub(crate) fn allowed(&self, role: crate::transport::StoragePeer) -> bool {
        use crate::transport::StoragePeer::*;
        match self {
            Self::Inspect { .. }
            | Self::Load { .. }
            | Self::Bind {
                provider: Provider::Codex,
                ..
            } => true,
            Self::Reserve {
                preview,
                origin: Origin::Cli { .. },
            } => matches!(role, Cli) && matches!(preview.profile, Profile::Codex { .. }),
            Self::Reserve {
                origin: Origin::Desktop { .. },
                ..
            }
            | Self::Bind {
                provider: Provider::Claude,
                ..
            }
            | Self::Discard { .. }
            | Self::Rows
            | Self::Excluded { .. }
            | Self::Import { .. }
            | Self::Attempt { .. }
            | Self::Release { .. }
            | Self::Claim { .. }
            | Self::Enrich { .. } => matches!(role, Bridge),
        }
    }

    pub(super) fn run<T: DeserializeOwned>(self, store: &Store) -> Result<T> {
        let value = storage::request(store, PageOperation::State { request: self }).map_err(
            |(_, error)| {
                if error.is::<Refusal>() {
                    error
                } else {
                    error.context("Cannot verify conversation storage")
                }
            },
        )?;
        Ok(serde_json::from_value(value)?)
    }

    pub(super) fn write(self, store: &Store) -> Result<()> {
        self.run(store)
    }

    pub(crate) fn apply(self, db: &mut Connection) -> Result<Value> {
        match self {
            Self::Inspect { nodes, key } => {
                let tx = db.transaction()?;
                return Ok(json!(inspect(&tx, key.as_deref(), &nodes)?));
            }
            Self::Reserve { preview, origin } => {
                let (acknowledged, name) = match &origin {
                    Origin::Desktop { acknowledged, .. } => (acknowledged.as_slice(), None),
                    Origin::Cli { name } => (&[][..], name.as_deref()),
                };
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                let draft = match &origin {
                    Origin::Desktop {
                        first: Some(text),
                        edit,
                        ..
                    } => Some((edit.as_deref().unwrap_or_default(), text.as_str())),
                    _ => None,
                };
                let result = reserve(&tx, &preview, acknowledged, name, None, draft)?;
                if matches!(result, Reservation::Fresh)
                    && let Origin::Desktop { choice, .. } = &origin
                {
                    choice.save(&tx, &preview.key)?;
                }
                if matches!(result, Reservation::Fresh)
                    && let Origin::Desktop {
                        first: Some(text), ..
                    } = origin
                {
                    beginning::save(&tx, &preview.key, &text)?;
                }
                tx.commit()?;
                return Ok(json!(result));
            }
            Self::Load { key } => {
                return Ok(json!(load(&*db.transaction()?, &key)?));
            }
            Self::Rows => return Ok(json!(list(db)?)),
            Self::Bind {
                provider,
                key,
                session,
            } => {
                let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
                bind_and_enroll(&tx, provider, &key, &session)?;
                tx.commit()?;
            }
            Self::Discard { key } => discard_unbound(db, &key)?,
            Self::Excluded { root } => return Ok(json!(codex::existing::excluded(db, &root)?)),
            Self::Import {
                page,
                root,
                id,
                cwd,
                label,
            } => {
                return Ok(json!(codex::existing::record(
                    db,
                    page,
                    &root,
                    &id,
                    &cwd,
                    label.as_deref()
                )?));
            }

            Self::Release { key, nonce, pin } => release(db, &key, &nonce, pin.as_deref())?,
            Self::Attempt {
                key,
                session,
                nonce,
            } => {
                let changed = db.execute(
                    "UPDATE conversations SET nonce=? WHERE rig=? AND nonce IS NULL AND session=?",
                    params![nonce, key, session],
                )?;
                ensure!(changed == 1, "Attachment pending");
            }
            Self::Claim {
                key,
                nonce,
                previous,
                session,
                pin,
            } => {
                let changed = db.execute(
                    "UPDATE conversations SET pin=?1 WHERE rig=?2 AND nonce=?3 AND pin IS ?4 AND session=?5
                     AND (?4 IS NULL OR provider='codex')",
                    params![pin, key, nonce, previous, session],
                )?;
                ensure!(changed == 1, "Already claimed");
            }
            Self::Enrich {
                key,
                nonce,
                original,
                selector,
                ticket,
                wait,
            } => {
                let mut pin: herdr::Pin = serde_json::from_str(&original)?;
                pin.selector = Some(selector);
                pin.ticket = ticket;
                let thread = match &pin.selector {
                    Some(Selector::Codex(c)) => Some(c.saved_thread()),
                    _ => None,
                };
                let updated = serde_json::to_string(&pin)?;
                ensure!(
                    enrich_pin(
                        db,
                        &key,
                        &nonce,
                        &original,
                        &updated,
                        thread,
                        wait.min(Duration::from_secs(1))
                    )? == 1,
                    "Attachment changed"
                );
            }
        }
        Ok(Value::Null)
    }
}

impl Store {
    pub(super) fn link(&self, key: &str) -> Result<Link> {
        Request::Load { key: key.into() }.run(self)
    }

    pub(super) fn bind(&self, provider: Provider, key: &str, session: &str) -> Result<()> {
        Request::Bind {
            provider,
            key: key.into(),
            session: session.into(),
        }
        .write(self)
    }

    pub(super) fn visible(&self, page: Option<i64>) -> Result<()> {
        Request::Inspect {
            nodes: page.into_iter().collect(),
            key: None,
        }
        .run::<bool>(self)?;
        Ok(())
    }

    pub(super) fn check(&self, row: &Link) -> Result<()> {
        check_path(&self.path, &row.key, &row.cwd, row.imported)
    }
}

#[test]
fn enrichment_keeps_the_claimed_process_alive_across_reopen() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("pages.sqlite");
    let mut pages = Pages::open(&path)?;
    pages.create("page", None)?;
    let (key, nonce, session) = (uuid()?, uuid()?, uuid()?);
    pages.0.execute(
        "INSERT INTO conversations(rig,cwd,account,root,session,nonce)
        VALUES(?,'nodes/1','demo','root',?,?)",
        [&key, &session, &nonce],
    )?;
    let pid = std::process::id();
    let start = herdr::identity(pid)?.start;
    let mut pin = json!({"terminal":"t1","created":1,"pid":pid,"start":start,
        "binding":{"database":path,
        "key":key,"nonce":nonce,"launch_exe":std::env::current_exe()?}});
    let claim = |pin: &Value| Request::Claim {
        key: key.clone(),
        nonce: nonce.clone(),
        session: session.clone(),
        previous: None,
        pin: pin.to_string(),
    };
    let original = pin.to_string();
    let (boot, ticks) = start.split_once(':').unwrap();
    claim(&pin).apply(&mut pages.0)?;
    let enrich = |original: String, id: &str, ticket| Request::Enrich {
        key: key.clone(),
        nonce: nonce.clone(),
        original,
        selector: serde_json::from_value(json!(id)).unwrap(),
        ticket,
        wait: Duration::ZERO,
    };
    pin["start"] = json!(format!("{boot}:{}", ticks.parse::<u64>()? + 1));
    assert!(
        enrich(pin.to_string(), "abcd1234", None)
            .apply(&mut pages.0)
            .is_err()
    );
    drop(pages);
    let mut pages = Pages::open(&path)?;
    assert_eq!(load(&pages.0, &key)?.pin, Some(original.clone()));
    enrich(original, "abcd1234", None).apply(&mut pages.0)?;
    drop(pages);
    let row = load(&Pages::open(&path)?.0, &key)?;
    let saved: herdr::Pin = serde_json::from_str(&row.pin.unwrap())?;
    assert!(!saved.ended());
    Ok(())
}

#[test]
fn codex_ownership_survives_hidden_pages_in_both_write_orders() -> Result<()> {
    use crate::pages::Change;
    let temp = tempfile::tempdir()?;
    let path = temp.path().join("pages.sqlite");
    let mut pages = Pages::open(&path)?;
    pages.create("first", None)?;
    pages.create("second", None)?;
    let key = uuid()?;
    let imported = "AAAAAAAA-1111-2222-3333-444444444444";
    let launched = "BBBBBBBB-1111-2222-3333-444444444444";
    let import = |root: &str, id: String| Request::Import {
        page: Some(1),
        root: root.into(),
        id,
        cwd: "/fixture".into(),
        label: Some("Imported".into()),
    };
    let bind = |session| Request::Bind {
        provider: Provider::Codex,
        key: key.clone(),
        session,
    };
    let hide = |page| Change::Delete {
        roots: vec![page],
        expected: [page].into(),
    };
    import("Root", imported.into()).apply(&mut pages.0)?;
    pages.change(hide(1))?.unwrap();
    Request::Reserve {
        preview: Preview {
            key: key.clone(),
            nodes: vec![2],
            cwd: "/fixture".into(),
            profile: Profile::Codex {
                root: "Root".into(),
            },
        },
        origin: Origin::Cli {
            name: Some("Worker".into()),
        },
    }
    .apply(&mut pages.0)?;
    assert!(
        bind(imported.to_ascii_lowercase())
            .apply(&mut pages.0)
            .is_err()
    );
    assert!(
        Request::Discard { key: key.clone() }
            .apply(&mut pages.0)
            .is_err()
    );
    drop(pages);
    let mut pages = Pages::open(&path)?;
    pages.change(Change::Restore { id: 1 })?.unwrap();
    let rows = list(&pages.0)?;
    assert_eq!(rows.len(), 2);
    assert_eq!(
        load(&pages.0, &rows[0].key)?.session.as_deref(),
        Some(imported)
    );
    assert_eq!(rows[1].name.as_deref(), Some("Worker"));
    assert!(!rows[1].bound);

    pages.change(hide(2))?.unwrap();
    for _ in 0..2 {
        bind(launched.into()).apply(&mut pages.0)?;
    }
    assert!(
        bind(launched.to_ascii_lowercase())
            .apply(&mut pages.0)
            .is_err()
    );
    assert!(
        import("Root", launched.to_ascii_lowercase())
            .apply(&mut pages.0)
            .is_err()
    );
    pages.change(Change::Restore { id: 2 })?.unwrap();
    assert_eq!(list(&pages.0)?.len(), 2);
    assert_eq!(load(&pages.0, &key)?.session.as_deref(), Some(launched));
    import("root", launched.to_ascii_lowercase()).apply(&mut pages.0)?;
    assert_eq!(list(&pages.0)?.len(), 3);
    Ok(())
}
