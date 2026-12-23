-- Webhook URLs, bot tokens and ntfy topics are credentials. Only sealed bytes
-- are stored. value_version is bound into the ciphertext, so turning a channel
-- off never needs the key that sealed it.
CREATE TABLE notification_channels (
 kind TEXT PRIMARY KEY CHECK(kind IN('webhook','telegram','ntfy')),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN(0,1)),
 encrypted_config TEXT NOT NULL, nonce TEXT NOT NULL, key_version TEXT NOT NULL,
 value_version INTEGER NOT NULL DEFAULT 1, version INTEGER NOT NULL DEFAULT 1,
 created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 last_attempt_at INTEGER, last_result TEXT
);
-- One row per delivered link. The nonce itself exists only inside the link.
CREATE TABLE approval_links (
 nonce_hash TEXT PRIMARY KEY CHECK(length(nonce_hash)=64),
 approval_id TEXT NOT NULL REFERENCES approvals(id),
 channel TEXT NOT NULL CHECK(channel IN('webhook','telegram','ntfy')),
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
 used_at INTEGER, used_action TEXT CHECK(used_action IN('approve','deny')), revoked_at INTEGER,
 CHECK((used_at IS NULL)=(used_action IS NULL))
);
CREATE INDEX approval_links_live ON approval_links(channel) WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX approval_links_expiry ON approval_links(expires_at);
CREATE TRIGGER approval_link_immutable BEFORE UPDATE OF nonce_hash,approval_id,channel,created_at,expires_at ON approval_links
 BEGIN SELECT RAISE(ABORT,'immutable_link'); END;
-- A used or revoked link can never return to service.
CREATE TRIGGER approval_link_final BEFORE UPDATE ON approval_links WHEN OLD.used_at IS NOT NULL OR OLD.revoked_at IS NOT NULL
 BEGIN SELECT RAISE(ABORT,'link_closed'); END;
UPDATE schema_version SET version=7;
