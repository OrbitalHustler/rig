pub(crate) mod assets;
mod beginning;
mod bookkeeper;
mod bridge;
mod claude;
pub(crate) mod cli;
pub(crate) mod codex;
mod command;
pub(crate) mod node_files;
pub(crate) mod reads;
pub(crate) use reads::sidebar;
pub(crate) mod folders;
mod herdr;
pub(crate) mod home;
pub(crate) mod journal;
pub(crate) mod review;
pub(crate) mod see;
pub(crate) mod state;
pub(crate) mod summary;
pub(crate) mod titles;
pub(crate) mod together;
pub(crate) mod work;
use crate::{
    profile,
    transport::{Profile as Store, Refusal},
};
use state::{Request as State, Reservation};

use crate::pages::{Pages, visible};
use anyhow::{Context, Result, ensure};
use codex::Lookup;
use command::Budget;
use rusqlite::{Connection, OptionalExtension, params};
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
    Models {
        provider: Provider,
        key: Option<String>,
    },
    Preview {
        #[serde(default)]
        provider: Provider,
    },
    Write(beginning::Letter),
    Start {
        preview: Preview,
        #[serde(default)]
        choice: bridge::Choice,
        #[serde(default)]
        acknowledged: Vec<String>,
    },
    Restart {
        key: String,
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
    nodes: Vec<i64>,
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
    #[serde(skip_serializing_if = "Option::is_none")]
    unsent: Option<String>,
    #[serde(
        default,
        rename = "firstWords",
        skip_serializing_if = "std::ops::Not::not"
    )]
    first_words: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    beginning: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ready: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    home: Option<i64>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    main: bool,
    #[serde(
        default,
        rename = "titleLocked",
        skip_serializing_if = "std::ops::Not::not"
    )]
    title_locked: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    proposal: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pilot: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    stretches: Vec<Value>,
    number: Option<i64>,
    key: String,
    nodes: Vec<i64>,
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
        let value = raw.trim();
        ensure!(
            !raw.chars()
                .any(|c| label_control(c) || matches!(c, '\u{2028}' | '\u{2029}'))
                && !value.is_empty()
                && value.chars().count() <= Self::LIMIT,
            "Expected a single-line name of 1 to {} characters",
            Self::LIMIT
        );
        Ok(Self(value))
    }
}

fn save_name(tx: &rusqlite::Transaction<'_>, key: &str, name: SavedName<'_>) -> Result<()> {
    tx.execute(
        "INSERT INTO conversation_names(rig,name) VALUES(?,?)",
        params![key, name.0],
    )?;
    Ok(())
}

const NAMED_ROWS: &str = "conversations LEFT JOIN conversation_names USING(rig)";
const IMPORTED: &str = "rig IN (SELECT rig FROM codex_imports)";

fn managed_folder(key: &str) -> String {
    format!("conversations/{key}")
}

impl Preview {
    fn new(store: &Store, key: String, nodes: Vec<i64>, profile: Profile) -> Result<Self> {
        let cwd = store
            .path
            .join(managed_folder(&key))
            .to_str()
            .context("Invalid profile path")?
            .to_owned();
        Ok(Self {
            key,
            nodes,
            cwd,
            profile,
        })
    }
}

fn working_directory(db: &Connection, saved: &str, imported: bool) -> Result<String> {
    if imported {
        return Ok(saved.into());
    }
    Ok(profile_directory(db)?
        .join(saved)
        .to_str()
        .context("Invalid directory")?
        .into())
}

fn check_path(root: &Path, key: &str, cwd: &str, imported: bool) -> Result<()> {
    ensure!(profile::directory(cwd), "Invalid working directory");
    if !imported {
        let saved = Path::new(cwd)
            .strip_prefix(root)?
            .to_str()
            .context("Invalid directory")?;
        let valid = match saved.split_once('/') {
            Some(("nodes", id)) => id
                .parse::<i64>()
                .is_ok_and(|n| n > 0 && id == n.to_string()),
            Some(("conversations", id)) => id == key,
            _ => false,
        };
        ensure!(valid, "Invalid managed directory");
    }
    Ok(())
}

fn nodes(db: &Connection, key: &str) -> rusqlite::Result<Vec<i64>> {
    db.prepare_cached("SELECT node FROM current_links WHERE rig=? ORDER BY node")?
        .query_map([key], |r| r.get(0))?
        .collect()
}

