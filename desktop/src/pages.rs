pub(crate) mod history;
use crate::versions;
use anyhow::{Context, Result, ensure};
use history::{Credit, Publication};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap},
    path::Path,
    time::Duration,
};

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Page {
    id: i64,
    revision: i64,
    parent: Option<i64>,
    title: String,
    body: String,
}

pub(crate) fn validate_title(title: &str) -> Result<()> {
    ensure!(!title.contains(['\r', '\n']), "invalid title");
    Ok(())
}

impl Page {
    pub(crate) fn validate(&self) -> Result<()> {
        validate_title(&self.title)
    }
}

fn page(row: &Row<'_>) -> rusqlite::Result<Page> {
    Ok(Page {
        id: row.get(0)?,
        title: row.get(1)?,
        body: row.get(2)?,
        parent: row.get(3)?,
        revision: row.get(4)?,
    })
}

#[derive(Serialize)]
pub(crate) struct PageSummary {
    pub(crate) id: i64,
    pub(crate) title: String,
    pub(crate) parent: Option<i64>,
}

#[derive(Serialize)]
pub struct Tree<T = Page> {
    pub(crate) pages: Vec<T>,
    undo: Option<i64>,
    #[serde(rename = "treeVersion")]
    tree_version: i64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Change {
    Move {
        roots: Vec<i64>,
        parent: Option<i64>,
        before: Option<i64>,
    },
    Delete {
        roots: Vec<i64>,
        expected: BTreeSet<i64>,
    },
    Restore {
        id: i64,
    },
}

pub struct Pages(pub(crate) Connection);

impl Pages {
    pub(crate) fn current(path: &Path) -> Result<Self> {
        let db = Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .context("Cannot open profile")?;
        db.busy_timeout(std::time::Duration::from_secs(1))?;
        db.pragma_update(None, "foreign_keys", true)?;
        versions::check_schema(&db)?;
        Ok(Self(db))
    }

