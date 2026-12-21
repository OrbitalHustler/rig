mod claude;
pub(crate) mod cli;
pub(crate) mod codex;
pub(crate) use codex::activity;
mod command;
mod herdr;
pub(crate) mod journal;
pub(crate) mod state;
use crate::{profile, transport::Profile as Store};
use state::{Request as State, Reservation};

use crate::pages::{Pages, visible};
use anyhow::{Context, Result, ensure};
use codex::Lookup;
use command::Budget;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    env, fs,
    os::unix::{fs::DirBuilderExt, process::CommandExt},
    path::Path,
    time::Duration,
};

#[derive(Default, Deserialize, Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    #[default]
    Claude,
    Codex,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(tag = "provider", rename_all = "lowercase")]
enum Profile {
    Claude(claude::Profile),
    Codex { root: String },
}

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(untagged)] // Legacy Claude pins contain a bare selector string.
pub enum Selector {
    Claude(claude::Selector),
    Codex(codex::Selector),
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Preview {
        #[serde(default)]
        provider: Provider,
    },
    Start {
        preview: Preview,
        #[serde(default)]
        acknowledged: Vec<String>,
    },
    Check {
        key: String,
    },
    Open {
        key: String,
    },
    Browse,
    Link {
        selection: codex::existing::Selection,
    },
    List,
}
#[derive(Clone, Deserialize, Serialize)]
pub struct Preview {
    key: String,
    page: i64,
    cwd: String,
    profile: Profile,
}
pub fn valid_uuid(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, c)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                c == b'-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}
pub fn uuid() -> Result<String> {
    Ok(fs::read_to_string("/proc/sys/kernel/random/uuid")?
        .trim()
        .into())
}

#[derive(Serialize, Deserialize)]
pub struct Summary {
    number: i64,
    key: String,
    page: i64,
    cwd: String,
    profile: String,
    provider: String,
    bound: bool,
    imported: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    delegations: BTreeMap<String, String>,
}

fn label_control(c: char) -> bool {
    c.is_control()
        || matches!(c, '\u{061c}' | '\u{200e}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

fn lowercase_uuid(key: &str) -> bool {
    valid_uuid(key) && !key.bytes().any(|b| b.is_ascii_uppercase())
}

struct SavedName<'a>(&'a str);

impl<'a> SavedName<'a> {
    const LIMIT: usize = 96;

    fn cli(raw: &'a str) -> Result<Self> {
        Self::check(raw, raw.trim())
    }

    fn imported(snapshot: &'a str) -> Result<Self> {
        // The adapter already normalized and truncated this label.
        Self::check(snapshot, snapshot)
    }

    fn check(raw: &str, value: &'a str) -> Result<Self> {
        ensure!(
            !raw.chars()
                .any(|c| label_control(c) || matches!(c, '\u{2028}' | '\u{2029}'))
                && !value.trim().is_empty()
                && value.chars().count() <= Self::LIMIT,
            "Expected a single-line name of 1 to {} characters",
            Self::LIMIT
        );
        Ok(Self(value))
    }
}

fn save_name(tx: &rusqlite::Transaction<'_>, key: &str, name: SavedName<'_>) -> Result<()> {
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS conversation_names (
            rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
            name TEXT NOT NULL
        ) STRICT;",
    )?;
    tx.execute(
        "INSERT INTO conversation_names(rig,name) VALUES(?,?)",
        params![key, name.0],
    )?;
    Ok(())
}

// Consult sqlite_schema inside the row snapshot. SQLite column metadata
// can use a cached schema without starting a read.
fn has_table(db: &Connection, name: &str) -> rusqlite::Result<bool> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE name=? AND type='table')",
        [name],
        |r| r.get(0),
    )
}

fn named_rows(tx: &rusqlite::Transaction<'_>) -> Result<&'static str> {
    let named = has_table(tx, "conversation_names")?;
    Ok(if named {
        "conversations LEFT JOIN conversation_names USING(rig)"
    } else {
        "(SELECT *, NULL AS name FROM conversations)"
    })
}

// Older schema 6 profiles have no imports. Use within the row snapshot.
fn imported_sql(db: &Connection) -> Result<&'static str> {
    Ok(if has_table(db, "codex_imports")? {
        "rig IN (SELECT rig FROM codex_imports)"
    } else {
        "0"
    })
}

fn managed_folder(page: i64) -> String {
    format!("nodes/{page}")
}

// A saved folder is only an assertion about the page ID. Imported links
// instead retain the exact independently selected absolute path.
fn working_directory(db: &Connection, page: i64, saved: &str, imported: bool) -> Result<String> {
    if imported {
        ensure!(Path::new(saved).is_absolute(), "Expected absolute import");
        return Ok(saved.into());
    }
    ensure!(
        page > 0 && saved == managed_folder(page),
        "Invalid managed directory"
    );
    Ok(profile_directory(db)?
        .join(saved)
        .to_str()
        .context("Invalid directory")?
        .into())
}

fn check_directory(db: &Connection, page: i64, cwd: &str, imported: bool) -> Result<()> {
    ensure!(visible(db, page)?, "Missing page");
    check_path(profile_directory(db)?, page, cwd, imported)
}

fn check_path(root: &Path, page: i64, cwd: &str, imported: bool) -> Result<()> {
    if imported {
        ensure!(profile::directory(cwd), "Invalid external directory");
    } else {
        ensure!(node_path(root, page, false)? == cwd, "Directory changed");
    }
    Ok(())
}

