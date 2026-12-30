//! A stable place in the tree. Neither a visit nor a filesystem grant.
use super::*;

pub(super) fn visible_home(db: &Connection, key: &str) -> rusqlite::Result<Option<i64>> {
    db.prepare_cached("SELECT node FROM conversation_home JOIN pages ON pages.id=node WHERE rig=? AND deleted IS NULL")?.query_row([key],|r|r.get(0)).optional()
}

pub(super) fn place(db: &Connection, key: &str, nodes: &[i64], pilot: Option<u64>) -> Result<()> {
    if let [node] = nodes {
        db.execute(
            "INSERT INTO conversation_home(rig,node) VALUES(?,?)",
            params![key, node],
        )?;
    } else if let Some(pilot) = pilot {
        db.execute(
            "INSERT INTO conversation_home(rig,node)
            SELECT ?,h.node FROM conversation_home h JOIN conversations c USING(rig)
            JOIN pages p ON p.id=h.node WHERE c.number=? AND p.deleted IS NULL",
            params![key, pilot],
        )?;
    }
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Create {
        rig: String,
        node: i64,
    },
    Move {
        rig: String,
        previous: Option<i64>,
        node: Option<i64>,
        main: bool,
    },
    Choose {
        node: i64,
        previous: Option<String>,
        rig: Option<String>,
    },
    LockNode {
        node: i64,
        locked: bool,
    },
    LockChat {
        rig: String,
        locked: bool,
    },
    Rename {
        rig: String,
        previous: Option<String>,
        title: String,
        locked: bool,
    },
}