    pub fn open(path: &Path) -> Result<Self> {
        Self::initialize(Connection::open_with_flags(
            path,
            rusqlite::OpenFlags::default() | rusqlite::OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?)
    }
    fn initialize(mut db: Connection) -> Result<Self> {
        db.busy_timeout(Duration::from_millis(1000))?;
        db.pragma_update(None, "foreign_keys", true)?;
        versions::startup(&mut db)?;
        Ok(Self(db))
    }

    pub fn layout(&self) -> Result<Option<Value>> {
        let saved: Option<String> = self.0.query_row(
            "SELECT COALESCE((SELECT layout FROM frame), (SELECT layout FROM workspace))",
            [],
            |row| row.get(0),
        )?;
        Ok(saved.map(|json| serde_json::from_str(&json)).transpose()?)
    }

    pub fn remember(&self, layout: Value) -> Result<()> {
        self.0.execute(
            "INSERT OR REPLACE INTO frame VALUES(1,?)",
            [serde_json::to_string(&layout)?],
        )?;
        Ok(())
    }

    #[cfg(test)]
    pub fn list(&self) -> Result<Tree> {
        read_tree(&self.0)
    }

    pub fn snapshot(&self, initial: bool) -> Result<Value> {
        let tx = self.0.unchecked_transaction()?;
        let mut value = json!({
            "sequence": versions::sequence(&tx)?,
            "tree": read_tree(&tx)?,
            "rows": crate::conversations::summaries(&tx)?,
            "reviews":crate::conversations::review::saved(&tx)?,
            "proposals":crate::conversations::titles::proposals(&tx)?,
            "lockedTitles": tx.prepare("SELECT node FROM node_title_lock")?.query_map([],|r|r.get::<_,i64>(0))?.collect::<rusqlite::Result<Vec<_>>>()?,
            "apps": crate::apps::catalog(&tx)?,
        });
        if initial {
            value["layout"] = json!(self.layout()?);
            let mut drafts = tx.prepare("SELECT edit,request,text FROM node_draft")?;
            let starts = drafts
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            if !starts.is_empty() {
                value["starts"] = json!(starts);
            }
        }
        Ok(value)
    }

    #[cfg(test)]
    pub fn edit(&mut self, edit: Edit) -> Result<Value> {
        self.commit(edit, &|_, _| {})
    }

    pub(crate) fn commit(
        &mut self,
        edit: Edit,
        publish: &impl Fn(i64, Option<i64>),
    ) -> Result<Value> {
        let target = match &edit {
            Edit::Save(Page { id, .. })
            | Edit::Command(
                PageCommand::Write { id, .. }
                | PageCommand::Append { id, .. }
                | PageCommand::Revert { id, .. },
                _,
            ) => Some(*id),
            _ => None,
        };
        let behavior = match edit {
            Edit::Command(
                PageCommand::Tree
                | PageCommand::Subtree { .. }
                | PageCommand::Read { .. }
                | PageCommand::History { .. }
                | PageCommand::Version { .. },
                _,
            ) => rusqlite::TransactionBehavior::Deferred,
            _ => rusqlite::TransactionBehavior::Immediate,
        };
        let tx = self.0.transaction_with_behavior(behavior)?;
        let before = versions::sequence(&tx)?;
        let value = match edit.apply(&tx) {
            Err(e) if e.is::<Stale>() => {
                tx.rollback()?;
                return Ok(json!({"status":"stale"}));
            }
            result => result?,
        };
        let after = versions::sequence(&tx)?;
        tx.commit()?;
        if after != before {
            publish(after, target);
        }
        Ok(value)
    }

    #[cfg(test)]
    pub fn create(&self, token: &str, parent: Option<i64>) -> Result<Page> {
        create(
            &self.0,
            token,
            parent,
            None,
            Credit::new(&self.0, None, "create", "Created")?,
        )
    }

    #[cfg(test)]
    pub fn change(&mut self, change: Change) -> Result<Option<Tree>> {
        let tx = self
            .0
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        if !apply_change(&tx, change)? {
            return Ok(None);
        }
        let tree = read_tree(&tx)?;
        tx.commit()?;
        Ok(Some(tree))
    }
}

#[derive(Debug)]
struct Stale;
impl std::fmt::Display for Stale {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Stale page or tree")
    }
}
impl std::error::Error for Stale {}

#[derive(Serialize, Deserialize)]
pub enum PageCommand {
    History {
        id: i64,
        before: Option<i64>,
    },
    Version {
        id: i64,
        revision: i64,
    },
    Revert {
        id: i64,
        to: i64,
        revision: i64,
    },
    Tree,
    Subtree {
        root: i64,
        depth: Option<i64>,
    },
    Read {
        id: i64,
    },
    Create {
        parent: Option<i64>,
        title: Option<String>,
        body: String,
    },
    Append {
        id: i64,
        body: String,
    },
    Write {
        id: i64,
        revision: i64,
        title: Option<String>,
        body: String,
    },
    Move {
        id: i64,
        parent: Option<i64>,
        before: Option<i64>,
        tree_version: i64,
    },
    Delete {
        id: i64,
        tree_version: i64,
    },
    Restore {
        id: i64,
        tree_version: i64,
    },
}

#[derive(Serialize, Deserialize, Default)]
pub struct PageCopy {
    pub title: String,
    pub body: String,
}

pub(crate) enum Edit {
    Create {
        copy: Option<PageCopy>,
        version: i64,
        token: String,
        parent: Option<i64>,
    },
    Change {
        version: i64,
        change: Change,
    },
    Save(Page),
    Command(PageCommand, Option<Publication>),
}

fn check_tree(db: &Connection, version: i64) -> Result<()> {
    ensure!(versions::topology(db)? == version, Stale);
    Ok(())
}

impl Edit {
    fn apply(self, db: &Connection) -> Result<Value> {
        match self {
            Self::Create {
                copy,
                version,
                token,
                parent,
            } => {
                check_tree(db, version)?;
                let credit = if copy.is_some() {
                    Credit::new(db, None, "copy", "Kept as copy")?
                } else {
                    Credit::new(db, None, "create", "Created")?
                };
                let page = create(db, &token, parent, copy, credit)?;
                Ok(json!({"status":"changed","tree":read_tree(db)?,"page":page}))
            }
            Self::Change { version, change } => {
                check_tree(db, version)?;
                ensure!(apply_change(db, change)?, Stale);
                Ok(json!({"status":"changed","tree":read_tree(db)?}))
            }
            Self::Save(draft) => {
                let current = read(db, draft.id)?;
                let Some(page) = current else {
                    return Ok(json!({"status":"conflict","page":null}));
                };
                if (page.title.as_str(), page.body.as_str())
                    == (draft.title.as_str(), draft.body.as_str())
                {
                    if page.revision > draft.revision {
                        return Ok(
                            json!({"status":"saved","revision":page.revision,"adopted":true}),
                        );
                    }
                    if page.revision == draft.revision {
                        return Ok(json!({"status":"saved","revision":page.revision}));
                    }
                }
                if page.revision != draft.revision {
                    return Ok(json!({"status":"conflict","page":page}));
                }
                let saved = write(db, draft, Credit::new(db, None, "edit", "Edited")?)?;
                Ok(json!({"status":"saved","revision":saved.revision}))
            }
            Self::Command(command, publish) => {
                let Some(id) = publish.as_ref().and_then(|p| p.request.as_deref()) else {
                    return command.apply(db, publish.as_ref());
                };
                use sha2::{Digest, Sha256};
                ensure!(crate::valid_uuid(id));
                let fingerprint = Sha256::digest(serde_json::to_vec(&(&command, &publish))?);
                if let Some((saved, result)) = db
                    .query_row(
                        "SELECT fingerprint,reply FROM page_receipt WHERE request=?",
                        [id],
                        |row| Ok((row.get::<_, Vec<u8>>(0)?, row.get::<_, String>(1)?)),
                    )
                    .optional()?
                {
                    if saved != fingerprint.as_slice() {
                        return Err(crate::transport::Refusal(
                            "Request ID already used for a different page command".into(),
                        )
                        .into());
                    }
                    return Ok(serde_json::from_str(&result)?);
                }
                let value = command.apply(db, publish.as_ref())?;
                db.execute(
                    "INSERT INTO page_receipt(request,fingerprint,reply) VALUES(?,?,?)",
                    params![id, fingerprint.as_slice(), serde_json::to_string(&value)?],
                )?;
                Ok(value)
            }
        }
    }
}

impl PageCommand {
    pub(crate) fn publishes(&self) -> bool {
        matches!(
            self,
            Self::Create { .. } | Self::Write { .. } | Self::Append { .. } | Self::Revert { .. }
        )
    }
    pub(crate) fn validate(&self) -> Result<()> {
        if let Self::Create {
            title: Some(title), ..
        }
        | Self::Write {
            title: Some(title), ..
        } = self
        {
            validate_title(title)?;
        }
        Ok(())
    }