pub fn list(db: &Connection) -> Result<Vec<Summary>> {
    let tx = db.unchecked_transaction()?;
    let source = named_rows(&tx)?;
    let imported = imported_sql(&tx)?;
    let mut outgoing = HashMap::<String, BTreeMap<String, String>>::new();
    if has_table(&tx, "delegations")? {
        let mut query = tx.prepare("SELECT coordinator,worker,client FROM delegations")?;
        let mut records = query.query([])?;
        while let Some(record) = records.next()? {
            outgoing
                .entry(record.get(0)?)
                .or_default()
                .insert(record.get(1)?, record.get(2)?);
        }
    }
    let mut query = tx.prepare(&format!(
        "SELECT number,rig,page,cwd,account,session IS NOT NULL,provider,name,{imported} FROM {source} ORDER BY number"
    ))?;
    let rows = query.query_map([], |r| {
        let key: String = r.get(1)?;
        Ok(Summary {
            delegations: outgoing.remove(&key).unwrap_or_default(),
            number: r.get(0)?,
            key,
            page: r.get(2)?,
            cwd: r.get(3)?,
            profile: r.get(4)?,
            bound: r.get(5)?,
            provider: r.get(6)?,
            name: r.get(7)?,
            imported: r.get(8)?,
        })
    })?;
    let mut summaries = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    for row in &mut summaries {
        // Keep damaged rows visible without granting access to their paths.
        if let Ok(cwd) = working_directory(db, row.page, &row.cwd, row.imported) {
            row.cwd = cwd;
        }
    }
    Ok(summaries)
}

fn profile_directory(db: &Connection) -> Result<&Path> {
    Path::new(db.path().context("Missing database")?)
        .parent()
        .context("Missing profile")
}

// Page IDs survive deletion and undo. Neither tree position nor title
// participates in the filesystem layout.
fn node_path(root: &Path, page: i64, create: bool) -> Result<String> {
    let mut path = root.to_owned();
    for component in ["nodes", &page.to_string()] {
        path.push(component);
        if create
            && let Err(error) = fs::DirBuilder::new().mode(0o700).create(&path)
            && error.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err(error.into());
        }
        ensure!(path.symlink_metadata()?.is_dir(), "Invalid page directory");
    }
    ensure!(path.canonicalize()? == path, "Redirected page directory");
    Ok(path.to_str().context("Invalid path")?.into())
}

#[derive(Serialize, Deserialize)]
struct Link {
    imported: bool,
    key: String,
    page: i64,
    number: i64,
    title: String,
    cwd: String,
    profile: Profile,
    session: Option<String>,
    nonce: Option<String>,
    pin: Option<String>,
}
fn load(db: &Connection, page: Option<i64>, key: &str) -> Result<Link> {
    let mut link = db.query_row(
        "SELECT number,cwd,account,root,session,nonce,pin,p.title,provider,page
         FROM conversations c JOIN pages p ON p.id=c.page
         WHERE rig=?1 AND (?2 IS NULL OR page=?2) AND deleted IS NULL",
        params![key, page],
        |r| {
            Ok(Link {
                imported: false,
                key: key.into(),
                number: r.get(0)?,
                cwd: r.get(1)?,
                profile: match r.get::<_, String>(8)?.as_str() {
                    "claude" => Profile::Claude(claude::Profile {
                        name: r.get(2)?,
                        root: r.get(3)?,
                    }),
                    "codex" => Profile::Codex { root: r.get(3)? },
                    _ => return Err(rusqlite::Error::InvalidQuery),
                },
                page: r.get(9)?,
                session: r.get(4)?,
                nonce: r.get(5)?,
                pin: r.get(6)?,
                title: r.get(7)?,
            })
        },
    )?;
    if matches!(link.profile, Profile::Codex { .. }) {
        let imported = imported_sql(db)?;
        link.imported = db.query_row(
            &format!("SELECT {imported} FROM conversations WHERE rig=?"),
            [key],
            |r| r.get(0),
        )?;
    }
    link.cwd = working_directory(db, link.page, &link.cwd, link.imported)?;
    Ok(link)
}

fn bind(db: &Connection, provider: Provider, key: &str, session: &str) -> Result<()> {
    let provider = match provider {
        Provider::Claude => "claude",
        Provider::Codex => "codex",
    };
    // Include hidden pages. Codex selectors are global, native ownership is per root.
    ensure!(
        db.execute(
            "UPDATE conversations AS target SET session=?1
             WHERE target.rig=?2 AND target.provider=?3
               AND (target.session IS NULL OR target.session=?1)
               AND (target.provider!='codex' OR NOT EXISTS(
                   SELECT 1 FROM conversations AS other
                   WHERE other.provider='codex' AND (
                       other.rig=?1 COLLATE NOCASE OR
                       (other.root=target.root AND other.rig!=target.rig
                        AND other.session=?1 COLLATE NOCASE)
                   )
               ))",
            params![session, key, provider]
        )? == 1,
        "Binding changed"
    );
    Ok(())
}

#[derive(Deserialize, Serialize)]
pub enum Origin {
    Desktop { acknowledged: Vec<String> },
    Cli { name: Option<String> },
}

impl Origin {
    fn valid_key(&self, key: &str) -> bool {
        match self {
            Self::Desktop { .. } => valid_uuid(key),
            Self::Cli { .. } => lowercase_uuid(key),
        }
    }
}