pub(crate) fn change(db: &mut Connection, change: Change) -> Result<Value> {
    let tx = db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
    match change {
        Change::Create { rig, node } => {
            ensure!(
                visible(&tx, node)? && lowercase_uuid(&rig) && !native_selector(&tx, &rig)?,
                "Invalid conversation"
            );
            if !tx
                .prepare("SELECT 1 FROM node_draft WHERE request=? AND node=?")?
                .exists(params![rig, node])?
            {
                tx.execute("INSERT INTO conversations(rig,cwd,account,root,provider) VALUES(?,?,'','','codex')",params![rig,managed_folder(&rig)])?;
                tx.execute(
                    "INSERT INTO node_draft(node,request,text,edit) VALUES(?1,?2,'',?2)",
                    params![node, rig],
                )?;
                tx.execute(
                    "INSERT INTO conversation_home(rig,node,personal) VALUES(?,?,1)",
                    params![rig, node],
                )?;
                tx.execute(
                    "INSERT OR IGNORE INTO main_chat(node,rig) VALUES(?,?)",
                    params![node, rig],
                )?;
                tx.execute("INSERT INTO conversation_names SELECT ?1,substr(trim(title),1,96) FROM pages WHERE id=?2 AND trim(title)<>''",params![rig,node])?;
            }
        }
        Change::Move {
            rig,
            previous,
            node,
            main,
        } => {
            if let Some(id) = node {
                ensure!(visible(&tx, id)?, "Node unavailable");
            }
            let current = tx.query_row(
                "SELECT p.id,p.id IS NOT NULL AND m.rig IS NOT NULL FROM conversations c
                LEFT JOIN conversation_home h USING(rig) LEFT JOIN main_chat m USING(node,rig)
                LEFT JOIN pages p ON p.id=h.node AND p.deleted IS NULL
                WHERE c.rig=? AND (c.session IS NOT NULL OR c.rig IN (SELECT request FROM node_draft))",
                [&rig],
                |r| Ok((r.get::<_, Option<i64>>(0)?, r.get::<_, bool>(1)?)),
            )?;
            if current != (previous, main) {
                return Ok(json!(false));
            }
            if previous != node {
                tx.execute("UPDATE main_chat SET rig=NULL WHERE rig=?", [&rig])?;
                tx.execute("DELETE FROM conversation_home WHERE rig=?", [&rig])?;
                place(&tx, &rig, node.as_slice(), None)?;
            }
        }
        Change::Choose {
            node,
            previous,
            rig,
        } => {
            ensure!(visible(&tx, node)?, "Node unavailable");
            let current: Option<String> = tx.query_one(
                "SELECT (SELECT rig FROM main_chat WHERE node=?)",
                [node],
                |r| r.get(0),
            )?;
            if previous != current {
                return Ok(json!(false));
            }
            if let Some(key) = &rig {
                ensure!(
                    tx.prepare(
                        "SELECT 1 FROM conversation_home JOIN conversations USING(rig)
                  WHERE node=? AND rig=? AND (session IS NOT NULL OR rig IN (SELECT request FROM node_draft))"
                    )?
                    .exists(params![node, key])?,
                    "Choose a conversation that lives here"
                );
            }
            tx.execute("INSERT INTO main_chat(node,rig) VALUES(?,?) ON CONFLICT(node) DO UPDATE SET rig=excluded.rig",params![node,rig])?;
        }
        Change::LockNode { node, locked } => {
            ensure!(visible(&tx, node)?, "Node unavailable");
            tx.execute(
                if locked {
                    "INSERT OR IGNORE INTO node_title_lock VALUES(?)"
                } else {
                    "DELETE FROM node_title_lock WHERE node=?"
                },
                [node],
            )?;
        }
        Change::LockChat { rig, locked } => {
            tx.execute(
                if locked {
                    "INSERT OR IGNORE INTO chat_title_lock VALUES(?)"
                } else {
                    "DELETE FROM chat_title_lock WHERE rig=?"
                },
                [rig],
            )?;
        }
        Change::Rename {
            rig,
            previous,
            title,
            locked,
        } => {
            let title = SavedName::cli(&title)?;
            let ok = tx.execute(
                "INSERT INTO conversation_names(rig,name)
                SELECT rig,?2 FROM conversations WHERE rig=?1 AND (session IS NOT NULL OR rig IN (SELECT request FROM node_draft))
                AND (SELECT name FROM conversation_names WHERE rig=?1) IS ?3
                AND EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=?1)=?4
                ON CONFLICT(rig) DO UPDATE SET name=excluded.name",
                params![rig, title.0, previous, locked],
            )?;
            if ok == 0 {
                return Ok(json!(false));
            }
        }
    }
    tx.commit()?;
    Ok(json!(true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn moving_a_main_preserves_visits_and_a_worker_keeps_its_home() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        crate::versions::through(&db, 24)?;
        db.execute_batch("INSERT INTO pages(token) VALUES('a'),('b');
         INSERT INTO conversations(number,rig,cwd,account,root,session,provider)
         VALUES(1,'a','one','x','r','1','codex'),(2,'b','two','x','r','2','codex'),(3,'c','three','x','r','3','codex');
         INSERT INTO links(rig,node) VALUES('a',1),('b',1),('b',2);")?;
        crate::versions::startup(&mut db)?;
        let home = |db: &Connection, key: &str| {
            db.query_one(
                "SELECT (SELECT node FROM conversation_home WHERE rig=?)",
                [key],
                |r| r.get::<_, Option<i64>>(0),
            )
        };
        assert_eq!(home(&db, "b")?, None);
        assert_eq!(home(&db, "a")?, Some(1));
        place(&db, "c", &[], Some(1))?;
        assert_eq!(
            change(
                &mut db,
                Change::Choose {
                    node: 1,
                    previous: None,
                    rig: Some("a".into())
                }
            )?,
            true
        );
        let moving = |main| Change::Move {
            rig: "a".into(),
            previous: Some(1),
            node: Some(2),
            main,
        };
        assert_eq!(change(&mut db, moving(false))?, false);
        assert_eq!(change(&mut db, moving(true))?, true);
        assert_eq!(home(&db, "a")?, Some(2));
        assert_eq!(home(&db, "c")?, Some(1));
        assert_eq!(nodes(&db, "a")?, vec![1]);
        assert!(
            !db.prepare("SELECT 1 FROM main_chat WHERE rig IS NOT NULL")?
                .exists([])?
        );
        assert!(
            change(
                &mut db,
                Change::Choose {
                    node: 1,
                    previous: None,
                    rig: Some("a".into())
                }
            )
            .is_err()
        );
        Ok(())
    }
}