    fn apply(self, db: &Connection, publish: Option<&Publication>) -> Result<Value> {
        let credit = |op, reason| Credit::new(db, publish, op, reason);
        let current = |id| read(db, id)?.ok_or_else(|| anyhow::Error::new(Stale));
        match self {
            Self::History { id, before } => {
                ensure!(visible(db, id)?, Stale);
                return history::list(db, id, before);
            }
            Self::Version { id, revision } => {
                return Ok(json!(history::version(db, id, revision)?));
            }
            Self::Revert { id, to, revision } => {
                let live = current(id)?;
                ensure!(live.revision == revision && to < revision, Stale);
                let mut source = credit("revert", "Brought back")?;
                source.source = Some(to);
                return Ok(json!(write(db, history::version(db, id, to)?, source)?));
            }
            Self::Tree => (),
            Self::Subtree { root, depth } => {
                return Ok(json!(read_outline(db, Some(root), depth)?));
            }
            Self::Read { id } => return Ok(json!(current(id)?)),
            Self::Create {
                parent,
                title,
                body,
            } => {
                return Ok(json!(create(
                    db,
                    &crate::uuid()?,
                    parent,
                    Some(PageCopy {
                        title: title.unwrap_or_default(),
                        body
                    }),
                    credit("create", "Created")?
                )?));
            }
            Self::Append { id, body } => {
                let mut page = current(id)?;
                page.body.push_str(&body);
                return Ok(json!(write(db, page, credit("append", "append")?)?));
            }
            Self::Write {
                id,
                revision,
                title,
                body,
            } => {
                let mut page = current(id)?;
                ensure!(revision == page.revision, Stale);
                if let Some(title) = title {
                    page.title = title;
                }
                page.body = body;
                return Ok(json!(write(db, page, credit("write", "write")?)?));
            }
            Self::Move {
                id,
                parent,
                before,
                tree_version,
            } => {
                check_tree(db, tree_version)?;
                move_pages(db, &[id], parent, before)?;
            }
            Self::Delete { id, tree_version } => {
                check_tree(db, tree_version)?;
                ensure!(delete_pages(db, &[id], None)?, Stale);
            }
            Self::Restore { id, tree_version } => {
                check_tree(db, tree_version)?;
                apply_change(db, Change::Restore { id })?;
            }
        }
        Ok(json!(read_outline(db, None, None)?))
    }
}

fn read(db: &Connection, id: i64) -> Result<Option<Page>> {
    Ok(db
        .query_row(
            "SELECT id,title,body,parent_id,revision FROM pages WHERE id=? AND deleted IS NULL",
            [id],
            page,
        )
        .optional()?)
}

fn write(db: &Connection, draft: Page, credit: Credit) -> Result<Page> {
    let changed = db.execute(
        "UPDATE pages SET title=?1,body=?2,author=?4,author_rig=?5,operation=?6,reason=?7,source_revision=?8,
          edited=cast(unixepoch('subsec')*1000 as integer) WHERE id=?3 AND (title!=?1 OR body!=?2)",
        params![draft.title, draft.body, draft.id,
            credit.author, credit.rig, credit.operation, credit.reason, credit.source,],
    )?;
    if changed > 0 {
        credit.record(db, draft.id)?;
    }
    read(db, draft.id)?.context("Missing saved page")
}

fn create(
    db: &Connection,
    token: &str,
    parent: Option<i64>,
    copy: Option<PageCopy>,
    credit: Credit,
) -> Result<Page> {
    // A copy receipt can be lost before someone moves or deletes the new page.
    // Return the original receipt even when the live tree no longer contains it.
    let follow_token = copy.is_some();
    let PageCopy { title, body } = copy.unwrap_or_default();
    let inserted = db.execute(
        "INSERT INTO pages(token,parent_id,position,title,body,author,author_rig,operation,reason,edited)
         SELECT ?1,?2,(SELECT coalesce(max(position),0)+1 FROM pages WHERE parent_id IS ?2),
            ?3,?4,?5,?6,?7,?8,cast(unixepoch('subsec')*1000 as integer)
         WHERE ?2 IS NULL OR EXISTS(SELECT 1 FROM pages WHERE id=?2 AND deleted IS NULL)
         ON CONFLICT(token) DO NOTHING",
        params![token, parent, title, body,
            credit.author, credit.rig, credit.operation, credit.reason,],
    )?;
    // A restore trigger can advance the inserted ID. Credit the same page we return.
    let created = db
        .query_row(
            "SELECT id,title,body,parent_id,revision FROM pages
         WHERE token=? AND (? OR (parent_id IS ? AND deleted IS NULL))",
            params![token, follow_token, parent],
            page,
        )
        .optional()?
        .ok_or(Stale)?;
    if inserted > 0 {
        credit.record(db, created.id)?;
    }
    Ok(created)
}

fn apply_change(db: &Connection, change: Change) -> Result<bool> {
    match change {
        Change::Move {
            roots,
            parent,
            before,
        } => move_pages(db, &roots, parent, before)?,
        Change::Delete { roots, expected } => return delete_pages(db, &roots, Some(&expected)),
        Change::Restore { id } => {
            ensure!(undo_root(db, None)? == Some(id), Stale);
            db.execute(
                "UPDATE pages SET deleted=NULL
                 WHERE deleted=(SELECT deleted FROM pages WHERE id=?)",
                [id],
            )?;
        }
    }
    Ok(true)
}

pub(crate) fn visible(db: &Connection, id: i64) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pages WHERE id=? AND deleted IS NULL)",
        [id],
        |row| row.get(0),
    )?)
}

