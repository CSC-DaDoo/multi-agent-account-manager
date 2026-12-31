-- A row with known = 0 is an unclaimed legacy file, never a deletion candidate.
-- Filenames are compared as Windows cache names, independently of casing.
CREATE TABLE IF NOT EXISTS media_files (
  name TEXT PRIMARY KEY COLLATE NOCASE,
  known INTEGER NOT NULL DEFAULT 0 CHECK(known IN (0,1))
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS media_refs (
  owner TEXT NOT NULL,
  message_id TEXT NOT NULL,
  slot INTEGER NOT NULL,
  account TEXT,
  name TEXT NOT NULL COLLATE NOCASE,
  kind TEXT NOT NULL,
  PRIMARY KEY(owner, message_id, slot),
  FOREIGN KEY(owner,message_id) REFERENCES messages(owner,id) ON DELETE CASCADE
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS media_ref_name ON media_refs(name);
CREATE INDEX IF NOT EXISTS media_ref_account ON media_refs(account);
-- Direct thread IDs are direct:<provider>:<UUID>:<topic>. A group attachment
-- belongs to the conversation even if the sender later leaves the group.
CREATE VIEW IF NOT EXISTS message_media AS
  SELECT m.owner AS owner, m.id AS message_id, item.key AS slot,
    CASE WHEN m.owner LIKE 'direct:%' THEN
        substr(m.owner,8,instr(substr(m.owner,8),':')+
          instr(substr(m.owner,8+instr(substr(m.owner,8),':')),':')-1)
      ELSE json_extract(m.payload,'$.sender.providerId') || ':' ||
           json_extract(m.payload,'$.sender.uuid')
    END AS account,
    trim(json_extract(item.value,'$.localPath')) AS name,
    coalesce(json_extract(item.value,'$.kind'),'file') AS kind
  FROM messages m, json_each(m.payload,'$.media') item
  WHERE item.type='object' AND length(trim(json_extract(item.value,'$.localPath')))>0;

-- Both full saves and streaming single-message writes take these paths.
CREATE TRIGGER IF NOT EXISTS media_ref_claim AFTER INSERT ON media_refs BEGIN
  INSERT INTO media_files(name,known) VALUES(NEW.name,1)
    ON CONFLICT(name) DO UPDATE SET known=1;
END;
CREATE TRIGGER IF NOT EXISTS media_message_insert AFTER INSERT ON messages BEGIN
  INSERT INTO media_refs SELECT * FROM message_media
    WHERE owner=NEW.owner AND message_id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS media_message_update AFTER UPDATE OF payload ON messages
WHEN NEW.payload IS NOT OLD.payload BEGIN
  DELETE FROM media_refs WHERE owner=OLD.owner AND message_id=OLD.id;
  INSERT INTO media_refs SELECT * FROM message_media
    WHERE owner=NEW.owner AND message_id=NEW.id;
END;
