//! Private projections for clients with read access. No provider or workspace
//! probes until the transaction and (offline) profile lock are gone.
use super::{cli::Bound, *};
use crate::transport::{self, Header, StoragePeer};
use anyhow::bail;

#[derive(Serialize, Deserialize)]
pub enum Query {
    Binding {
        key: String,
    },
    Caller {
        root: String,
        thread: String,
        worker: Option<String>,
    },
    Pair {
        worker: String,
        coordinator: String,
    },
    Activity {
        page: i64,
        root: String,
    },
    Sidebar,
}

#[derive(Serialize, Deserialize)]
pub enum Snapshot {
    Binding(Bound),
    Caller {
        id: String,
        source: Bound,
        worker: Option<Bound>,
    },
    Pair([Bound; 2]),
    Activity(Vec<Target>),
    Sidebar(Vec<Attachment>),
}

#[derive(Serialize, Deserialize)]
pub struct Target {
    pub(super) key: String,
    pub(super) thread: String,
    pub(super) cwd: String,
    pub(super) imported: bool,
}

#[derive(Serialize, Deserialize)]
pub struct Attachment {
    number: i64,
    page: i64,
    title: String,
    name: Option<String>,
    key: String,
    nonce: String,
    pin: herdr::Pin,
    provider: String,
    session: String,
    root: String,
}

impl Query {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::Binding { .. } => "binding",
            Self::Caller { .. } => "caller",
            Self::Pair { .. } => "pair",
            Self::Activity { .. } => "activity",
            Self::Sidebar => "sidebar",
        }
    }

    fn role(&self) -> StoragePeer {
        match self {
            Self::Binding { .. } | Self::Caller { .. } | Self::Pair { .. } => StoragePeer::Cli,
            Self::Activity { .. } | Self::Sidebar => StoragePeer::Bridge,
        }
    }

    pub(super) fn read(self, store: &Store) -> Result<Snapshot> {
        let runtime = crate::runtime()?;
        let reader = RollbackReader::open(&store.path)?;
        runtime
            .block_on(transport::exchange(
                Header::Read(store.clone()),
                self.kind(),
                reader.file(),
                self,
                |query| query.execute(&reader, query.role()),
            ))
            .map_err(|(_, error)| error)
    }

    pub fn execute(&self, reader: &RollbackReader, role: StoragePeer) -> Result<Snapshot> {
        ensure!(self.role() == role, "Unauthorized read");
        let mut db = reader.connection()?;
        let tx = db.transaction()?;
        check_schema(&tx)?;
        Ok(match self {
            Self::Binding { key } => Snapshot::Binding(cli::saved_bound(&tx, key)?),
            Self::Caller {
                root,
                thread,
                worker,
            } => {
                let id = cli::unique_binding(&tx, root, thread)?;
                let (source, worker) = match worker {
                    Some(key) => {
                        let [worker, source] = Bound::saved_pair(&tx, key, &id)?;
                        ensure!(
                            worker.same_page(&source),
                            Refusal("Delegate within the same page".into())
                        );
                        (source, Some(worker))
                    }
                    None => (cli::saved_bound(&tx, &id)?, None),
                };
                Snapshot::Caller { id, source, worker }
            }
            Self::Pair {
                worker,
                coordinator,
            } => Snapshot::Pair(Bound::saved_pair(&tx, worker, coordinator)?),
            Self::Activity { page, root } => Snapshot::Activity(targets(&tx, *page, root)?),
            Self::Sidebar => Snapshot::Sidebar(attachments(&tx)?),
        })
    }
}

// Foreground reconciliation can inspect a wait registered with Core. Select
// the reader by the executing process, never by fields in that saved wait.
#[derive(Clone, Copy)]
pub enum Bindings<'a> {
    Client(&'a Store),
    Core(&'a Store, &'a RollbackReader),
}

impl Bindings<'_> {
    pub fn pair(self, worker: &str, coordinator: &str) -> Result<[Bound; 2]> {
        let query = Query::Pair {
            worker: worker.into(),
            coordinator: coordinator.into(),
        };
        let (store, result) = match self {
            Self::Client(store) => (store, query.read(store)?),
            Self::Core(store, reader) => (store, query.execute(reader, StoragePeer::Cli)?),
        };
        let Snapshot::Pair(pair) = result else {
            bail!("Expected pair")
        };
        for link in &pair {
            link.check(store)?;
        }
        Ok(pair)
    }
}