pub fn list(db: &Connection) -> Result<Vec<Summary>> {
    let tx = db.unchecked_transaction()?;
    summaries(&tx)
}

pub(crate) fn summaries(db: &rusqlite::Transaction<'_>) -> Result<Vec<Summary>> {
    let source = NAMED_ROWS;
    let imported = IMPORTED;
    let mut outgoing = HashMap::<String, BTreeMap<String, String>>::new();
    {
        let mut query = db.prepare("SELECT coordinator,worker,client FROM delegations")?;
        let mut records = query.query([])?;
        while let Some(record) = records.next()? {
            outgoing
                .entry(record.get(0)?)
                .or_default()
                .insert(record.get(1)?, record.get(2)?);
        }
    }
    let mut query = db.prepare(&format!(
        "SELECT number,rig,cwd,account,session IS NOT NULL,provider,name,{imported},
            (SELECT p.rig FROM conversations p WHERE p.number=conversations.pilot),
            (SELECT coalesce(original,words) FROM team_mail m WHERE m.request=conversations.rig AND m.personal AND m.recipient=conversations.number),
            (SELECT l.node FROM links l JOIN team_mail m ON m.request=l.rig
                WHERE l.rig=conversations.rig AND l.initial AND m.recipient=conversations.number AND m.personal),
            (SELECT h.node FROM conversation_home h JOIN pages p ON p.id=h.node WHERE h.rig=conversations.rig AND p.deleted IS NULL),
            EXISTS(SELECT 1 FROM main_chat m JOIN pages p ON p.id=m.node WHERE m.rig=conversations.rig AND p.deleted IS NULL),
            EXISTS(SELECT 1 FROM chat_title_lock l WHERE l.rig=conversations.rig),
            (SELECT proposed FROM chat_proposal WHERE rig=conversations.rig), (SELECT node FROM node_draft WHERE request=conversations.rig)
         FROM {source} ORDER BY number"
    ))?;
    let rows = query.query_map([], |r| {
        let key: String = r.get(1)?;
        let provider: String = r.get(5)?;
        let bound: bool = r.get(4)?;
        let first: Option<String> = r.get(9)?;
        let name: Option<String> = r.get(6)?;
        Ok(Summary {
            pilot: r.get(8)?,
            first_words: first
                .as_ref()
                .is_some_and(|s| Some(beginning::title(s).trim()) == name.as_deref()),
            unsent: if bound { None } else { first },
            beginning: r.get(10)?,
            home: r.get(11)?,
            main: r.get(12)?,
            title_locked: r.get(13)?,
            proposal: r.get(14)?,
            ready: r.get(15)?,
            delegations: outgoing.remove(&key).unwrap_or_default(),
            number: (bound || provider != "claude").then_some(r.get(0)?),
            nodes: nodes(db, &key)?,
            stretches: work::stretches(db, &key)?,
            key,
            cwd: r.get(2)?,
            profile: r.get(3)?,
            bound,
            provider,
            name,
            imported: r.get(7)?,
        })
    })?;
    let mut summaries = rows.collect::<rusqlite::Result<Vec<_>>>()?;
    for row in &mut summaries {
        row.cwd = working_directory(db, &row.cwd, row.imported)?;
    }
    Ok(summaries)
}

fn profile_directory(db: &Connection) -> Result<&Path> {
    Path::new(db.path().context("Missing database")?)
        .parent()
        .context("Missing profile")
}

