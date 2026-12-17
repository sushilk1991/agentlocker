-- 0005: Drive for Agents access model. See DESIGN.md, "Access model".
-- One rule table replaces folder_grants. Effective access for an agent on a path is
-- (union of matching unexpired allows) minus (any matching deny). Deny always wins.
CREATE TABLE access_rules (
 id TEXT PRIMARY KEY,
 agent_id TEXT REFERENCES agents(id),            -- NULL = every agent (deny only: file lock)
 resource TEXT NOT NULL CHECK(substr(resource,1,1)='/' AND instr(resource,'//')=0),
 effect TEXT NOT NULL CHECK(effect IN('allow','deny')),
 read INTEGER NOT NULL DEFAULT 0 CHECK(read IN(0,1)),
 write INTEGER NOT NULL DEFAULT 0 CHECK(write IN(0,1)),
 "delete" INTEGER NOT NULL DEFAULT 0 CHECK("delete" IN(0,1)),
 expires_at INTEGER,
 source TEXT NOT NULL DEFAULT 'owner' CHECK(source IN('owner','migrated')),
 version INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 -- A deny carries no permission bits, so a query that forgets effect='allow'
 -- still cannot grant through a deny. Kill switches never expire.
 CHECK((effect='allow' AND read+write+"delete">=1) OR
       (effect='deny' AND read=0 AND write=0 AND "delete"=0 AND expires_at IS NULL)),
 CHECK(agent_id IS NOT NULL OR effect='deny')
);
CREATE UNIQUE INDEX access_rules_agent_resource ON access_rules(agent_id,resource) WHERE agent_id IS NOT NULL;
CREATE UNIQUE INDEX access_rules_lock ON access_rules(resource) WHERE agent_id IS NULL;
CREATE INDEX access_rules_lookup ON access_rules(agent_id,effect);

-- Same rows, same bits, same expiry: effective access is unchanged (no denies exist yet).
INSERT INTO access_rules(id,agent_id,resource,effect,read,write,"delete",expires_at,source,version,created_at)
 SELECT id,agent_id,prefix,'allow',read,write,"delete",expires_at,'migrated',version,created_at
 FROM folder_grants WHERE read+write+"delete">=1;
-- Old lockers may retain grants for a revoked agent. Guard only new grants.
CREATE TRIGGER access_rules_revoked_agent BEFORE INSERT ON access_rules
 WHEN NEW.agent_id IS NOT NULL AND (SELECT status FROM agents WHERE id=NEW.agent_id)='revoked'
 BEGIN SELECT RAISE(ABORT,'agent_revoked'); END;

-- Code that still reads the old name now fails closed. Drop the archive after one release.
ALTER TABLE folder_grants RENAME TO folder_grants_0004;

-- Approvals become opt-in per folder. Widen the operation list (CHECK needs a rebuild).
CREATE TABLE approval_rules_0005 (
 id TEXT PRIMARY KEY,
 operation TEXT NOT NULL CHECK(operation IN('file.read','file.write','file.replace','file.delete','files.list','secrets.list')),
 prefix TEXT, secret_id TEXT REFERENCES secrets(id), version INTEGER NOT NULL, created_at INTEGER NOT NULL
);
INSERT INTO approval_rules_0005(id,operation,prefix,secret_id,version,created_at)
 SELECT id,operation,prefix,secret_id,version,created_at FROM approval_rules;
DROP TABLE approval_rules;
ALTER TABLE approval_rules_0005 RENAME TO approval_rules;
-- An existing locker keeps today's behavior: ask before every agent delete and overwrite.
-- A fresh database has no settings row yet, so new lockers start with none.
INSERT INTO approval_rules(id,operation,prefix,secret_id,version,created_at)
 SELECT lower(hex(randomblob(16))),o.op,'/',NULL,s.config_version,CAST(unixepoch('subsec')*1000 AS INTEGER)
 FROM settings s, (SELECT 'file.delete' AS op UNION ALL SELECT 'file.replace') o
 WHERE s.id=1 AND s.setup_complete=1;

-- Keys (secrets proxy) are off unless this locker already stores a key.
ALTER TABLE settings ADD COLUMN keys_enabled INTEGER NOT NULL DEFAULT 0 CHECK(keys_enabled IN(0,1));
UPDATE settings SET keys_enabled=1 WHERE id=1 AND EXISTS(SELECT 1 FROM secrets);

UPDATE schema_version SET version=5;
