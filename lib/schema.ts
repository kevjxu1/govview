import type { DatabaseSync } from "node:sqlite";
import { formatSummary, OFFICIAL_SOURCE } from "./summary-text.ts";

export const PARTIAL_NOTE = "This text is very long. The summary covers only the first part.";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS roll_calls (
    id TEXT PRIMARY KEY, chamber TEXT NOT NULL, voted_at TEXT NOT NULL, data TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT,
    description TEXT
  );
  CREATE TABLE IF NOT EXISTS member_votes (
    vote_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
    state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (vote_id, member_id)
  );
  CREATE TABLE IF NOT EXISTS summaries (
    key TEXT PRIMARY KEY, content TEXT NOT NULL, source_url TEXT, generated_at DATETIME, generated_by TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

// The model that wrote every summary saved before `generated_by` existed.
const EARLIER_MODEL = "gpt-4.1-mini";

/** Creates the tables, converting older databases in place. All or nothing. */
export function migrate(db: DatabaseSync): void {
  const has = (sql: string) => Boolean(db.prepare(sql).get());
  const hasTable = (name: string) => has(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '${name}'`);
  const hasColumn = (table: string, column: string) =>
    has(`SELECT 1 FROM pragma_table_info('${table}') WHERE name = '${column}'`);

  db.exec("BEGIN IMMEDIATE");
  try {
    if (hasTable("votes")) db.exec("ALTER TABLE votes RENAME TO roll_calls");
    if (hasTable("choices")) db.exec("ALTER TABLE choices RENAME TO member_votes");
    if (hasTable("roll_calls") && !hasColumn("roll_calls", "description")) {
      db.exec("ALTER TABLE roll_calls ADD COLUMN description TEXT");
    }
    const oldSummaries = hasColumn("summaries", "partial");
    if (oldSummaries) db.exec("ALTER TABLE summaries RENAME TO summaries_old");
    db.exec(SCHEMA);
    if (oldSummaries) convertSummaries(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function convertSummaries(db: DatabaseSync): void {
  const insert = db.prepare("INSERT INTO summaries VALUES (?, ?, ?, NULL, ?)");
  const source = db.prepare("SELECT source_url FROM roll_calls WHERE summary_key = ? AND source_url IS NOT NULL LIMIT 1");
  const warn = db.prepare("UPDATE roll_calls SET note = trim(coalesce(note, '') || ' ' || ?) WHERE summary_key = ?");
  for (const row of db.prepare("SELECT key, content, partial FROM summaries_old").all()) {
    const parts = JSON.parse(row.content as string);
    const url = (source.get(row.key)?.source_url ?? null) as string | null;
    insert.run(row.key, formatSummary(parts), url, parts.officialStage ? OFFICIAL_SOURCE : EARLIER_MODEL);
    if (row.partial) warn.run(PARTIAL_NOTE, row.key);
  }
  db.exec("DROP TABLE summaries_old");
}
