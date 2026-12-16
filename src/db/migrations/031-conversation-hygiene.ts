// Feed hygiene (#183): a Conversation remembers where its title came from,
// when it was archived, and how far the Operator has read it. Each column is
// plain and droppable, so a rollback loses only these three facts.
//
// - `title_source`: `message` (the first line of the first message; only
//   these get an auto-title), `given` (Nakara named it: digest, `/report`,
//   a command, Automation), `auto` (the chat model wrote it), `operator` (renamed).
// - `archived_at`: NULL while it is in the feed.
// - `read_message_id`: the newest message the Operator has read. Every
//   existing Conversation starts read, so the upgrade shows nothing unread.
import type { Migration } from "../migrate.ts";

export const conversationHygiene: Migration = {
  version: 31,
  name: "conversation-hygiene",
  up(db) {
    db.exec(`
ALTER TABLE conversations ADD COLUMN title_source TEXT NOT NULL DEFAULT 'message'
  CHECK (title_source IN ('message', 'given', 'auto', 'operator'));
ALTER TABLE conversations ADD COLUMN archived_at TEXT;
ALTER TABLE conversations ADD COLUMN read_message_id INTEGER NOT NULL DEFAULT 0;
UPDATE conversations SET title_source = 'given'
  WHERE (SELECT m.author FROM conversation_messages m
         WHERE m.conversation_id = conversations.id ORDER BY m.id LIMIT 1) = 'nakara'
     OR id IN (
       -- Started in the web composer with \`/report\` or a command (#146,
       -- #181): the Operator's command first, then Nakara's answer, whose
       -- meta names the report or the command, under a title Nakara gave.
       SELECT f.conversation_id FROM conversation_messages f
       JOIN conversation_messages n ON n.id = (
         SELECT MIN(x.id) FROM conversation_messages x
         WHERE x.conversation_id = f.conversation_id AND x.id > f.id)
       WHERE f.id = (SELECT MIN(y.id) FROM conversation_messages y
                     WHERE y.conversation_id = f.conversation_id)
         AND f.author = 'operator' AND f.body LIKE '/%'
         AND n.author = 'nakara' AND json_valid(n.meta)
         AND (json_extract(n.meta, '$.command') IS NOT NULL
              OR json_extract(n.meta, '$.report') IS NOT NULL));
UPDATE conversations SET read_message_id = last_message_id;`);
  },
  // A rollback only loses titles' sources, archive times and read marks.
  down(db) {
    db.exec(`
ALTER TABLE conversations DROP COLUMN read_message_id;
ALTER TABLE conversations DROP COLUMN archived_at;
ALTER TABLE conversations DROP COLUMN title_source;`);
  },
};
