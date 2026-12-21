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

fn reserve(db: &mut Connection, p: Preview, origin: Origin) -> Result<Reservation> {
    ensure!(
        p.page > 0 && origin.valid_key(&p.key),
        "Invalid reservation"
    );
    let (acknowledged, name) = match &origin {
        Origin::Desktop { acknowledged } => (acknowledged.as_slice(), None),
        Origin::Cli { name } => {
            ensure!(
                matches!(p.profile, Profile::Codex { .. }),
                "Invalid reservation"
            );
            (&[][..], name.as_deref().map(SavedName::cli).transpose()?)
        }
    };
    let page = p.page;
    let refuse = |message: &str| Ok(Reservation::Refused(message.into()));
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    if reserved(&tx, &p.key)? {
        return Ok(Reservation::Existing);
    }
    let (provider, account, root) = match &p.profile {
        Profile::Claude(profile) => ("claude", profile.name.as_str(), &profile.root),
        Profile::Codex { root } => ("codex", "Local", root),
    };
    // A native thread ID must never select another Codex conversation.
    // Include deleted pages for undo. bind checks the opposite write order.
    if matches!(p.profile, Profile::Codex { .. }) && native_selector(&tx, &p.key)? {
        return refuse("Request ID is already a native Codex thread ID.");
    }
    if !approved(&tx, page, acknowledged)? {
        return refuse("Check the uncertain launch before starting another conversation.");
    }
    let fresh = tx.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,provider)
         SELECT ?1,id,?3,?4,?5,?6 FROM pages WHERE id=?2 AND deleted IS NULL",
        params![p.key, page, managed_folder(page), account, root, provider],
    )?;
    if fresh == 0 {
        return refuse("Launch already handled or page unavailable. Check the list.");
    }
    if let Some(name) = name {
        save_name(&tx, &p.key, name)?;
    }
    tx.commit()?;
    Ok(Reservation::Fresh)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub enum Request {
    Inspect {
        page: i64,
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
        page: Option<i64>,
        key: String,
    },
    Rows,
    Excluded {
        root: String,
    },
    Import {
        page: i64,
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
    Delegate {
        coordinator: String,
        worker: String,
        client: String,
        expected: Box<[cli::Bound; 2]>,
    },
}

pub(crate) struct Expected {
    pub(crate) name: &'static str,
    reply: Reply,
}

enum Reply {
    Inspect,
    Reserve,
    Load(Option<i64>, String),
    Rows,
    Excluded,
    Written,
}

impl Expected {
    pub(crate) fn validate(&self, value: &Value) -> Result<()> {
        use storage::shape;
        match &self.reply {
            Reply::Inspect => ensure!(value.is_boolean()),
            Reply::Reserve => {
                shape::<Reservation>(value)?;
            }
            Reply::Load(page, key) => {
                let row = shape::<Link>(value)?;
                ensure!(&row.key == key && page.is_none_or(|id| row.page == id));
            }
            Reply::Rows => {
                shape::<Vec<Summary>>(value)?;
            }
            Reply::Excluded => {
                shape::<Vec<String>>(value)?;
            }
            Reply::Written => ensure!(value.is_null()),
        }
        Ok(())
    }
}

impl Request {
    pub(crate) fn expected(&self) -> Expected {
        let (name, reply) = match self {
            Self::Inspect { .. } => ("inspect", Reply::Inspect),
            Self::Reserve { .. } => ("reserve", Reply::Reserve),
            Self::Load { page, key } => ("load", Reply::Load(*page, key.clone())),
            Self::Rows => ("rows", Reply::Rows),
            Self::Excluded { .. } => ("excluded", Reply::Excluded),
            Self::Bind { .. } => ("bind", Reply::Written),
            Self::Discard { .. } => ("discard", Reply::Written),
            Self::Import { .. } => ("import", Reply::Written),
            Self::Attempt { .. } => ("attempt", Reply::Written),
            Self::Release { .. } => ("release", Reply::Written),
            Self::Claim { .. } => ("attachmentClaim", Reply::Written),
            Self::Enrich { .. } => ("enrich", Reply::Written),
            Self::Delegate { .. } => ("delegate", Reply::Written),
        };
        Expected { name, reply }
    }

    pub(crate) fn allowed(&self, role: crate::transport::StoragePeer) -> bool {
        use crate::transport::StoragePeer::*;
        match self {
            Self::Inspect { key, .. } => {
                matches!(role, Bridge) || key.as_deref().is_none_or(lowercase_uuid)
            }
            Self::Load { .. }
            | Self::Bind {
                provider: Provider::Codex,
                ..
            } => true,
            Self::Reserve {
                preview,
                origin: Origin::Cli { .. },
            } => matches!(role, Cli) && matches!(preview.profile, Profile::Codex { .. }),
            Self::Delegate { .. } => matches!(role, Cli),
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
        let value = storage::request(store, PageOperation::State { request: self })
            .map_err(|(_, error)| error)
            .context("Cannot verify conversation storage")?;
        Ok(serde_json::from_value(value)?)
    }

    pub(super) fn write(self, store: &Store) -> Result<()> {
        self.run(store)
    }

    pub(crate) fn apply(self, db: &mut Connection) -> Result<Value> {
        match self {
            Self::Inspect { page, key } => {
                ensure!(
                    key.as_deref().is_none_or(valid_uuid),
                    "Invalid inspection key"
                );
                let tx = db.transaction()?;
                ensure!(page > 0 && visible(&tx, page)?, "Missing page");
                return Ok(json!(match key {
                    Some(key) => reserved(&tx, &key)?,
                    None => false,
                }));
            }
            Self::Reserve { preview, origin } => return Ok(json!(reserve(db, preview, origin)?)),
            Self::Load { page, key } => return Ok(json!(load(&*db.transaction()?, page, &key)?)),
            Self::Rows => return Ok(json!(list(db)?)),
            Self::Bind {
                provider,
                key,
                session,
            } => {
                ensure!(valid_uuid(&key) && valid_uuid(&session), "Invalid binding");
                bind(db, provider, &key, &session)?;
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
                ensure!(
                    valid_uuid(&id) && Path::new(&cwd).is_absolute(),
                    "Invalid import"
                );
                codex::existing::record(db, page, &root, &id, &cwd, label.as_deref())?;
            }
            Self::Delegate {
                coordinator,
                worker,
                client,
                expected,
            } => save_delegation(db, &coordinator, &worker, &client, &expected)?,
            Self::Release { key, nonce, pin } => release(db, &key, &nonce, pin.as_deref())?,
            Self::Attempt {
                key,
                session,
                nonce,
            } => {
                ensure!(valid_uuid(&nonce), "Invalid attachment attempt");
                let changed = db.execute(
                    "UPDATE conversations SET nonce=? WHERE rig=? AND nonce IS NULL AND session=?
                     AND page IN (SELECT id FROM pages WHERE deleted IS NULL)",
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
                herdr::Pin::validate_claim(&pin, &key, &nonce, &session, previous.as_deref())?;
                let changed = db.execute(
                    "UPDATE conversations SET pin=?1 WHERE rig=?2 AND nonce=?3 AND pin IS ?4 AND session=?5
                     AND (?4 IS NULL OR provider='codex')
                     AND page IN (SELECT id FROM pages WHERE deleted IS NULL)",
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
                let mut pin = herdr::Pin::bare(&original, &key, &nonce)?;
                pin.selector = Some(selector);
                pin.ticket = ticket;
                let thread = pin.validate_evidence()?;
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
    pub(super) fn link(&self, page: Option<i64>, key: &str) -> Result<Link> {
        Request::Load {
            page,
            key: key.into(),
        }
        .run(self)
    }

    pub(super) fn bind(&self, provider: Provider, key: &str, session: &str) -> Result<()> {
        Request::Bind {
            provider,
            key: key.into(),
            session: session.into(),
        }
        .write(self)
    }

    pub(super) fn visible(&self, page: i64) -> Result<()> {
        Request::Inspect { page, key: None }.run::<bool>(self)?;
        Ok(())
    }

    pub(super) fn check(&self, row: &Link) -> Result<()> {
        self.visible(row.page)?;
        check_path(&self.path, row.page, &row.cwd, row.imported)
    }
}

fn save_delegation(
    db: &mut Connection,
    coordinator: &str,
    worker: &str,
    client: &str,
    expected: &[cli::Bound; 2],
) -> Result<()> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    let pair = cli::Bound::saved_pair(&tx, worker, coordinator)?;
    ensure!(
        valid_uuid(client) && pair[0].same_page(&pair[1]) && &pair == expected,
        "Delegation changed"
    );
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS delegations (
        coordinator TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
        worker TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
        client TEXT NOT NULL,
        PRIMARY KEY(coordinator, worker)
    ) STRICT;",
    )?;
    tx.execute(
        "INSERT INTO delegations(coordinator,worker,client) VALUES(?,?,?)
        ON CONFLICT(coordinator,worker) DO UPDATE SET client=excluded.client",
        [coordinator, worker, client],
    )?;
    tx.commit()?;
    Ok(())
}

#[test]
fn inspection_checks_keys_before_sql() -> Result<()> {
    let mut empty = Connection::open_in_memory()?;
    for key in ["", "bad"] {
        let inspect = Request::Inspect {
            page: 1,
            key: Some(key.into()),
        };
        assert_eq!(
            inspect.apply(&mut empty).unwrap_err().to_string(),
            "Invalid inspection key"
        );
    }
    let upper = "AAAAAAAA-1111-2222-3333-444444444444";
    assert!(
        Origin::Desktop {
            acknowledged: vec![]
        }
        .valid_key(upper)
    );
    assert!(!Origin::Cli { name: None }.valid_key(upper));
    Ok(())
}

#[test]
fn enrichment_keeps_the_claimed_process_alive_across_reopen() -> Result<()> {
    use std::os::unix::fs::MetadataExt;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("pages.sqlite");
    let mut pages = Pages::open(&path)?;
    pages.create("page", None)?;
    let (key, nonce, session) = (uuid()?, uuid()?, uuid()?);
    pages.0.execute(
        "INSERT INTO conversations(rig,page,cwd,account,root,session,nonce)
        VALUES(?,1,'nodes/1','demo','root',?,?)",
        [&key, &session, &nonce],
    )?;
    let pid = std::process::id();
    let start = herdr::identity(pid)?.start;
    let db = path.metadata()?;
    let mut pin = json!({"terminal":"t1","created":1,"pid":pid,"start":start,
        "binding":{"database":path,"db_dev":db.dev().to_string(),"db_ino":db.ino().to_string(),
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
    pin["start"] = json!(format!("{boot}:0{ticks}"));
    assert!(claim(&pin).apply(&mut pages.0).is_err());
    pin["start"] = json!(start);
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
    for request in [
        enrich(pin.to_string(), "abcd1234", None),
        enrich(original.clone(), "bad", None),
        enrich(original.clone(), "abcd1234", Some(uuid()?)),
    ] {
        assert!(request.apply(&mut pages.0).is_err());
    }
    drop(pages);
    let mut pages = Pages::open(&path)?;
    assert_eq!(load(&pages.0, None, &key)?.pin, Some(original.clone()));
    enrich(original, "abcd1234", None).apply(&mut pages.0)?;
    drop(pages);
    let row = load(&Pages::open(&path)?.0, None, &key)?;
    let saved: herdr::Pin = serde_json::from_str(&row.pin.unwrap())?;
    assert!(!saved.ended());
    Ok(())
}

#[test]
fn receipts_match_the_requested_operation_and_link() -> Result<()> {
    let key = uuid()?;
    let load = Request::Load {
        page: Some(1),
        key: key.clone(),
    }
    .expected();
    let row = json!({"imported": false, "key":key, "page":1, "number":1, "title":"",
        "cwd":"/fixture", "profile":{"provider":"codex","root":"/fixture"},
        "session":null, "nonce":null, "pin":null});
    load.validate(&row)?;
    for (field, replacement) in [
        ("page", json!(2)),
        ("key", json!(uuid()?)),
        ("extra", Value::Null),
    ] {
        let mut wrong = row.clone();
        wrong[field] = replacement;
        assert!(load.validate(&wrong).is_err());
    }
    let bind = Request::Bind {
        provider: Provider::Codex,
        key,
        session: uuid()?,
    }
    .expected();
    bind.validate(&Value::Null)?;
    for bad in [json!(true), json!("Fresh"), json!({}), row] {
        assert!(bind.validate(&bad).is_err());
    }
    Ok(())
}

#[test]
fn malformed_creation_inputs_never_reach_local_storage() -> Result<()> {
    let temp = tempfile::tempdir()?;
    let mut pages = Pages::open(&temp.path().join("pages.sqlite"))?;
    pages.create("page", None)?;
    let db = &mut pages.0;
    let key = "aaaaaaaa-1111-2222-3333-444444444444".to_owned();
    let reserve = |key, name| Request::Reserve {
        preview: Preview {
            key,
            page: 1,
            cwd: "/fixture".into(),
            profile: Profile::Codex {
                root: "/home".into(),
            },
        },
        origin: Origin::Cli { name },
    };
    let mut wrong = reserve(key.clone(), None);
    if let Request::Reserve { preview, .. } = &mut wrong {
        preview.profile = Profile::Claude(claude::Profile {
            name: "demo".into(),
            root: "/home".into(),
        });
    }
    assert!(wrong.apply(db).is_err());
    assert!(reserve("bad".into(), None).apply(db).is_err());
    assert!(reserve(key.to_uppercase(), None).apply(db).is_err());
    let invalid = || reserve(key.clone(), Some("worker\n".into()));
    assert!(invalid().apply(db).is_err());
    assert!(
        Request::Import {
            page: 1,
            root: "/home".into(),
            id: "bad".into(),
            cwd: "/fixture".into(),
            label: None
        }
        .apply(db)
        .is_err()
    );
    assert!(list(db)?.is_empty());
    assert!(!has_table(db, "conversation_names")?);
    assert_eq!(reserve(key.clone(), None).apply(db)?, json!("Fresh"));
    assert!(invalid().apply(db).is_err());
    assert_eq!(
        reserve(key.clone(), Some("Changed".into())).apply(db)?,
        json!("Existing")
    );
    assert_eq!(list(db)?[0].name, None);
    assert!(
        Request::Bind {
            provider: Provider::Codex,
            key: key.clone(),
            session: String::new()
        }
        .apply(db)
        .is_err()
    );
    assert!(load(db, Some(1), &key)?.session.is_none());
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
        page: 1,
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
            page: 2,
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
        load(&pages.0, Some(1), &rows[0].key)?.session.as_deref(),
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
    assert_eq!(
        load(&pages.0, Some(2), &key)?.session.as_deref(),
        Some(launched)
    );
    import("root", launched.to_ascii_lowercase()).apply(&mut pages.0)?;
    assert_eq!(list(&pages.0)?.len(), 3);
    Ok(())
}