// The same root identifies a deletion group in the tree, restore and CLI
// guidance. Only the latest group (no page specified) can be restored.
pub(crate) fn undo_root(db: &Connection, page: Option<i64>) -> Result<Option<i64>> {
    Ok(db
        .query_row(
            "SELECT p.id FROM pages p LEFT JOIN pages parent ON parent.id=p.parent_id
             WHERE p.deleted=(SELECT max(deleted) FROM pages WHERE ?1 IS NULL OR id=?1)
               AND parent.deleted IS NOT p.deleted ORDER BY p.id LIMIT 1",
            [page],
            |row| row.get(0),
        )
        .optional()?)
}

fn read_tree(db: &Connection) -> Result<Tree> {
    query_tree(db, "id,title,body,parent_id,revision", page)
}

pub(crate) fn read_outline(
    db: &Connection,
    root: Option<i64>,
    depth: Option<i64>,
) -> Result<Tree<PageSummary>> {
    let mut tree = query_tree(db, "id,title,parent_id", |row| {
        Ok(PageSummary {
            id: row.get(0)?,
            title: row.get(1)?,
            parent: row.get(2)?,
        })
    })?;
    // Positions are local to each parent. Stack siblings in reverse query
    // order so each pop visits the next child before the parent's sibling.
    let mut children = HashMap::<_, Vec<_>>::new();
    let mut stack = Vec::new();
    for page in tree.pages.drain(..).rev() {
        if root.map_or(page.parent.is_none(), |id| page.id == id) {
            stack.push((page, 0));
        } else if let Some(parent) = page.parent {
            children.entry(parent).or_default().push(page);
        }
    }
    ensure!(root.is_none() || !stack.is_empty(), Stale);
    while let Some((page, level)) = stack.pop() {
        if depth.is_none_or(|limit| level < limit)
            && let Some(branch) = children.remove(&page.id)
        {
            stack.extend(branch.into_iter().map(|child| (child, level + 1)));
        }
        tree.pages.push(page);
    }
    Ok(tree)
}