fn start(store: &Store, b: &Budget, page: i64, p: &Preview, origin: Origin) -> Result<Launch> {
    let refuse = |message: &str| Ok(Launch::Refused(message.into()));
    ensure!(page == p.page, "Page changed");
    ensure!(origin.valid_key(&p.key), "Invalid reservation");
    let replay: bool = State::Inspect {
        page,
        key: Some(p.key.clone()),
    }
    .run(store)?;
    let create = matches!(origin, Origin::Cli { .. }) && !replay;
    if node_path(&store.path, page, create).as_ref().ok() != Some(&p.cwd) {
        return refuse("Page directory changed. Review the launch again.");
    }
    enum Prepared<'a> {
        Claude(&'a claude::Profile, Box<std::process::Command>),
        Codex(Box<codex::Client>, String),
    }
    let prepared = match &p.profile {
        Profile::Claude(profile) => {
            if claude::resolve(b, &p.cwd, None).as_ref().ok() != Some(profile) {
                return refuse("Page directory or CCAM account changed. Review the launch again.");
            }
            let Ok(cmd) = claude::prepare(b, &p.cwd, profile, &p.key) else {
                return refuse("Could not verify the CCAM account. Nothing was launched.");
            };
            Prepared::Claude(profile, Box::new(cmd))
        }
        Profile::Codex { root } => {
            // A saved request only verifies its receipt. Recheck under the
            // write transaction below in case another caller wins during setup.
            if replay {
                return codex_receipt(store, b, p);
            }
            let mut client = match codex::Client::interactive(b, root) {
                Ok(client) => client,
                Err(e) => {
                    return refuse(&format!(
                        "{} No conversation was started.",
                        codex::message(&e, "Check the Codex home and shared daemon.")
                    ));
                }
            };
            let Ok(guidance) = client.guidance(b, &p.cwd, &origin) else {
                return refuse(
                    "Check the Rig executable and Codex instructions. No conversation was started.",
                );
            };
            Prepared::Codex(Box::new(client), guidance)
        }
    };
    let reservation = State::Reserve {
        preview: p.clone(),
        origin,
    }
    .run(store)?;
    match reservation {
        Reservation::Existing => {
            return match p.profile {
                Profile::Codex { .. } => codex_receipt(store, b, p),
                Profile::Claude(_) => refuse("Launch already handled. Check the list."),
            };
        }
        Reservation::Refused(message) => return Ok(Launch::Refused(message)),
        Reservation::Fresh => (),
    }
    // Only the winner of the durable insert may cross the launch boundary.
    let outcome = match prepared {
        Prepared::Claude(profile, cmd) => claude::start(store, b, &p.cwd, &p.key, profile, *cmd),
        Prepared::Codex(client, guidance) => match b.wait(client.start(&p.cwd, &p.key, guidance)) {
            Ok(id) => Launch::Bound(id),
            Err(_) => Launch::Uncertain(
                "Codex launch uncertain. Inspect Codex before starting another conversation. No automatic retry.",
            ),
        },
    };
    match outcome {
        Launch::Bound(session) => {
            let provider = match p.profile {
                Profile::Claude(_) => Provider::Claude,
                Profile::Codex { .. } => Provider::Codex,
            };
            if store.bind(provider, &p.key, &session).is_err() {
                return Ok(Launch::BindingUnconfirmed(session));
            }
            if matches!(provider, Provider::Codex) {
                // Even deletion or a read failure here cannot undo dispatch.
                return Ok(
                    codex_receipt(store, b, p).unwrap_or(Launch::Uncertain(HISTORY_UNVERIFIED))
                );
            }
            Ok(Launch::Bound(session))
        }
        Launch::Refused(message) if matches!(p.profile, Profile::Claude(_)) => {
            State::Discard { key: p.key.clone() }.write(store)?;
            Ok(Launch::Refused(message))
        }
        Launch::Refused(_) | Launch::Uncertain(_) | Launch::BindingUnconfirmed(_) => Ok(outcome),
    }
}

fn native_selector(db: &Connection, key: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE provider='codex' AND session=? COLLATE NOCASE)",
        [key], |row| row.get::<_,bool>(0),
    )?)
}

fn reserved(db: &Connection, key: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM conversations WHERE rig=?)",
        [key],
        |r| r.get(0),
    )?)
}

