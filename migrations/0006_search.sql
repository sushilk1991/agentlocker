-- Stable row IDs survive VACUUM. Slot 0 is path-only, slots 1..1023 are text
-- passages. A read-review rule can therefore hide text even for a path hit.
CREATE TABLE search_documents (
 id INTEGER PRIMARY KEY,
 file_id TEXT NOT NULL UNIQUE REFERENCES files(id),
 revision TEXT NOT NULL,
 indexed INTEGER NOT NULL DEFAULT 0 CHECK(indexed IN (0,1))
);
CREATE INDEX search_pending ON search_documents(id) WHERE indexed=0;
CREATE VIRTUAL TABLE file_fts USING fts5(path, body, tokenize='unicode61 remove_diacritics 2');

-- Existing R2 bytes are unavailable to SQL. Queue only published live files.
INSERT INTO search_documents(file_id,revision)
 SELECT f.id,r.id FROM files f JOIN file_revisions r ON r.id=f.current_revision_id
 WHERE f.deleted_at IS NULL AND r.uploaded=1 AND r.published_at IS NOT NULL;
INSERT INTO file_fts(rowid,path,body)
 SELECT d.id*1024,f.path,'' FROM search_documents d JOIN files f ON f.id=d.file_id;

CREATE INDEX files_recent ON files(modified_at DESC,path) WHERE deleted_at IS NULL;
CREATE INDEX actions_agent_writes ON actions(agent_id,target,target_revision)
 WHERE operation='file.write' AND status='succeeded';
CREATE INDEX actions_path_writes ON actions(target,updated_at)
 WHERE operation='file.write' AND status='succeeded';
UPDATE schema_version SET version=6;