fn query_tree<T>(
    db: &Connection,
    columns: &str,
    decode: fn(&Row<'_>) -> rusqlite::Result<T>,
) -> Result<Tree<T>> {
    let mut query = db.prepare(&format!(
        "SELECT {columns} FROM pages WHERE deleted IS NULL ORDER BY position,id"
    ))?;
    let pages = query
        .query_map([], decode)?
        .collect::<rusqlite::Result<_>>()?;
    Ok(Tree {
        pages,
        undo: undo_root(db, None)?,
        tree_version: versions::topology(db)?,
    })
}

fn delete_pages(db: &Connection, roots: &[i64], expected: Option<&BTreeSet<i64>>) -> Result<bool> {
    for &id in roots {
        if !visible(db, id)? {
            return Ok(false);
        }
    }
    let affected = db
        .prepare(
            "WITH RECURSIVE branch(id) AS (
            SELECT id FROM pages WHERE id IN (SELECT value FROM json_each(?1)) AND deleted IS NULL
            UNION
            SELECT p.id FROM pages p JOIN branch b ON p.parent_id=b.id WHERE p.deleted IS NULL
        ) UPDATE pages SET deleted=(SELECT coalesce(max(deleted),0)+1 FROM pages)
          WHERE id IN branch RETURNING id",
        )?
        .query_map([serde_json::to_string(roots)?], |row| row.get(0))?
        .collect::<rusqlite::Result<BTreeSet<i64>>>()?;
    Ok(expected.is_none_or(|ids| affected == *ids))
}

