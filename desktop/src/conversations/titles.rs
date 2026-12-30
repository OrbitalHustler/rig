//! Narrow evidence for an on-demand reader. No native session, paths, or tool output.
use super::*;

pub(crate) fn proposals(db: &Connection) -> Result<Value> {
    let mut nodes = BTreeMap::<i64, Vec<String>>::new();
    let mut stmt=db.prepare("SELECT node,proposed FROM (SELECT node,proposed,at,rig FROM node_observation UNION ALL SELECT node,proposed,at,'' FROM node_review) WHERE proposed IS NOT NULL ORDER BY at DESC,rig")?;
    let mut rows = stmt.query([])?;
    while let Some(r) = rows.next()? {
        let titles = nodes.entry(r.get(0)?).or_default();
        let title = r.get(1)?;
        if titles.len() < 3 && !titles.contains(&title) {
            titles.push(title)
        }
    }
    Ok(json!(nodes))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Source {
    node: Option<i64>,
    rig: Option<String>,
}

pub(crate) fn evidence(db: &Connection, target: Source) -> Result<Value> {
    let tx = db.unchecked_transaction()?;
    let data = match (target.node, target.rig) {
        (Some(node), None) => review::input(&tx, node, false)?,
        (None, Some(key)) => {
            let mut info=tx.query_one("SELECT name, (SELECT substr(coalesce(original,words),1,1200) FROM team_mail WHERE request=?1 AND personal),
             (SELECT substr(lines,1,1400) FROM summary WHERE rig=?1 AND lines IS NOT NULL ORDER BY id DESC LIMIT 1), coalesce((SELECT epoch FROM chat_epoch WHERE rig=?1),0)
             FROM conversations LEFT JOIN conversation_names USING(rig) WHERE rig=?1 AND (session IS NOT NULL OR rig IN (SELECT request FROM node_draft))
             AND NOT EXISTS(SELECT 1 FROM chat_title_lock WHERE rig=?1)",[&key],|r|Ok(json!({"conversation":true,"epoch":r.get::<_,i64>(3)?,
              "title":r.get::<_,Option<String>>(0)?,"request":r.get::<_,Option<String>>(1)?,"summary":r.get::<_,Option<String>>(2)?})))?;
            let mut stmt=tx.prepare("SELECT substr(p.title,1,200),substr(o.fact,1,512) FROM node_observation o JOIN pages p ON p.id=o.node WHERE o.rig=? AND p.deleted IS NULL ORDER BY o.at DESC LIMIT 12")?;
            info["contributions"] = json!(
                stmt.query_map([key], |r| Ok(json!([
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?
                ])))?
                .collect::<rusqlite::Result<Vec<_>>>()?
            );
            info
        }
        _ => anyhow::bail!("Select a node or a conversation"),
    };
    Ok(data)
}

#[cfg(test)]
mod tests {
    use super::*;
    use home::{Change, change};

    #[test]
    fn reads_all_contributors_without_main_and_rejects_locked_titles() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        db.pragma_update(None, "foreign_keys", true)?;
        crate::versions::startup(&mut db)?;
        db.execute_batch("INSERT INTO pages(token,title) VALUES('n','Support');
         INSERT INTO conversations(number,rig,cwd,account,root,session,provider)
         VALUES(1,'a','one','x','r','1','codex'),(2,'b','two','x','r','2','claude');
         INSERT INTO conversation_home(rig,node) VALUES('a',1);
         INSERT INTO publication VALUES(1,1,'b',NULL);
         INSERT INTO node_observation VALUES(1,'a',4,'initial patch','Fix support'),(1,'b',6,'reviewed',NULL);
         INSERT INTO chat_proposal VALUES('a','Review draft');")?;
        let node = || Source {
            node: Some(1),
            rig: None,
        };
        let chat = || Source {
            node: None,
            rig: Some("a".into()),
        };
        let info = evidence(&db, node())?;
        assert_eq!(info["contributors"][0]["observation"], "reviewed");
        assert_eq!(info["contributors"][1]["observation"], "initial patch");
        assert_eq!(
            evidence(&db, chat())?["contributions"],
            json!([["Support", "initial patch"]])
        );
        let rename = || Change::Rename {
            rig: "a".into(),
            previous: None,
            title: "Draft patch".into(),
            locked: false,
        };
        change(
            &mut db,
            Change::LockNode {
                node: 1,
                locked: true,
            },
        )?;
        change(
            &mut db,
            Change::LockChat {
                rig: "a".into(),
                locked: true,
            },
        )?;
        assert!(evidence(&db, node()).is_err() && evidence(&db, chat()).is_err());
        assert_eq!(change(&mut db, rename())?, false);
        assert_eq!(proposals(&db)?, json!({}));
        assert!(!db.prepare("SELECT 1 FROM chat_proposal")?.exists([])?);
        change(
            &mut db,
            Change::LockChat {
                rig: "a".into(),
                locked: false,
            },
        )?;
        assert_eq!(change(&mut db, rename())?, true);
        assert_eq!(change(&mut db, rename())?, false);
        Ok(())
    }
}
