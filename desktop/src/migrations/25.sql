-- The launch record and work history stay immutable when a chat moves.
CREATE TABLE conversation_home (
    rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    node INTEGER NOT NULL REFERENCES pages(id),
    personal INTEGER NOT NULL DEFAULT 0,
    UNIQUE(node,rig)
) STRICT;
INSERT INTO conversation_home(rig,node,personal)
    SELECT l.rig,min(l.node),EXISTS(SELECT 1 FROM team_mail m WHERE m.request=l.rig AND m.personal)
    FROM links l WHERE l.initial GROUP BY l.rig HAVING count(*)=1;

-- A null choice keeps a deliberate clearing distinct from a fresh node.
CREATE TABLE main_chat (
    node INTEGER PRIMARY KEY REFERENCES pages(id),
    rig TEXT,
    FOREIGN KEY(node,rig) REFERENCES conversation_home(node,rig) ON DELETE CASCADE
) STRICT;
INSERT INTO main_chat(node,rig)
    SELECT h.node, CASE WHEN count(*)=1 AND max(h.personal) THEN min(h.rig) END
    FROM conversation_home h JOIN conversations c USING(rig)
    WHERE c.session IS NOT NULL AND c.pilot IS NULL GROUP BY h.node;

CREATE TABLE node_title_lock(node INTEGER PRIMARY KEY REFERENCES pages(id)) STRICT;
CREATE TABLE chat_title_lock(rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE) STRICT;

-- One current observation per contributor. An edit invalidates suggestions
-- for the old title even if the user later types that same title again.
CREATE TABLE node_observation(
 node INTEGER NOT NULL REFERENCES pages(id),
 rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
 at INTEGER NOT NULL, fact TEXT NOT NULL, proposed TEXT, PRIMARY KEY(node,rig)
) STRICT;
CREATE TABLE chat_proposal(
 rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
 proposed TEXT NOT NULL
) STRICT;
CREATE TRIGGER forget_node_proposals AFTER UPDATE OF title ON pages WHEN old.title<>new.title BEGIN
 UPDATE node_observation SET proposed=NULL WHERE node=new.id AND proposed IS NOT NULL;
END;
CREATE TRIGGER forget_locked_node AFTER INSERT ON node_title_lock BEGIN
 UPDATE node_observation SET proposed=NULL WHERE node=new.node AND proposed IS NOT NULL;
END;
CREATE TRIGGER forget_locked_chat AFTER INSERT ON chat_title_lock BEGIN
 DELETE FROM chat_proposal WHERE rig=new.rig;
END;
CREATE TRIGGER forget_chat_proposal AFTER UPDATE OF name ON conversation_names BEGIN
 DELETE FROM chat_proposal WHERE rig=new.rig;
END;
CREATE TRIGGER forget_new_name AFTER INSERT ON conversation_names BEGIN
 DELETE FROM chat_proposal WHERE rig=new.rig;
END;

-- A Ready chat has an identity but no native reservation. Its creation
-- node is immutable, even if the user moves its home before first send.
ALTER TABLE node_draft RENAME TO old_draft;
CREATE TABLE node_draft (
    node INTEGER NOT NULL REFERENCES pages(id),
    request TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE,
    text TEXT NOT NULL,
    edit TEXT NOT NULL
) STRICT;
INSERT INTO conversations(rig,cwd,account,root,provider)
 SELECT request,'conversations/'||request,'','','codex' FROM old_draft ORDER BY node;
INSERT INTO node_draft SELECT node,request,text,request FROM old_draft;
INSERT INTO conversation_home SELECT request,node,1 FROM node_draft;
INSERT OR IGNORE INTO main_chat SELECT node,request FROM node_draft;
INSERT INTO conversation_names SELECT request,substr(trim(title),1,96)
 FROM node_draft JOIN pages ON id=node WHERE trim(title)<>'';
DROP TABLE old_draft;