fn move_pages(
    db: &Connection,
    roots: &[i64],
    parent: Option<i64>,
    before: Option<i64>,
) -> Result<()> {
    let moving = roots.iter().copied().collect::<BTreeSet<_>>();
    ensure!(moving.len() == roots.len(), Stale);
    if let Some(parent) = parent {
        ensure!(visible(db, parent)?, Stale);
    }
    // Neither the destination nor another root may be inside a moved branch.
    let valid: bool = db.query_row(
        "WITH RECURSIVE moving(id) AS (SELECT value FROM json_each(?1)),
        ancestors(id) AS (
            SELECT parent_id FROM pages WHERE id IN moving
            UNION SELECT ?2
            UNION SELECT p.parent_id FROM pages p JOIN ancestors a ON p.id=a.id
        ) SELECT (SELECT count(*) FROM pages WHERE id IN moving AND deleted IS NULL)=(SELECT count(*) FROM moving)
             AND NOT EXISTS(SELECT 1 FROM ancestors WHERE id IN moving)",
        params![serde_json::to_string(roots)?, parent], |row| row.get(0))?;
    ensure!(valid, Stale);
    // Keep deleted siblings in order so undo can restore them in place.
    let mut query = db.prepare("SELECT id FROM pages WHERE parent_id IS ? ORDER BY position,id")?;
    let mut siblings = query
        .query_map([parent], |row| row.get::<_, i64>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    siblings.retain(|id| !moving.contains(id));
    let index = if let Some(anchor) = before {
        ensure!(visible(db, anchor)?, Stale);
        siblings.iter().position(|p| *p == anchor).context(Stale)?
    } else {
        siblings.len()
    };
    siblings.splice(index..index, roots.iter().copied());
    let mut update = db.prepare(
        "UPDATE pages SET parent_id=?1,position=?2
         WHERE id=?3 AND (parent_id IS NOT ?1 OR position!=?2)",
    )?;
    for (index, page) in siblings.into_iter().enumerate() {
        update.execute(params![parent, index as i64 + 1, page])?;
    }
    Ok(())
}

#[test]
fn bootstrap_rejects_unsupported_versions() -> Result<()> {
    for version in [-1, crate::versions::LATEST as i64 + 1] {
        let db = Connection::open_in_memory()?;
        db.pragma_update(None, "user_version", version)?;
        assert!(Pages::initialize(db).is_err());
    }
    Ok(())
}

#[test]
fn replay_preserves_edits_and_save_never_inserts() -> Result<()> {
    let mut pages = Pages::initialize(Connection::open_in_memory()?)?;
    let mut first = pages.create("one", None)?;
    first.body = "text\n".into();
    pages.edit(Edit::Save(first.clone()))?;
    first.revision += 1;
    assert_eq!(pages.create("one", None)?, first);
    let second = pages.create("two", Some(first.id))?;
    assert_eq!(
        pages.edit(Edit::Save(Page {
            id: 99,
            ..second.clone()
        }))?["status"],
        "conflict"
    );
    assert_eq!(pages.list()?.pages, vec![first, second]);
    Ok(())
}

#[test]
fn save_cannot_reparent() -> Result<()> {
    let mut pages = Pages::initialize(Connection::open_in_memory()?)?;
    let root = pages.create("root", None)?;
    assert!(pages.create("orphan", Some(0)).is_err());
    assert!(pages.create("self", Some(root.id + 1)).is_err());
    let child = pages.create("child", Some(root.id))?;
    assert_eq!(child.parent, Some(root.id));
    assert_eq!(pages.create("child", Some(root.id))?, child);
    assert!(pages.create("child", None).is_err());
    pages.edit(Edit::Save(Page {
        parent: None,
        ..child.clone()
    }))?;
    assert_eq!(pages.list()?.pages, vec![root, child]);
    Ok(())
}

#[cfg(test)]
mod management {
    use super::*;
    use Change::*;

    #[test]
    fn moving_changes_only_the_edge_and_order() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let a = db.create("a", None)?.id;
        let b = db.create("b", None)?.id;
        let child = db.create("child", Some(a))?.id;
        let leaf = db.create("leaf", Some(child))?.id;
        let initial = db.list()?.pages;
        for (parent, before) in [
            (Some(a), None),
            (Some(leaf), None),
            (None, Some(leaf)),
            (Some(99), None),
            (None, Some(a)),
        ] {
            assert!(
                db.change(Move {
                    roots: vec![a],
                    parent,
                    before
                })
                .is_err()
            );
            assert_eq!(db.list()?.pages, initial);
        }
        let change = Move {
            roots: vec![child],
            parent: None,
            before: Some(b),
        };
        db.change(change.clone())?;
        let tree = db.change(change)?.unwrap();
        assert_eq!(
            tree.pages
                .iter()
                .filter(|p| p.parent.is_none())
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            [a, child, b]
        );
        assert_eq!(
            tree.pages.iter().find(|p| p.id == leaf).unwrap().parent,
            Some(child)
        );
        Ok(())
    }

    #[test]
    fn batch_replay_preserves_order_and_older_undo() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let leaf = db.create("leaf", None)?.id;
        let a = db.create("a", None)?.id;
        let b = db.create("b", None)?.id;
        let dest = db.create("dest", None)?.id;
        let old = db.create("old", Some(a))?.id;
        db.change(Delete {
            roots: vec![old],
            expected: [old].into(),
        })?;
        db.change(Move {
            roots: vec![leaf],
            parent: Some(a),
            before: None,
        })?;
        let before = db.list()?.pages;
        for (roots, parent) in [
            (vec![b, a], leaf),
            (vec![a, leaf], dest),
            (vec![a, 99], dest),
            (vec![b, b], dest),
        ] {
            assert!(
                db.change(Move {
                    roots,
                    parent: Some(parent),
                    before: None
                })
                .is_err()
            );
            assert_eq!(db.list()?.pages, before);
        }
        let movement = Move {
            roots: vec![a, b],
            parent: Some(dest),
            before: None,
        };
        db.change(movement.clone())?;
        let late = db.create("late", Some(dest))?.id;
        let moved = db.change(movement.clone())?.unwrap().pages;
        assert_eq!(
            moved
                .iter()
                .filter(|p| p.parent == Some(dest))
                .map(|p| p.id)
                .collect::<Vec<_>>(),
            [late, a, b]
        );
        assert_eq!(db.change(movement)?.unwrap().pages, moved);
        let wrong = Delete {
            roots: vec![a, b],
            expected: [a, b, dest].into(),
        };
        assert!(db.change(wrong.clone())?.is_none());
        assert_eq!(db.list()?.pages, moved);
        let deletion = Delete {
            roots: vec![a, b],
            expected: [a, b, leaf].into(),
        };
        let deleted = db.change(deletion.clone())?.unwrap();
        assert!(db.change(wrong)?.is_none());
        assert!(db.change(deletion)?.is_none());
        assert_eq!(deleted.undo, Some(a));
        let restore = Restore { id: a };
        let tree = db.change(restore.clone())?.unwrap();
        assert!(db.change(restore).is_err());
        assert_eq!(tree.pages, moved);
        assert_eq!(tree.undo, Some(old));
        Ok(())
    }

    #[test]
    fn stale_membership_preserves_tree_and_previous_undo() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let root = db.create("root", None)?.id;
        let old = db.create("old", Some(root))?.id;
        db.change(Delete {
            roots: vec![old],
            expected: [old].into(),
        })?
        .unwrap();
        db.create("new", Some(root))?;
        let before = db.list()?;
        assert!(
            db.change(Delete {
                roots: vec![root],
                expected: [root, old].into()
            })?
            .is_none()
        );
        assert_eq!(db.list()?.pages, before.pages);
        assert_eq!(db.list()?.undo, Some(old));
        Ok(())
    }

    #[test]
    fn retry_restores_exactly_one_batch() -> Result<()> {
        let mut db = Pages::initialize(Connection::open_in_memory()?)?;
        let root = db.create("root", None)?;
        let child = db.create("child", Some(root.id))?;
        let leaf = db.create("leaf", Some(child.id))?;
        db.change(Delete {
            roots: vec![child.id],
            expected: [child.id, leaf.id].into(),
        })?;
        assert!(db.create("bad", Some(leaf.id)).is_err());
        assert_eq!(db.edit(Edit::Save(child.clone()))?["status"], "conflict");
        assert!(
            db.change(Move {
                roots: vec![root.id],
                parent: Some(child.id),
                before: None
            })
            .is_err()
        );
        let delete = Delete {
            roots: vec![root.id],
            expected: [root.id].into(),
        };
        assert!(db.change(delete.clone())?.unwrap().pages.is_empty());
        assert!(db.change(delete)?.is_none());
        assert!(db.change(Restore { id: child.id }).is_err());
        let restore = Restore { id: root.id };
        let tree = db.change(restore.clone())?.unwrap();
        assert!(db.change(restore).is_err());
        assert_eq!(tree.undo, Some(child.id));
        assert_eq!(tree.pages, vec![root.clone()]);
        let later = db.create("later", Some(root.id))?;
        let tree = db.change(Restore { id: child.id })?.unwrap();
        assert_eq!(tree.undo, None);
        assert_eq!(tree.pages, vec![root, child, leaf, later]);
        Ok(())
    }
}

