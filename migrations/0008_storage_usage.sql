-- Every upload and every overview poll summed all revisions. Keep the totals in
-- one row instead. Triggers change it inside the statement that changes a revision.
CREATE TABLE storage_usage (
 id INTEGER PRIMARY KEY CHECK(id=1), bytes INTEGER NOT NULL, staged_bytes INTEGER NOT NULL
);
INSERT INTO storage_usage SELECT 1,COALESCE(SUM(length),0),COALESCE(SUM(CASE WHEN published_at IS NULL THEN length END),0) FROM file_revisions;
DROP TRIGGER quota_reserve;
CREATE TRIGGER quota_reserve BEFORE INSERT ON file_revisions
 WHEN (SELECT bytes FROM storage_usage WHERE id=1)+NEW.length>(SELECT quota_bytes FROM settings WHERE id=1)
 BEGIN SELECT RAISE(ABORT,'quota_exceeded'); END;
-- Wrangler splits a trigger at CASE ... END, so these multiply by a condition.
CREATE TRIGGER storage_added AFTER INSERT ON file_revisions BEGIN
 UPDATE storage_usage SET bytes=bytes+NEW.length,staged_bytes=staged_bytes+NEW.length*(NEW.published_at IS NULL) WHERE id=1;
END;
CREATE TRIGGER storage_removed AFTER DELETE ON file_revisions BEGIN
 UPDATE storage_usage SET bytes=bytes-OLD.length,staged_bytes=staged_bytes-OLD.length*(OLD.published_at IS NULL) WHERE id=1;
END;
CREATE TRIGGER storage_published AFTER UPDATE OF published_at ON file_revisions BEGIN
 UPDATE storage_usage SET staged_bytes=staged_bytes+NEW.length*((NEW.published_at IS NULL)-(OLD.published_at IS NULL)) WHERE id=1;
END;
-- files.path is UNIQUE, which already indexes it.
DROP INDEX files_path;
UPDATE schema_version SET version=8;