// A desktop confirmation cannot authorize an attempt that arrived since preview.
fn approved(db: &Connection, page: i64, acknowledged: &[String]) -> Result<bool> {
    let mut q = db.prepare(
        "SELECT rig FROM conversations WHERE page=? AND session IS NULL ORDER BY number",
    )?;
    let pending = q
        .query_map([page], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(pending.is_empty() || pending == acknowledged)
}

const HISTORY_UNVERIFIED: &str = "Codex ID saved. Rig could not verify the thread history. Keep the daemon running and choose Check before opening.";

fn codex_receipt(store: &Store, b: &Budget, p: &Preview) -> Result<Launch> {
    let link = store
        .link(Some(p.page), &p.key)
        .context("Request belongs to another or deleted page")?;
    let (Profile::Codex { root }, Profile::Codex { root: expected }) = (&link.profile, &p.profile)
    else {
        anyhow::bail!("Request belongs to another provider");
    };
    ensure!(
        !link.imported && link.cwd == p.cwd && root == expected,
        "Request belongs to another launch"
    );
    let Some(session) = &link.session else {
        return Ok(Launch::Uncertain(
            "Codex launch pending or uncertain. No new launch attempted.",
        ));
    };
    if !valid_uuid(session)
        || session == &p.key
        || link.lookup(store, b, session, Lookup::Verify).is_err()
    {
        return Ok(Launch::Uncertain(HISTORY_UNVERIFIED));
    }
    Ok(Launch::Bound(session.clone()))
}

enum Launch {
    Bound(String),
    BindingUnconfirmed(String),
    Refused(String),
    Uncertain(&'static str),
}

fn discard_unbound(db: &Connection, key: &str) -> Result<()> {
    ensure!(
        db.execute(
            "DELETE FROM conversations WHERE rig=? AND provider='claude' AND session IS NULL",
            [key]
        )? == 1,
        "Launch changed"
    );
    Ok(())
}

// Release only the exact state we observed. A delayed result must not
// clear a later attempt or a helper claim that arrived in the meantime.
fn release(db: &Connection, key: &str, nonce: &str, pin: Option<&str>) -> Result<()> {
    let cleared = db.execute(
        "UPDATE conversations SET nonce=NULL,pin=NULL WHERE rig=? AND nonce=? AND pin IS ?",
        params![key, nonce, pin],
    )?;
    ensure!(cleared == 1, "Attachment changed");
    Ok(())
}

impl Link {
    fn lookup(&self, store: &Store, b: &Budget, session: &str, reason: Lookup) -> Result<Selector> {
        store.check(self)?;
        let selector = match &self.profile {
            Profile::Claude(p) => Selector::Claude(claude::live(b, &self.cwd, p, session)?),
            Profile::Codex { root } => {
                Selector::Codex(codex::lookup(b, root, self, session, reason)?)
            }
        };
        store.verify(&store.path)?;
        Ok(selector)
    }
}

fn visit(store: &Store, b: &Budget, page: i64, key: &str, open: bool) -> Result<&'static str> {
    let row = store.link(Some(page), key)?;
    let session = match (&row.session, &row.profile) {
        (Some(s), _) => s.clone(),
        (None, Profile::Codex { .. }) => {
            return Ok(
                "Codex launch still uncertain. Inspect native sessions. Rig cannot recover a missing thread ID.",
            );
        }
        (None, Profile::Claude(p)) => {
            let Ok(s) = store
                .check(&row)
                .and_then(|_| claude::discover(b, &row.cwd, p, key, None))
            else {
                return Ok(
                    "Launch still uncertain. Inspect Claude’s background sessions before starting another.",
                );
            };
            store.bind(Provider::Claude, key, &s)?;
            s
        }
    };
    let selector = match row.lookup(
        store,
        b,
        &session,
        if open { Lookup::Resume } else { Lookup::Verify },
    ) {
        Ok(selector) => selector,
        Err(e) if e.is::<codex::HistoryUnavailable>() => {
            return Ok(
                "Codex history unavailable. Keep the original daemon running and choose Check. If the thread is unloaded, restore its original rollout before opening. No replacement was started.",
            );
        }
        Err(e) => {
            return Ok(match row.profile {
                Profile::Claude(_) => {
                    "Session unavailable. Check the original folder, CCAM account and running Claude sessions."
                }
                Profile::Codex { .. } => codex::message(
                    &e,
                    "Session unavailable. Check the original folder, Codex home and shared daemon. No replacement was started.",
                ),
            });
        }
    };
    if !open && row.nonce.is_none() {
        return Ok(match selector {
            Selector::Claude(_) => "Live session found. Open in Herdr App.",
            Selector::Codex(_) => "Codex thread found. Open in Herdr App.",
        });
    }
    let database = store.path.join("pages.sqlite");
    let path = database.to_str().context("Database unavailable")?;
    let mut nonce = row.nonce.clone();
    let ended = row
        .pin
        .as_deref()
        .map(serde_json::from_str::<herdr::Pin>)
        .transpose()?
        .filter(herdr::Pin::ended);
    let recovering = matches!(selector, Selector::Codex(_))
        && ended.as_ref().is_some_and(|pin| pin.ticket.is_some());
    if recovering && !open {
        return Ok("Attachment ended. Open to check for terminal recovery.");
    }
    // Starting App can itself start the restore helper. Give it first chance,
    // then revoke only the exact ended attempt. A later helper must lose.
    if open && (ended.is_none() || recovering) && herdr::show(b, Path::new(path)).is_err() {
        return Ok("Herdr App unavailable. Check the desktop installation.");
    }
    if ended.is_some() {
        let changed = || {
            ensure!(
                store.link(Some(page), key)?.pin != row.pin,
                "Waiting for recovery"
            );
            Ok(())
        };
        if !recovering || herdr::wait(b, changed).is_err() {
            State::Release {
                key: key.into(),
                nonce: nonce.context("Missing attempt")?,
                pin: row.pin,
            }
            .write(store)?;
            return Ok("Attachment ended. Open again to reattach to this session.");
        }
    }
    let mut expected = None;
    if nonce.is_none() && open {
        let attempt = uuid()?;
        let argv = herdr::argv(path, key, &attempt)?;
        store.check(&row)?;
        // Only this caller knows it has not dispatched. A later Open cannot
        // distinguish a lost storage reply from a terminal still starting.
        let cancel = || {
            State::Release {
                key: key.into(),
                nonce: attempt.clone(),
                pin: None,
            }
            .write(store)
        };
        let reservation = State::Attempt {
            key: key.into(),
            session: session.clone(),
            nonce: attempt.clone(),
        }
        .write(store);
        if let Err(error) = reservation {
            let _ = cancel();
            return Err(error);
        }
        let Ok(terminal) = herdr::create(b, &row.cwd, row.number, &row.title, &argv) else {
            cancel()?;
            return Ok("Herdr could not start the terminal command. Open again to retry.");
        };
        expected = terminal;
        nonce = Some(attempt);
    }
    let nonce = nonce.context("Missing attempt")?;
    let args = herdr::argv(path, key, &nonce)?;
    let verify = || {
        let current = store.link(Some(page), key)?;
        ensure!(current.nonce.as_ref() == Some(&nonce), "Changed attachment");
        let pin: herdr::Pin = serde_json::from_str(&current.pin.context("Awaiting terminal")?)?;
        let pane = pin.verify(b, &args, expected.as_deref(), &selector)?;
        Ok((pin, pane))
    };
    let Ok((pin, _)) = herdr::wait(b, verify) else {
        if matches!(selector, Selector::Codex(_)) {
            return Ok(
                "Attachment unverified. Check the thread in Herdr App. If it switched or the daemon restarted, exit that client and open again. No second terminal was requested.",
            );
        }
        return Ok(
            "Attachment unverified. Inspect Herdr App and choose Check. No second terminal was requested.",
        );
    };
    if matches!(selector, Selector::Codex(_))
        && row.lookup(store, b, &session, Lookup::Attached)? != selector
    {
        return Ok("Codex changed. Exit the old client and open again.");
    }
    if !open {
        return Ok(if pin.restored {
            "Original Codex conversation restored and verified. Native thread switches are not restored."
        } else {
            "Native terminal verified."
        });
    }
    store.verify(&store.path)?;
    pin.focus(b)?;
    let (current, pane) = verify()?;
    ensure!(current == pin, "Attachment changed");
    ensure!(
        row.lookup(store, b, &session, Lookup::Attached)? == selector,
        "Selector changed"
    );
    match (pin.restored, herdr::focused(b, &pane)?) {
        (true, true) => Ok(
            "Pane selected. Rig restored the original Codex conversation. Native thread switches are not restored.",
        ),
        (true, false) => Ok(
            "Pane selected. Rig restored the original Codex conversation. Native thread switches are not restored. Dismiss the overlay in Herdr App.",
        ),
        (false, true) => Ok("Pane selected. Switch to Herdr App if it stayed behind Rig."),
        (false, false) => Ok("Pane selected. Dismiss the overlay in Herdr App."),
    }
}

pub fn handle(store: &Store, page: i64, action: Action) -> Result<Value> {
    store.verify(&store.path)?;
    let b = Budget::new()?;
    let message = match action {
        Action::Browse => {
            return Ok(codex::existing::browse(store, &b, page).unwrap_or_else(|e| {
                json!({"message":codex::message(&e, "Could not read the saved conversation list. Check the Codex home and try again.")})
            }));
        }
        Action::Link { selection } => {
            match codex::existing::link(store, &b, page, selection) {
                Ok(()) => "Conversation linked. Open it in Herdr App.".into(),
                Err(e) => codex::message(&e, "Could not link this conversation. Check its folder, history and daemon, or refresh to see if it’s already linked.").into(),
            }
        }
        Action::List => String::new(),
        Action::Preview { provider } => {
            let Ok(cwd) = store.visible(page).and_then(|_| node_path(&store.path, page, true)) else {
                return Ok(
                    json!({"message":format!("Cannot open nodes/{page}. Check the Rig profile’s permissions and make sure both path components are real directories.")}),
                );
            };
            let profile = match provider {
                Provider::Claude => match claude::resolve(&b, &cwd, None) {
                    Ok(p) => Profile::Claude(p),
                    Err(_) => {
                        return Ok(
                            json!({"cwd":cwd,"message":"Check the page directory and CCAM installation."}),
                        );
                    }
                },
                Provider::Codex => {
                    let root = match codex::home()
                        .and_then(|root| codex::Client::interactive(&b, &root).map(|_| root)) {
                        Ok(root) => root,
                        Err(e) => return Ok(json!({"cwd":cwd,"message":codex::message(&e, "Check the local Codex installation and ~/.codex directory.")})),
                    };
                    Profile::Codex { root }
                }
            };
            store.verify(&store.path)?;
            return Ok(json!({"preview":Preview{key:uuid()?,page,cwd,profile}}));
        }
        Action::Start {
            preview,
            acknowledged,
        } => match start(
            store,
            &b,
            page,
            &preview,
            Origin::Desktop {
                acknowledged,
            },
        )? {
            Launch::Bound(_) => "Conversation added. Open it in Herdr App.".into(),
            Launch::BindingUnconfirmed(session) => format!(
                "Session {session} started. Rig could not confirm saving its ID. Check before starting another conversation."
            ),
            Launch::Uncertain(message) => message.into(),
            Launch::Refused(message) => message,
        },
        Action::Check { key } => visit(store, &b, page, &key, false)?.into(),
        Action::Open { key } => visit(store, &b, page, &key, true)?.into(),
    };
    // A failed refresh cannot change the action's outcome. Omit stale rows
    // so the workspace keeps its last snapshot.
    match State::Rows.run::<Value>(store) {
        Ok(rows) => Ok(json!({"rows":rows,"message":message})),
        Err(_) => Ok(
            json!({"message":format!("{message} Rig could not refresh the conversation list.").trim_start()}),
        ),
    }
}

pub(crate) fn check_schema(db: &Connection) -> Result<()> {
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    ensure!(version == 6, "Unsupported profile schema");
    Ok(())
}

fn read_only(path: &Path) -> Result<Connection> {
    let db = Connection::open_with_flags(
        profile::database(path)?,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(std::time::Duration::ZERO)?;
    Ok(db)
}

// Closing any raw database descriptor can release another thread's SQLite
// record locks. Core retains one probe until all its transactions have ended.
pub struct RollbackReader {
    path: std::path::PathBuf,
    file: fs::File,
}

impl RollbackReader {
    pub fn open(profile: &Path) -> Result<Self> {
        let path = profile.join("pages.sqlite");
        let file = database_file(&path)?;
        Ok(Self { path, file })
    }

    pub fn file(&self) -> &fs::File {
        &self.file
    }

    pub(crate) fn writer(&self) -> Result<Pages> {
        check_rollback(&self.path, &self.file)?;
        Pages::current(&self.path)
    }

    fn connection(&self) -> Result<Connection> {
        checked_reader(&self.path, &self.file)
    }
}

fn rollback_reader(path: &Path) -> Result<Connection> {
    checked_reader(path, &database_file(path)?)
}

fn database_file(path: &Path) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    ensure!(file.metadata()?.is_file(), "Expected a database file");
    Ok(file)
}

fn checked_reader(path: &Path, file: &fs::File) -> Result<Connection> {
    check_rollback(path, file)?;
    read_only(path)
}

fn check_rollback(path: &Path, file: &fs::File) -> Result<()> {
    // Even a read-only SQLite connection can create WAL sidecars. Rig uses
    // rollback journals. Check both format bytes before asking SQLite to read.
    use std::os::unix::fs::FileExt;
    let mut format = [0; 2];
    file.read_exact_at(&mut format, 18)?;
    ensure!(format == [1, 1], "Unsupported journal format");
    // SQLite also consults stray WAL files beside a rollback database.
    let mut wal = path.as_os_str().to_owned();
    wal.push("-wal");
    ensure!(
        fs::symlink_metadata(wal).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
        "Cannot rule out a write-ahead log"
    );
    Ok(())
}

// Read-only projection for the optional desktop mod. Never open via Pages:
// even an old profile must stay untouched until Rig itself upgrades it.
pub fn sidebar(path: &Path) -> Result<Value> {
    let db = rollback_reader(path)?;
    let database = db.path().context("Missing database")?;
    check_schema(&db)?;
    let tx = db.unchecked_transaction()?;
    let source = named_rows(&tx)?;
    let mut query = tx.prepare(&format!(
        "SELECT number,title,rig,nonce,pin,provider,session,root,page,name FROM {source} JOIN pages ON pages.id=page
         WHERE session IS NOT NULL AND pin IS NOT NULL AND deleted IS NULL",
    ))?;
    let mut rows = query.query([])?;
    let mut result = Vec::new();
    while let Some(row) = rows.next()? {
        let Ok(pin) = serde_json::from_str::<herdr::Pin>(&row.get::<_, String>(4)?) else {
            continue;
        };
        let provider: String = row.get(5)?;
        let Ok(mut display) = pin.sidebar(
            &provider,
            &row.get::<_, String>(6)?,
            &row.get::<_, String>(7)?,
        ) else {
            continue;
        };
        display["pageId"] = row.get::<_, i64>(8)?.to_string().into();
        if let Some(name) = row.get::<_, Option<String>>(9)? {
            display["name"] = herdr::page_label(&name).into();
        }
        display["number"] = row.get::<_, i64>(0)?.into();
        display["page"] = herdr::page_label(&row.get::<_, String>(1)?).into();
        let key: String = row.get(2)?;
        let nonce: String = row.get(3)?;
        let args = herdr::argv(database, &key, &nonce)?;
        let Ok(Some(launch)) = pin.launch_args(&args, provider == "codex") else {
            continue;
        };
        display["database"] = database.into();
        display["launch"] = json!(launch);
        display["key"] = key.into();
        display["nonce"] = nonce.into();
        result.push(display);
    }
    Ok(Value::Array(result))
}

// One claim per client incarnation. Only a ticket issued by the last
// verified Codex helper may replace its exact ended pin.
pub fn attach() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    let [exe, mode, path, key, nonce, tail @ ..] = args.as_slice() else {
        anyhow::bail!("Invalid attachment")
    };
    let database = profile::database(Path::new(path))?;
    let held = crate::storage::Pinned::open(database.parent().context("Missing profile")?)?;
    let store = &held.store;
    ensure!(
        database == store.path.join("pages.sqlite"),
        "Wrong database"
    );
    let row = store.link(None, key)?;
    let session = row.session.as_deref().context("No session")?;
    store.check(&row)?;
    ensure!(
        row.nonce.as_ref() == Some(nonce) && env::current_dir()? == Path::new(&row.cwd),
        "Attachment expired"
    );
    ensure!(env::current_exe()? == Path::new(exe), "Changed helper");
    let codex = matches!(row.profile, Profile::Codex { .. });
    if let Profile::Codex { root } = &row.profile {
        ensure!(codex::home()? == *root, "Changed installation");
    }
    let previous = match (mode.as_str(), tail, row.pin.as_deref(), &row.profile) {
        ("--attach", [], None, _) => None,
        ("--restore-codex", [ticket], Some(data), Profile::Codex { root }) => {
            let old: herdr::Pin = serde_json::from_str(data)?;
            ensure!(
                old.ticket.as_ref() == Some(ticket)
                    && matches!(&old.selector, Some(Selector::Codex(c)) if c.matches(session, root)),
                "Expired recovery"
            );
            Some(old)
        }
        _ => anyhow::bail!("Invalid attachment"),
    };
    let b = Budget::new()?;
    let mut pin = herdr::Pin::current(&b, &args, codex, previous.as_ref())?;
    let original = serde_json::to_string(&pin)?;
    State::Claim {
        key: key.clone(),
        nonce: nonce.clone(),
        previous: row.pin.clone(),
        session: session.into(),
        pin: original.clone(),
    }
    .write(store)?;
    let selector = row.lookup(store, &b, session, Lookup::Resume)?;
    let current = store.link(None, key)?;
    ensure!(
        current.nonce.as_ref() == Some(nonce)
            && current.pin.as_ref() == Some(&original)
            && current.session == row.session
            && current.imported == row.imported,
        "Attachment expired"
    );
    let mut cmd = match (&selector, &row.profile) {
        (Selector::Claude(c), Profile::Claude(p)) => c.attach(p)?,
        (Selector::Codex(c), Profile::Codex { root }) => c.attach(root)?,
        _ => anyhow::bail!("Changed provider"),
    };

    let report = if codex {
        let confirmed = herdr::Pin::current(&b, &args, true, previous.as_ref())?;
        ensure!(confirmed == pin, "Terminal changed");
        pin.report(path, key, nonce, &row.cwd)?
    } else {
        None
    };
    // Restoring several Codex clients can briefly contend on this required
    // write. Optional Claude decoration uses zero SQLite busy wait for this UPDATE.
    let wait = if codex {
        b.remaining().min(Duration::from_secs(1))
    } else {
        Duration::ZERO
    };
    let saved = State::Enrich {
        key: key.clone(),
        nonce: nonce.clone(),
        original,
        selector,
        ticket: pin.ticket,
        wait,
    }
    .write(store);
    if codex {
        saved.context("Cannot record Codex process")?;
    }
    drop(b);
    held.verify()?;
    if codex {
        herdr::resume::emit(report)?;
    }
    Err(cmd.exec().into())
}