#[test]
fn page_lifecycle_and_non_reusable_versions() {
    use PageCommand::*;
    let page =
        std::cell::RefCell::new(Pages::initialize(Connection::open_in_memory().unwrap()).unwrap());
    let run = |cmd| {
        page.borrow_mut()
            .edit(Edit::Command(cmd, Some(Publication::default())))
            .unwrap()
    };
    let stale = |cmd| assert_eq!(run(cmd)["status"], "stale");
    let version = || run(Tree)["treeVersion"].as_i64().unwrap();
    let create = |parent| {
        run(Create {
            parent,
            title: Some("Title".into()),
            body: " λ\r\n".into(),
        })
    };
    assert_eq!(run(Tree), json!({"pages":[],"undo":null,"treeVersion":0}));
    let root = create(None);
    let child = create(None);
    let initial = version();
    let appended = run(Append {
        id: 1,
        body: "\ntext ".into(),
    });
    assert_eq!(appended["body"], " λ\r\n\ntext ");
    assert_eq!(appended["revision"], 2);
    stale(Write {
        id: 1,
        revision: 1,
        title: None,
        body: " λ\r\n\ntext ".into(),
    });
    assert_eq!(run(Read { id: 1 }), appended);
    let written = run(Write {
        id: 1,
        revision: 2,
        title: None,
        body: "new".into(),
    });
    assert_eq!(written["title"], root["title"]);
    assert_eq!(written["revision"], 3);
    assert_eq!(version(), initial);
    let movement = || Move {
        id: 2,
        parent: Some(1),
        before: None,
        tree_version: initial,
    };
    run(movement());
    assert_eq!(run(Read { id: 2 })["revision"], child["revision"]);
    stale(Move {
        id: 1,
        parent: Some(2),
        before: None,
        tree_version: version(),
    });
    run(Move {
        id: 2,
        parent: None,
        before: Some(1),
        tree_version: version(),
    });
    stale(movement());
    let summary = json!({"id": 2, "title": "Title", "parent": null});
    assert_eq!(run(Tree)["pages"][0], summary);
    let delete = || {
        run(Delete {
            id: 1,
            tree_version: version(),
        })
    };
    assert_eq!(delete()["undo"], 1);
    let deleted = version();
    let restore = || Restore {
        id: 1,
        tree_version: deleted,
    };
    run(restore());
    create(Some(1));
    assert_eq!(delete()["pages"], json!([summary]));
    stale(restore());
    stale(Read { id: 3 });
    assert_eq!(
        run(Restore {
            id: 1,
            tree_version: version()
        })["pages"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}
