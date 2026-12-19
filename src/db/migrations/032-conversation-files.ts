// Images and files in Conversations (#182): each file the Operator attaches
// to a Conversation message, and the copies a Work Item made from it keeps.
// The bytes live on disk under `<workDir>/conversation-files/`; these rows
// name them. A file uploaded from the web but not sent yet has no
// Conversation or message (pending); a sweep removes pending files.
import type { Migration } from "../migrate.ts";

export const conversationFiles: Migration = {
  version: 32,
  name: "conversation-files",
  up(db) {
    db.exec(`
CREATE TABLE conversation_files (
  id INTEGER PRIMARY KEY,
  conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES conversation_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'text')),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('web', 'slack', 'telegram')),
  created_at TEXT NOT NULL
);
CREATE INDEX conversation_files_message ON conversation_files(message_id);
CREATE INDEX conversation_files_conversation ON conversation_files(conversation_id);
CREATE TABLE work_item_files (
  item_id INTEGER NOT NULL REFERENCES work_items(id) ON DELETE CASCADE,
  file_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'text')),
  mime TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  PRIMARY KEY (item_id, file_id)
);`);
  },
  // A rollback forgets the files; their bytes stay on disk, unused.
  down(db) {
    db.exec(`
DROP TABLE work_item_files;
DROP TABLE conversation_files;`);
  },
};