fn ensure_directory(path: &Path) -> Result<()> {
    if let Err(error) = fs::DirBuilder::new().mode(0o700).create(path)
        && error.kind() != std::io::ErrorKind::AlreadyExists
    {
        return Err(error.into());
    }
    ensure!(
        path.symlink_metadata()?.is_dir(),
        "Invalid conversation directory"
    );
    // A concurrent start may have made the directory without syncing its entry yet.
    fs::File::open(path.parent().context("Missing folder parent")?)?.sync_all()?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
struct Link {
    imported: bool,
    key: String,
    number: i64,
    name: Option<String>,
    cwd: String,
    profile: Profile,
    session: Option<String>,
    nonce: Option<String>,
    pin: Option<String>,
}

fn unavailable_page(db: &Connection, page: i64) -> Result<Refusal> {
    Ok(Refusal(match crate::pages::undo_root(db, Some(page))? {
        Some(root) => format!(
            "Page {page} is deleted. Run rig page tree --profile DIR. If undo is {root}, \
             restore the entire group with rig page restore {root} --profile DIR --tree-version VERSION \
             using the returned treeVersion."
        ),
        None => format!("Page {page} not found"),
    }))
}

fn load(db: &Connection, key: &str) -> Result<Link> {
    let mut link = db
        .query_row(
            &format!(
                "SELECT number,cwd,account,root,session,nonce,pin,name,provider,{IMPORTED}
             FROM {NAMED_ROWS} WHERE rig=?"
            ),
            [key],
            |r| {
                Ok(Link {
                    imported: r.get(9)?,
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
                    session: r.get(4)?,
                    nonce: r.get(5)?,
                    pin: r.get(6)?,
                    name: r.get(7)?,
                })
            },
        )
        .optional()?
        .with_context(|| Refusal("No active conversation".into()))?;
    link.cwd = working_directory(db, &link.cwd, link.imported)?;
    Ok(link)
}

fn bind_and_enroll(
    db: &rusqlite::Transaction<'_>,
    provider: Provider,
    key: &str,
    session: &str,
) -> Result<()> {
    // Enroll only on a first binding. Imports own their baseline separately.
    db.execute(
        "INSERT INTO see(rig) SELECT rig FROM conversations
         WHERE rig=? AND session IS NULL AND rig NOT IN (SELECT request FROM node_draft)",
        [key],
    )?;
    let fresh: bool = db.query_one(
        "SELECT session IS NULL FROM conversations WHERE rig=?",
        [key],
        |r| r.get(0),
    )?;
    bind(db, provider, key, session)?;
    if fresh {
        db.execute(
            "INSERT OR IGNORE INTO main_chat(node,rig)
        SELECT node,rig FROM conversation_home WHERE rig=? AND personal",
            [key],
        )?;
    }
    Ok(())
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
             WHERE target.rig=?2 AND target.provider=?3 AND target.rig NOT IN (SELECT request FROM node_draft)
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
    Desktop {
        acknowledged: Vec<String>,
        first: Option<String>,
        edit: Option<String>,
        #[serde(default)]
        choice: bridge::Choice,
    },
    Cli {
        name: Option<String>,
    },
}

fn prepare_folder(cwd: &str) -> Result<()> {
    let folder = Path::new(cwd);
    ensure_directory(folder.parent().context("Missing conversation root")?)?;
    ensure_directory(folder)
}

struct PreparedCodex(codex::Client, String);

impl PreparedCodex {
    fn prepare(b: &Budget, root: &str, cwd: &str) -> Result<Self> {
        let mut client = codex::Client::interactive(b, root).map_err(|e| {
            Refusal(format!(
                "{} No conversation was started.",
                codex::message(&e, "Check the Codex home and shared daemon.")
            ))
        })?;
        let guidance = client.guidance(b, cwd).context(Refusal(
            "Check the Rig executable and Codex instructions. No conversation was started.".into(),
        ))?;
        Ok(Self(client, guidance))
    }

    fn launch_with(
        self,
        b: &Budget,
        p: &Preview,
        choice: &bridge::Choice,
        folder: Option<String>,
    ) -> Launch {
        match b.wait(self.0.start(&p.cwd, &p.key, self.1, folder, choice)) {
            Ok(id) => Launch::Bound(id),
            Err(_) => Launch::Uncertain(
                "Codex launch uncertain. Inspect Codex before starting another conversation. No automatic retry.",
            ),
        }
    }
}

fn start(store: &Store, b: &Budget, p: &Preview, origin: Origin) -> Result<Launch> {
    let choice = match &origin {
        Origin::Desktop { choice, .. } => choice.clone(),
        _ => Default::default(),
    };
    if !choice.provider.is_empty() {
        ensure!(
            matches!(
                (&p.profile, choice.provider.as_str()),
                (Profile::Claude(_), "claude") | (Profile::Codex { .. }, "codex")
            ),
            "Wrong provider"
        );
        choice.validate()?;
    }
    let refuse = |message: &str| Ok(Launch::Refused(message.into()));
    let existing = || match p.profile {
        Profile::Codex { .. } => codex_receipt(store, b, p),
        Profile::Claude(_) => refuse("Launch already handled. Check the list."),
    };
    let replay: bool = State::Inspect {
        nodes: p.nodes.clone(),
        key: Some(p.key.clone()),
    }
    .run(store)?;
    if replay {
        return existing();
    }
    if prepare_folder(&p.cwd).is_err() {
        return refuse(
            "Cannot prepare the conversation folder. Check free space and profile permissions. Nothing was launched.",
        );
    }
    enum Prepared<'a> {
        Claude(&'a claude::Profile, Box<std::process::Command>),
        Codex(Box<PreparedCodex>),
    }
    let prepared = match &p.profile {
        Profile::Claude(profile) => {
            if claude::resolve(b, &p.cwd, None).as_ref().ok() != Some(profile) {
                return refuse(
                    "Conversation folder or CCAM account changed. Review the launch again.",
                );
            }
            let Ok(cmd) = claude::prepare(b, &p.cwd, profile, &p.key) else {
                return refuse("Could not verify the CCAM account. Nothing was launched.");
            };
            Prepared::Claude(profile, Box::new(cmd))
        }
        Profile::Codex { root } => match PreparedCodex::prepare(b, root, &p.cwd) {
            Ok(launch) => Prepared::Codex(Box::new(launch)),
            Err(error) => return refuse(&error.to_string()),
        },
    };
    let folder = if matches!(&origin, Origin::Desktop { first: Some(_), .. }) {
        Some(beginning::folder(
            &store.path,
            *p.nodes.first().context("Missing launch node")?,
        )?)
    } else {
        None
    };
    let reservation = State::Reserve {
        preview: p.clone(),
        origin,
    }
    .run(store)?;
    match reservation {
        Reservation::Existing => return existing(),
        Reservation::Refused(message) => return Ok(Launch::Refused(message)),
        Reservation::Fresh => (),
    }
    // Only the winner of the durable insert may cross the launch boundary.
    let outcome = match prepared {
        Prepared::Claude(profile, mut cmd) => {
            if let Err(e) = bridge::install(&store.path, p, &choice, &mut cmd) {
                Launch::Refused(format!("Cannot prepare Claude integration: {e}"))
            } else {
                claude::start(b, &p.cwd, &p.key, profile, *cmd)
            }
        }
        Prepared::Codex(launch) => launch.launch_with(b, p, &choice, folder),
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
                // A read failure here cannot undo dispatch.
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

// Match retries to the original membership, even when every node has been deleted.
// Recheck under the reservation transaction before handing off to the provider.
fn inspect(db: &Connection, key: Option<&str>, requested: &[i64]) -> Result<bool> {
    if let Some(key) = key
        && db
            .prepare_cached("SELECT 1 FROM conversations WHERE rig=?")?
            .exists([key])?
    {
        if db
            .prepare_cached("SELECT 1 FROM node_draft WHERE request=?")?
            .exists([key])?
        {
            return Ok(false);
        }
        ensure!(
            !db.prepare_cached(
                // Only a saved reservation owns the UUID. A refused add never took it.
                "SELECT 1 FROM team_request WHERE id=? AND turn IS NOT NULL
                 AND json_type(command,'$.New') IS NOT NULL"
            )?
            .exists([key])?,
            Refusal("That request belongs to conversation add.".into())
        );
        ensure!(
            db.prepare_cached("SELECT node FROM links WHERE rig=? AND initial=1 ORDER BY node")?
                .query_map([key], |r| r.get::<_, i64>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?
                == requested,
            Refusal("Request uses a different set of pages".into())
        );
        return Ok(true);
    }
    for &node in requested {
        if !visible(db, node)? {
            return Err(unavailable_page(db, node)?.into());
        }
    }
    Ok(false)
}

fn link_nodes(db: &rusqlite::Transaction<'_>, key: &str, nodes: &[i64]) -> Result<()> {
    for node in nodes {
        db.execute(
            "INSERT INTO links(rig,node) VALUES(?,?)",
            params![key, node],
        )?;
    }
    Ok(())
}

// A desktop confirmation cannot authorize an attempt that arrived since preview.
fn approved(db: &Connection, selected: &[i64], acknowledged: &[String]) -> Result<bool> {
    let mut q = db.prepare(
        "SELECT rig FROM conversations WHERE session IS NULL AND rig NOT IN (SELECT request FROM node_draft) AND
         (?1 OR rig IN (SELECT rig FROM current_links WHERE node IN (SELECT value FROM json_each(?2))))
         ORDER BY number",
    )?;
    let pending = q
        .query_map(
            params![selected.is_empty(), serde_json::to_string(selected)?],
            |r| r.get::<_, String>(0),
        )?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(pending.is_empty() || pending == acknowledged)
}

const HISTORY_UNVERIFIED: &str = "Codex ID saved. Rig could not verify the thread history. Keep the daemon running and choose Check before opening.";

fn codex_receipt(store: &Store, b: &Budget, p: &Preview) -> Result<Launch> {
    let link = store.link(&p.key)?;
    let (Profile::Codex { root }, Profile::Codex { root: expected }) = (&link.profile, &p.profile)
    else {
        anyhow::bail!("Request belongs to another provider");
    };
    ensure!(
        !link.imported && root == expected,
        "Request belongs to another launch"
    );
    let Some(session) = &link.session else {
        return Ok(Launch::Uncertain(
            "Codex launch pending or uncertain. No new launch attempted.",
        ));
    };
    match link.lookup(store, b, session, Lookup::Verify) {
        Ok(_) => Ok(Launch::Bound(session.clone())),
        Err(error) if error.is::<Refusal>() => Err(error),
        Err(_) => Ok(Launch::Uncertain(HISTORY_UNVERIFIED)),
    }
}

enum Launch {
    Bound(String),
    BindingUnconfirmed(String),
    Refused(String),
    Uncertain(&'static str),
}

fn discard_unbound(db: &Connection, key: &str) -> Result<()> {
    if db
        .prepare("SELECT 1 FROM team_mail WHERE request=?")?
        .exists([key])?
    {
        return Ok(());
    }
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
        Ok(match &self.profile {
            Profile::Claude(p) => Selector::Claude(claude::live(b, &self.cwd, p, session)?),
            Profile::Codex { root } => {
                Selector::Codex(codex::lookup(b, root, self, session, reason)?)
            }
        })
    }
}

fn visit(store: &Store, b: &Budget, key: &str, open: bool) -> Result<&'static str> {
    let row = store.link(key)?;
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
            Selector::Claude(_) => "Live session found.",
            Selector::Codex(_) => "Codex thread found.",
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
            ensure!(store.link(key)?.pin != row.pin, "Waiting for recovery");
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
        let Ok(terminal) = herdr::create(b, &row.cwd, row.number, row.name.as_deref(), &argv)
        else {
            cancel()?;
            return Ok("Herdr could not start the terminal command. Open again to retry.");
        };
        expected = terminal;
        nonce = Some(attempt);
    }
    let nonce = nonce.context("Missing attempt")?;
    let args = herdr::argv(path, key, &nonce)?;
    let verify = || {
        let current = store.link(key)?;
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

pub fn handle(store: &Store, page: Option<i64>, action: Action) -> Result<Value> {
    let b = Budget::new()?;
    let mut added_codex = false;
    let writing = matches!(action, Action::Write(_));
    let message = match action {
        Action::Models { provider,key } => return match provider {
            Provider::Codex => codex::catalog(&b,store,key.as_deref()),
            Provider::Claude => claude::catalog(&b, &store.path),
        },
        Action::Browse => {
            return Ok(codex::existing::browse(store, &b, page).unwrap_or_else(|e| {
                json!({"message":codex::message(&e, "Could not read the saved conversation list. Check the Codex home and try again.")})
            }));
        }
        Action::Link { selection } => {
            match codex::existing::link(store, &b, page, selection) {
                Ok((_,true)) => "Conversation linked.".into(),
                Ok((key,false)) => format!("Already linked as {key}. Find it under All conversations."),
                Err(e) => codex::message(&e, "Could not link this conversation. Check its folder, history and daemon, or refresh to see if it’s already linked.").into(),
            }
        }
        Action::List => String::new(),
        Action::Preview { provider } => {
            let parent = store.path.join("conversations");
            store.visible(page)?;
            if ensure_directory(&parent).is_err() {
                return Ok(json!({"message":"Cannot open the conversations folder. Check the Rig profile’s permissions."}));
            }
            let profile = match provider {
                Provider::Claude => match claude::resolve(&b, parent.to_str().context("Invalid profile path")?, None) {
                    Ok(p) => Profile::Claude(p),
                    Err(_) => {
                        return Ok(
                            json!({"cwd":parent,"message":"Check the conversations folder and CCAM installation."}),
                        );
                    }
                },
                Provider::Codex => {
                    let root = match codex::home()
                        .and_then(|root| codex::Client::interactive(&b, &root).map(|_| root))
                    {
                        Ok(root) => root,
                        Err(e) => {
                            return Ok(
                                json!({"cwd":parent,"message":codex::message(&e, "Check the local Codex installation and ~/.codex directory.")}),
                            );
                        }
                    };
                    Profile::Codex { root }
                }
            };

            return Ok(json!({"preview":Preview::new(store,uuid()?,page.into_iter().collect(),profile)?}));
        }
        Action::Write(letter) => {
            let node = page.context("Missing node")?;
            match beginning::launch(store, &b, node, letter)? {
                Launch::Bound(_) => String::new(),
                Launch::Refused(reason) => return Ok(json!({"message":reason})),
                Launch::Uncertain(message) => message.into(),
                Launch::BindingUnconfirmed(_) => "Launch unconfirmed. Check before starting another conversation.".into(),
            }
        }
        Action::Start {
            preview,choice,
            acknowledged,
        } => match start(store, &b, &preview, Origin::Desktop { acknowledged, first: None, edit:None, choice })? {
            Launch::Bound(_) if matches!(preview.profile, Profile::Codex { .. }) => {
                added_codex = true;
                "Conversation added.".into()
            }
            Launch::Bound(_) => "Conversation added.".into(),
            Launch::BindingUnconfirmed(session) => format!(
                "Session {session} started. Rig could not confirm saving its ID. Check before starting another conversation."
            ),
            Launch::Uncertain(message) => message.into(),
            Launch::Refused(message) => message,
        },
        Action::Restart { key } => {
            let link = store.link(&key)?;
            store.check(&link)?;
            let (Profile::Claude(profile), Some(session)) = (&link.profile, &link.session) else {
                anyhow::bail!("Expected Claude")
            };
            if !store.path.join("claude-mods").join(&key).join("token").is_file() {
                "This conversation predates the Rig integration. Its saved history is available here.".into()
            } else {
                claude::restart(&b, &link.cwd, profile, session)
                    .unwrap_or("Restart unconfirmed. Check the original session before retrying.")
                    .into()
            }
        }
        Action::Check { key } => visit(store, &b, &key, false)?.into(),
        Action::Open { key } => visit(store, &b, &key, true)?.into(),
    };
    // A failed refresh cannot change the action's outcome. Omit stale rows
    // so the workspace keeps its last snapshot.
    match State::Rows.run::<Vec<Summary>>(store) {
        // A new chat is its own confirmation when the list refreshed.
        Ok(rows) => Ok(json!({"rows":rows,"message":if added_codex { "" } else { &message }})),
        Err(_) => Ok(
            json!({"interrupted":writing,"message":format!("{message} Rig could not refresh the conversation list.").trim_start()}),
        ),
    }
}

use crate::versions::check_schema;

// Closing any raw database descriptor can release another thread's SQLite
// record locks. Core retains one probe until all its transactions have ended.
pub struct RollbackReader {
    path: std::path::PathBuf,
    file: fs::File,
}

pub struct CoreStore {
    pub reader: std::sync::Arc<RollbackReader>,
    pub(crate) see: see::See,
    pub(crate) folders: folders::Folders,
    changes: tokio::sync::watch::Sender<(i64, Option<i64>)>,
    _owner: fs::File,
}

impl CoreStore {
    // Keep one descriptor for the entire service lifetime. Only the owner
    // may recover or upgrade this database before the first client arrives.
    pub fn open(profile: &Path, owner: fs::File) -> Result<Self> {
        owner.try_lock()?;
        crate::versions::recover(profile)?;
        let reader = RollbackReader::open(profile)?;
        let current = if reader.file.metadata()?.len() == 0 {
            false
        } else {
            let db = reader.connection()?;
            let current = crate::versions::is_current(&db)?;
            if current {
                crate::versions::check(&db)?;
            }
            current
        };
        if !current {
            Pages::open(&reader.path)?;
        }
        // The exclusive owner has no live submissions yet. A surviving
        // claim may have crossed the socket, even if Codex is offline.
        if reader.connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM attempt WHERE evidence='pending')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            Pages::current(&reader.path)?.0.execute(
                "UPDATE attempt SET evidence='unknown' WHERE evidence='pending'",
                [],
            )?;
        }
        if reader.connection()?.query_one(
            "SELECT EXISTS(SELECT 1 FROM team_request WHERE answer IS NULL)",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            together::goals::recover(&mut Pages::current(&reader.path)?.0)?;
        }
        codex::act::legacy::retire(profile)?;
        Ok(Self {
            reader: std::sync::Arc::new(reader),
            see: see::See::default(),
            folders: Default::default(),
            changes: tokio::sync::watch::channel((0, None)).0,
            _owner: owner,
        })
    }

    pub fn changes(&self) -> tokio::sync::watch::Receiver<(i64, Option<i64>)> {
        self.changes.subscribe()
    }

    pub fn publish(&self, sequence: i64, page: Option<i64>) {
        self.changes.send_if_modified(|last| {
            if last.0 >= sequence {
                return false;
            }
            *last = (sequence, page);
            true
        });
    }

    pub(crate) fn writer(&self) -> Result<Pages> {
        Pages::current(&self.reader.path)
    }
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

    fn connection(&self) -> Result<Connection> {
        check_rollback(&self.file)?;
        let db = Connection::open_with_flags(
            &self.path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        // A short See or Act commit may own the exclusive SQLite lock.
        db.busy_timeout(Duration::from_secs(1))?;
        Ok(db)
    }
}

fn database_file(path: &Path) -> Result<fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    let file = fs::File::options()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    Ok(file)
}

fn check_rollback(file: &fs::File) -> Result<()> {
    // Even a read-only SQLite connection can create WAL sidecars. Rig uses
    // rollback journals. Check both format bytes before asking SQLite to read.
    use std::os::unix::fs::FileExt;
    let mut format = [0; 2];
    file.read_exact_at(&mut format, 18)?;
    ensure!(format == [1, 1], "Unsupported journal format");
    Ok(())
}

// One claim per client incarnation. Only a ticket issued by the last
// verified Codex helper may replace its exact ended pin.
pub fn attach() -> Result<()> {
    let args: Vec<_> = env::args().collect();
    let [exe, mode, path, key, nonce, tail @ ..] = args.as_slice() else {
        anyhow::bail!("Invalid attachment")
    };
    let store = &reads::helper(Path::new(path))?;
    let row = store.link(key)?;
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
    let current = store.link(key)?;
    ensure!(
        current.nonce.as_ref() == Some(nonce) && current.pin.as_ref() == Some(&original),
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
    fn managed_conversation_folder_belongs_to_its_key() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let folder = dir.path().join("conversations/one");
        fs::create_dir_all(&folder)?;
        let path = folder.to_str().unwrap();
        check_path(dir.path(), "one", path, false)?;
        assert!(check_path(dir.path(), "two", path, false).is_err());
        Ok(())
    }

    #[test]
    fn managed_folders_follow_the_profile_and_imports_keep_the_selected_path() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let before = dir.path().join("before");
        let after = dir.path().join("after");
        fs::create_dir(&before)?;
        let pages = Pages::open(&before.join("pages.sqlite"))?;
        pages.create("a", None)?;
        pages.create("b", None)?;
        let db = &pages.0;
        let old = before.join("nodes/1");
        fs::create_dir_all(&old)?;
        fs::create_dir_all(before.join("conversations/two"))?;
        let old = old.to_str().unwrap();
        db.execute_batch(
            "INSERT INTO conversations(rig,cwd,account,root,provider) VALUES
            ('one','nodes/1','Demo','root','claude'),('two','conversations/two','Local','root','codex');
            INSERT INTO links(rig,node) VALUES ('one',1),('two',2);",

        )?;
        db.execute("INSERT INTO conversations(rig,cwd,account,root,provider) VALUES('external',?,'Local','root','codex')",[&old])?;
        db.execute("INSERT INTO codex_imports VALUES('external')", [])?;
        drop(pages);
        fs::rename(&before, &after)?;
        let pages = Pages::open(&after.join("pages.sqlite"))?;
        let db = &pages.0;
        for row in list(db)? {
            let link = load(db, &row.key)?;
            assert_eq!(link.cwd, row.cwd);
            if row.imported {
                assert_eq!(row.cwd, old);
                assert!(check_path(&after, &row.key, &row.cwd, true).is_err());
            } else {
                let relative = if row.key == "one" {
                    "nodes/1"
                } else {
                    "conversations/two"
                };
                assert_eq!(Path::new(&row.cwd), after.join(relative));
            }
        }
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
        assert!(summaries(&reader)?.is_empty());
        let mut other = Connection::open(&path)?;
        let writer = other.transaction()?;
        writer.execute(
            "INSERT INTO conversations(rig,cwd,account,root,provider)
             VALUES('first','nodes/1','Local','root','codex')",
            [],
        )?;
        link_nodes(&writer, "first", &[1])?;
        save_name(&writer, "first", SavedName::cli("Worker")?)?;
        writer.commit()?;
        assert!(summaries(&reader)?.is_empty());
        drop(reader);
        let saved = list(&pages.0)?;
        assert_eq!(saved[0].name.as_deref(), Some("Worker"));
        assert_eq!(saved[0].nodes, [1]);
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
            "INSERT INTO conversations(rig,cwd,account,root,session,nonce,pin)
            VALUES('rig','nodes/1','demo','root','session','current','claim')",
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
        assert_eq!(load(db, "rig")?.pin.as_deref(), Some("claim"));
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
        assert_eq!(load(db, "rig")?.pin.as_deref(), Some("display"));
        Ok(())
    }
    #[test]
    fn release_respects_new_attempts_and_helper_claims() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("a", None)?;
        let db = &pages.0;
        db.execute(
            "INSERT INTO conversations(rig,cwd,account,root,session,nonce)
                    VALUES('rig','nodes/1','demo','root','session','current')",
            [],
        )?;
        assert!(release(db, "rig", "prior", None).is_err());
        assert!(release(db, "other", "current", None).is_err());
        assert_eq!(load(db, "rig")?.nonce.as_deref(), Some("current"));
        db.execute("UPDATE conversations SET pin='claimed' WHERE rig='rig'", [])?;
        assert!(release(db, "rig", "current", None).is_err());
        assert!(release(db, "rig", "current", Some("previous")).is_err());
        let link = load(db, "rig")?;
        assert_eq!(link.pin.as_deref(), Some("claimed"));
        assert_eq!(link.nonce.as_deref(), Some("current"));
        Ok(())
    }

    #[test]
    fn reopen_preserves_pending_and_pinned_claude_links() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("pages.sqlite");
        let pages = Pages::open(&path)?;
        pages.create("page", None)?;
        pages.0.execute_batch(
            r#"
            INSERT INTO conversations(number,rig,cwd,account,root,session,nonce,pin) VALUES
                (7,'started','nodes/1','demo','root','same','attempt',
                '{"terminal":"t1","created":1,"pid":2,"start":"old","selector":"aaaaaaaa"}'),
                (9,'pending','nodes/1','demo','root',NULL,NULL,NULL);
        "#,
        )?;
        drop(pages);
        let pages = Pages::open(&path)?;
        let db = &pages.0;
        let rows = list(db)?;
        assert_eq!(rows.len(), 2);
        assert!(rows.iter().all(|r| r.provider == "claude"));
        assert_eq!((rows[0].number, rows[1].number), (Some(7), None));
        assert!(load(db, "pending")?.session.is_none());
        let link = load(db, "started")?;
        assert_eq!(link.nonce.as_deref(), Some("attempt"));
        let pin: herdr::Pin = serde_json::from_str(&link.pin.unwrap())?;
        assert!(matches!(pin.selector, Some(Selector::Claude(_))));
        db.execute(
            "INSERT INTO conversations(rig,cwd,account,root,session,provider)
            VALUES('other','nodes/1','Local','root','same','codex')",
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
                "INSERT INTO conversations(rig,cwd,account,root,provider)
                 VALUES(?1,'nodes/'||?2,'Local','root','codex')",
                params![key, page],
            )?;
        }
        db.execute("UPDATE pages SET deleted=1 WHERE id=1", [])?;
        assert!(bind(db, Provider::Codex, &second, &first).is_err());
        assert!(load(db, &second)?.session.is_none());
        bind(db, Provider::Codex, &second, &uuid()?)?;
        Ok(())
    }

    #[test]
    fn account_scope_constrains_binding() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let pages = Pages::open(&dir.path().join("pages.sqlite"))?;
        pages.create("a", None)?;
        pages.create("b", None)?;
        let db = &pages.0;
        for (rig, root) in [("a", "one"), ("b", "two"), ("c", "two")] {
            db.execute(
                "INSERT INTO conversations(rig,cwd,account,root) VALUES(?,'nodes/1','demo',?)",
                [rig, root],
            )?;
        }
        bind(db, Provider::Claude, "a", "same")?;
        bind(db, Provider::Claude, "b", "same")?;
        assert!(discard_unbound(db, "a").is_err());
        assert!(bind(db, Provider::Claude, "b", "other").is_err());
        assert!(bind(db, Provider::Claude, "c", "same").is_err());
        assert_eq!(load(db, "a")?.session.as_deref(), Some("same"));
        Ok(())
    }
}