fn enrich_pin(
    db: &Connection,
    key: &str,
    nonce: &str,
    original: &str,
    updated: &str,
    thread: Option<&str>,
    wait: Duration,
) -> rusqlite::Result<usize> {
    db.busy_timeout(wait)?;
    db.execute(
        "UPDATE conversations SET pin=?1 WHERE rig=?2 AND nonce=?3 AND pin=?4
         AND ((provider='claude' AND ?5 IS NULL) OR (provider='codex' AND session=?5))",
        params![updated, key, nonce, original, thread],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_folders_follow_the_page_and_imports_keep_the_selected_path() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let before = dir.path().join("before");
        let after = dir.path().join("after");
        fs::create_dir(&before)?;
        let pages = Pages::open(&before.join("pages.sqlite"))?;
        pages.create("a", None)?;
        pages.create("b", None)?;
        let db = &pages.0;
        let old = node_path(&before, 1, true)?;
        node_path(&before, 2, true)?;
        db.execute_batch(
            "CREATE TABLE codex_imports(rig TEXT PRIMARY KEY);
            INSERT INTO conversations(rig,page,cwd,account,root,provider) VALUES
            ('one',1,'nodes/1','Demo','root','claude'),('two',2,'nodes/2','Local','root','codex');
            INSERT INTO codex_imports VALUES('external');",
        )?;
        db.execute("INSERT INTO conversations(rig,page,cwd,account,root,provider) VALUES('external',1,?,'Local','root','codex')",[&old])?;
        drop(pages);
        fs::rename(&before, &after)?;
        let pages = Pages::open(&after.join("pages.sqlite"))?;
        let db = &pages.0;
        for row in list(db)? {
            let link = load(db, None, &row.key)?;
            assert_eq!(link.cwd, row.cwd);
            if row.imported {
                assert_eq!(row.cwd, old);
                assert!(check_directory(db, row.page, &row.cwd, true).is_err());
            } else {
                assert_eq!(row.cwd, node_path(&after, row.page, false)?);
            }
        }
        let one = after.join("nodes/1");
        for bad in [
            "nodes/2",
            "nodes/../nodes/1",
            "nodes/01",
            one.to_str().unwrap(),
        ] {
            db.execute("UPDATE conversations SET cwd=? WHERE rig='one'", [bad])?;
            assert!(load(db, None, "one").is_err());
        }
        fs::rename(&one, after.join("held"))?;
        std::os::unix::fs::symlink("2", &one)?;
        assert!(node_path(&after, 1, false).is_err());
        Ok(())
    }

    #[test]
    fn first_label_and_reservation_share_a_snapshot() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pages.sqlite");
        let mut pages = Pages::open(&path)?;
        pages.create("page", None)?;
        pages.0.pragma_update(None, "journal_mode", "WAL")?;
        let reader = pages.0.transaction()?;
        let source = named_rows(&reader)?;
        let mut other = Connection::open(&path)?;
        let writer = other.transaction()?;
        writer.execute(
            "INSERT INTO conversations(rig,page,cwd,account,root,provider)
             VALUES('first',1,'nodes/1','Local','root','codex')",
            [],
        )?;
        save_name(&writer, "first", SavedName::cli("Worker")?)?;
        writer.commit()?;
        let count: i64 =
            reader.query_row(&format!("SELECT COUNT(*) FROM {source}"), [], |r| r.get(0))?;
        assert_eq!(count, 0);
        drop(reader);
        assert_eq!(list(&pages.0)?[0].name.as_deref(), Some("Worker"));
        Ok(())
    }

    #[test]
    fn display_evidence_never_replaces_another_claim_or_waits_for_a_writer() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pages.sqlite");
        let pages = Pages::open(&path)?;
        pages.create("a", None)?;
        let db = &pages.0;
        db.execute(
            "INSERT INTO conversations(rig,page,cwd,account,root,session,nonce,pin)
            VALUES('rig',1,'nodes/1','demo','root','session','current','claim')",
            [],
        )?;
        let other = Connection::open(&path)?;
        other.execute_batch("BEGIN IMMEDIATE")?;
        assert!(
            enrich_pin(
                db,
                "rig",
                "current",
                "claim",
                "display",
                None,
                Duration::ZERO
            )
            .is_err()
        );
        other.execute_batch("ROLLBACK")?;
        assert_eq!(load(db, None, "rig")?.pin.as_deref(), Some("claim"));
        assert_eq!(
            enrich_pin(db, "rig", "old", "claim", "display", None, Duration::ZERO)?,
            0
        );
        assert_eq!(
            enrich_pin(
                db,
                "rig",
                "current",
                "claim",
                "display",
                None,
                Duration::ZERO
            )?,
            1
        );
        assert_eq!(
            enrich_pin(db, "rig", "current", "claim", "late", None, Duration::ZERO)?,
            0
        );
        assert_eq!(load(db, None, "rig")?.pin.as_deref(), Some("display"));
        Ok(())
    }
    #[test]
    fn release_respects_new_attempts_and_helper_claims() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("a", None)?;
        let db = &pages.0;
        db.execute(
            "INSERT INTO conversations(rig,page,cwd,account,root,session,nonce)
                    VALUES('rig',1,'nodes/1','demo','root','session','current')",
            [],
        )?;
        assert!(release(db, "rig", "prior", None).is_err());
        assert!(release(db, "other", "current", None).is_err());
        assert_eq!(load(db, None, "rig")?.nonce.as_deref(), Some("current"));
        db.execute("UPDATE conversations SET pin='claimed' WHERE rig='rig'", [])?;
        assert!(release(db, "rig", "current", None).is_err());
        assert!(release(db, "rig", "current", Some("previous")).is_err());
        let link = load(db, None, "rig")?;
        assert_eq!(link.pin.as_deref(), Some("claimed"));
        assert_eq!(link.nonce.as_deref(), Some("current"));
        Ok(())
    }

    #[test]
    fn upgrade_preserves_pending_and_pinned_claude_links() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pages.sqlite");
        let pages = Pages::open(&path)?;
        pages.create("page", None)?;
        pages.0.execute_batch(r#"
            DROP TABLE conversations;
            CREATE TABLE conversations (
                number INTEGER PRIMARY KEY, rig TEXT UNIQUE NOT NULL, page INTEGER NOT NULL REFERENCES pages(id),
                cwd TEXT NOT NULL, account TEXT NOT NULL, root TEXT NOT NULL, session TEXT, nonce TEXT UNIQUE,
                pin TEXT, UNIQUE(root,session)
            ) STRICT;
            INSERT INTO conversations VALUES
                (7,'started',1,'nodes/1','demo','root','same','attempt',
                '{"terminal":"t1","created":1,"pid":2,"start":"old","selector":"aaaaaaaa"}'),
                (9,'pending',1,'nodes/1','demo','root',NULL,NULL,NULL);
            PRAGMA user_version=5;
        "#)?;
        drop(pages);
        let pages = Pages::open(&path)?;
        let db = &pages.0;
        let rows = list(db)?;
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r.provider == "claude"));
        assert_eq!((rows[0].number, rows[1].number), (7, 9));
        assert!(load(db, Some(1), "pending")?.session.is_none());
        let link = load(db, Some(1), "started")?;
        assert_eq!(link.nonce.as_deref(), Some("attempt"));
        let pin: herdr::Pin = serde_json::from_str(&link.pin.unwrap())?;
        assert!(matches!(pin.selector, Some(Selector::Claude(_))));
        db.execute(
            "INSERT INTO conversations(rig,page,cwd,account,root,session,provider)
            VALUES('other',1,'nodes/1','Local','root','same','codex')",
            [],
        )?;
        assert!(bind(db, Provider::Claude, "pending", "same").is_err());
        Ok(())
    }

    #[test]
    fn codex_binding_cannot_reuse_a_rig_selector() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("a", None)?;
        pages.create("b", None)?;
        let db = &pages.0;
        let first = uuid()?;
        let second = uuid()?;
        for (page, key) in [(1, &first), (2, &second)] {
            db.execute(
                "INSERT INTO conversations(rig,page,cwd,account,root,provider)
                 VALUES(?1,?2,'nodes/'||?2,'Local','root','codex')",
                params![key, page],
            )?;
        }
        db.execute("UPDATE pages SET deleted=1 WHERE id=1", [])?;
        assert!(bind(db, Provider::Codex, &second, &first).is_err());
        assert!(load(db, None, &second)?.session.is_none());
        bind(db, Provider::Codex, &second, &uuid()?)?;
        Ok(())
    }

    #[test]
    fn scope_and_page_constrain_binding() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("a", None)?;
        pages.create("b", None)?;
        let db = &pages.0;
        for (rig, root) in [("a", "one"), ("b", "two"), ("c", "two")] {
            db.execute(
                "INSERT INTO conversations(rig,page,cwd,account,root) VALUES(?,1,'nodes/1','demo',?)",
                [rig, root],
            )?;
        }
        bind(db, Provider::Claude, "a", "same")?;
        bind(db, Provider::Claude, "b", "same")?;
        assert!(discard_unbound(db, "a").is_err());
        assert!(bind(db, Provider::Claude, "b", "other").is_err());
        assert!(bind(db, Provider::Claude, "c", "same").is_err());
        assert!(load(db, Some(2), "a").is_err());
        assert_eq!(load(db, Some(1), "a")?.session.as_deref(), Some("same"));
        Ok(())
    }
}