-- Locking invalidates in-flight readers even after an immediate unlock.
CREATE TABLE node_epoch(node INTEGER PRIMARY KEY REFERENCES pages(id), epoch INTEGER NOT NULL) STRICT;
CREATE TABLE chat_epoch(rig TEXT PRIMARY KEY REFERENCES conversations(rig) ON DELETE CASCADE, epoch INTEGER NOT NULL) STRICT;
CREATE TRIGGER invalidate_chat_name AFTER INSERT ON chat_title_lock BEGIN
 INSERT INTO chat_epoch VALUES(new.rig,1) ON CONFLICT DO UPDATE SET epoch=epoch+1;
END;
CREATE TRIGGER invalidate_old_name AFTER UPDATE OF name ON conversation_names BEGIN
 INSERT INTO chat_epoch VALUES(new.rig,1) ON CONFLICT DO UPDATE SET epoch=epoch+1;
END;

CREATE TABLE node_review(
 node INTEGER PRIMARY KEY REFERENCES pages(id), generation INTEGER NOT NULL,
 through INTEGER NOT NULL, at INTEGER NOT NULL, summary TEXT NOT NULL, proposed TEXT
) STRICT;
CREATE TRIGGER invalidate_node_name AFTER INSERT ON node_title_lock BEGIN
 INSERT INTO node_epoch VALUES(new.node,1) ON CONFLICT DO UPDATE SET epoch=epoch+1;
 UPDATE node_review SET proposed=NULL WHERE node=new.node AND proposed IS NOT NULL;
END;
CREATE TRIGGER invalidate_review_title AFTER UPDATE OF title ON pages WHEN old.title<>new.title BEGIN
 UPDATE node_review SET proposed=NULL WHERE node=new.id AND proposed IS NOT NULL;
END;

-- One change marker per contributor and source. Never use wall time as a
-- cursor. Repeated observations in the same second must remain distinguishable.
CREATE TABLE node_input(
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 node INTEGER NOT NULL REFERENCES pages(id), rig TEXT NOT NULL REFERENCES conversations(rig) ON DELETE CASCADE,
 kind TEXT NOT NULL, UNIQUE(node,rig,kind)
) STRICT;
CREATE INDEX node_inputs ON node_input(node,id);
INSERT INTO node_input(node,rig,kind)
 SELECT DISTINCT page,rig,'publication' FROM publication
 UNION SELECT DISTINCT page,rig,'journal' FROM journal_pages
 UNION SELECT l.node,l.rig,'request' FROM links l JOIN team_mail m ON l.rig=m.request WHERE l.initial AND m.personal;
-- Outer statements can override OR REPLACE in a trigger. Explicitly take
-- the fresh sequence number on conflict, including on an observation upsert.
CREATE TRIGGER observe_node AFTER INSERT ON node_observation BEGIN
 INSERT INTO node_input(node,rig,kind) VALUES(new.node,new.rig,'observation')
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER revise_observation AFTER UPDATE OF fact,at ON node_observation BEGIN
 INSERT INTO node_input(node,rig,kind) VALUES(new.node,new.rig,'observation')
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER published_input AFTER INSERT ON publication BEGIN
 INSERT INTO node_input(node,rig,kind) VALUES(new.page,new.rig,'publication')
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER journal_input AFTER INSERT ON journal_pages BEGIN
 INSERT INTO node_input(node,rig,kind) VALUES(new.page,new.rig,'journal')
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER remove_journal_input AFTER DELETE ON journal_pages BEGIN
 INSERT INTO node_input(node,rig,kind) VALUES(old.page,old.rig,'journal')
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
CREATE TRIGGER request_input AFTER INSERT ON team_mail WHEN new.personal BEGIN
 INSERT INTO node_input(node,rig,kind)
 SELECT node,rig,'request' FROM links WHERE rig=new.request AND initial
 ON CONFLICT(node,rig,kind) DO UPDATE SET id=excluded.id;
END;