pub(super) fn helper(path: &Path) -> Result<Store> {
    let path = std::path::absolute(path)?;
    let store = Store::open(path.parent().context("Missing profile")?)?;
    ensure!(path == store.path.join("pages.sqlite"), "Wrong database");
    Ok(store)
}

// Bound aggregate input before collecting it. The transport independently
// caps the encoded receipt, including escaping and owner metadata.
fn charge(budget: &mut usize, fields: &[&str]) -> Result<()> {
    *budget = budget
        .checked_sub(128 + fields.iter().map(|s| s.len()).sum::<usize>())
        .context("Too many saved conversations")?;
    Ok(())
}

fn targets(db: &Connection, page: i64, root: &str) -> Result<Vec<Target>> {
    ensure!(visible(db, page)?, "Missing page");
    let imported = IMPORTED;
    let mut query = db.prepare(&format!(
        "SELECT rig,session,cwd,{imported} FROM conversations WHERE page=? AND provider='codex'
         AND root=? AND session IS NOT NULL ORDER BY number"
    ))?;
    let mut rows = query.query(params![page, root])?;
    let mut result = Vec::new();
    let mut budget = transport::READ_LIMIT;
    while let Some(row) = rows.next()? {
        let key = row.get_ref(0)?.as_str()?;
        let thread = row.get_ref(1)?.as_str()?;
        let imported = row.get(3)?;
        let cwd = working_directory(db, row.get_ref(2)?.as_str()?, imported)?;
        charge(&mut budget, &[key, thread, &cwd])?;
        result.push(Target {
            key: key.into(),
            thread: thread.into(),
            cwd,
            imported,
        });
    }
    Ok(result)
}

fn attachments(db: &rusqlite::Transaction<'_>) -> Result<Vec<Attachment>> {
    let source = NAMED_ROWS;
    let mut query = db.prepare(&format!(
        "SELECT number,title,rig,nonce,pin,provider,session,root,page,name FROM {source} JOIN pages ON pages.id=page
         WHERE session IS NOT NULL AND pin IS NOT NULL AND deleted IS NULL",
    ))?;
    let mut rows = query.query([])?;
    let mut result = Vec::new();
    let mut budget = transport::READ_LIMIT;
    while let Some(row) = rows.next()? {
        let key = row.get_ref(2)?.as_str()?;
        let Some(nonce) = row.get_ref(3)?.as_str_or_null()? else {
            continue;
        };
        let pin = row.get_ref(4)?.as_str()?;
        let provider = row.get_ref(5)?.as_str()?;
        let session = row.get_ref(6)?.as_str()?;
        let root = row.get_ref(7)?.as_str()?;
        let title = herdr::page_label(row.get_ref(1)?.as_str()?);
        let name = row.get_ref(9)?.as_str_or_null()?.map(herdr::page_label);
        charge(
            &mut budget,
            &[
                key,
                nonce,
                pin,
                provider,
                session,
                root,
                &title,
                name.as_deref().unwrap_or_default(),
            ],
        )?;
        let Ok(mut pin) = serde_json::from_str::<herdr::Pin>(pin) else {
            continue;
        };
        // Sidebar matching never needs authority to replay a terminal.
        pin.ticket = None;
        result.push(Attachment {
            number: row.get(0)?,
            page: row.get(8)?,
            title,
            name,
            key: key.into(),
            nonce: nonce.into(),
            pin,
            provider: provider.into(),
            session: session.into(),
            root: root.into(),
        });
    }
    Ok(result)
}

pub(crate) fn sidebar(path: &Path) -> Result<Value> {
    let store = helper(path)?;
    let database = store.path.join("pages.sqlite");
    let database = database.to_str().context("Invalid database path")?;
    let Snapshot::Sidebar(rows) = Query::Sidebar.read(&store)? else {
        bail!("Expected sidebar")
    };
    let mut result = Vec::new();
    for row in rows {
        let pin = row.pin;
        let Ok(mut display) = pin.sidebar(&row.provider, &row.session, &row.root) else {
            continue;
        };
        let args = herdr::argv(database, &row.key, &row.nonce)?;
        let Ok(Some(launch)) = pin.launch_args(&args, row.provider == "codex") else {
            continue;
        };
        display["pageId"] = row.page.to_string().into();
        if let Some(name) = row.name {
            display["name"] = name.into();
        }
        display["number"] = row.number.into();
        display["page"] = row.title.into();
        display["database"] = database.into();
        display["launch"] = json!(launch);
        display["key"] = row.key.into();
        display["nonce"] = row.nonce.into();
        result.push(display);
    }
    Ok(Value::Array(result))
}
