import type { DatabaseSync } from "node:sqlite";
import { formatSummary, OFFICIAL_SOURCE } from "./summary-text.ts";

export const PARTIAL_NOTE = "This text is very long. The summary covers only the first part.";

/** Gap between yes and no as billionths of the votes cast. Smaller means more contested. */
export const CLOSENESS = "(ABS(yes_count - no_count) * CAST(1000000000 AS BIGINT) / (yes_count + no_count))";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS roll_calls (
    id TEXT PRIMARY KEY, chamber TEXT NOT NULL, year INTEGER NOT NULL, congress INTEGER NOT NULL,
    roll INTEGER NOT NULL, voted_at TEXT NOT NULL, legis_num TEXT NOT NULL, title TEXT NOT NULL, description TEXT,
    question TEXT NOT NULL, vote_type TEXT NOT NULL, result TEXT NOT NULL, is_amendment INTEGER NOT NULL,
    yes_count INTEGER NOT NULL, no_count INTEGER NOT NULL, present_count INTEGER NOT NULL,
    not_voting_count INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT
  );
  CREATE TABLE IF NOT EXISTS party_votes (
    roll_call_id TEXT NOT NULL REFERENCES roll_calls (id), party TEXT NOT NULL,
    yes_count INTEGER NOT NULL, no_count INTEGER NOT NULL, present_count INTEGER NOT NULL,
    not_voting_count INTEGER NOT NULL, PRIMARY KEY (roll_call_id, party)
  );
  CREATE TABLE IF NOT EXISTS member_votes (
    roll_call_id TEXT NOT NULL REFERENCES roll_calls (id), member_id TEXT NOT NULL, name TEXT NOT NULL,
    party TEXT NOT NULL, state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (roll_call_id, member_id)
  );
  CREATE TABLE IF NOT EXISTS member_congresses (
    member_id TEXT NOT NULL, congress INTEGER NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
    state TEXT NOT NULL, last_vote TEXT NOT NULL, PRIMARY KEY (member_id, congress)
  );
  CREATE TABLE IF NOT EXISTS members (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, sort_name TEXT NOT NULL, state_name TEXT, district INTEGER,
    photo_url TEXT, photo_credit TEXT
  );
  CREATE TABLE IF NOT EXISTS summaries (
    key TEXT PRIMARY KEY, content TEXT NOT NULL, source_url TEXT, generated_at DATETIME, generated_by TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS fetch_state (
    chamber TEXT PRIMARY KEY, year INTEGER NOT NULL, roll INTEGER NOT NULL, updated_at DATETIME NOT NULL
  );
  CREATE INDEX IF NOT EXISTS roll_calls_recent ON roll_calls (voted_at DESC, roll DESC);
  CREATE INDEX IF NOT EXISTS roll_calls_contested ON roll_calls (${CLOSENESS}, voted_at DESC, roll DESC);
  CREATE INDEX IF NOT EXISTS roll_calls_least_contested ON roll_calls (${CLOSENESS} DESC, voted_at DESC, roll DESC);
  CREATE INDEX IF NOT EXISTS member_votes_member ON member_votes (member_id, roll_call_id);
`;

// PostgreSQL has no DATETIME type. New databases there need only the current tables, never conversion.
export const POSTGRES_SCHEMA = SCHEMA.replaceAll("DATETIME", "TIMESTAMPTZ");

// The model that wrote every summary saved before `generated_by` existed.
const EARLIER_MODEL = "gpt-4.1-mini";

/** Creates the SQLite tables, converting older databases in place. All or nothing. */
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
    const oldRollCalls = hasColumn("roll_calls", "data");
    if (oldRollCalls) {
      db.exec("ALTER TABLE roll_calls RENAME TO roll_calls_old");
      if (hasTable("member_votes")) db.exec("ALTER TABLE member_votes RENAME TO member_votes_old");
    }
    const oldSummaries = hasColumn("summaries", "partial");
    if (oldSummaries) db.exec("ALTER TABLE summaries RENAME TO summaries_old");
    db.exec(SCHEMA);
    if (oldRollCalls) convertRollCalls(db, hasTable("member_votes_old"));
    if (oldSummaries) convertSummaries(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Moves the fields of the old `data` JSON into columns and `party_votes`. */
function convertRollCalls(db: DatabaseSync, hasMembers: boolean): void {
  const field = (name: string) => `json_extract(data, '$.${name}')`;
  db.exec(`
    INSERT INTO roll_calls
    SELECT id, chamber, ${field("year")}, ${field("congress")}, ${field("roll")}, voted_at, ${field("legisNum")},
      ${field("title")}, description, ${field("question")}, ${field("voteType")}, ${field("result")},
      ${field("isAmendment")}, ${field("yes")}, ${field("no")}, ${field("present")}, ${field("notVoting")},
      status, note, summary_key, source_url, version_label
    FROM roll_calls_old;

    INSERT INTO party_votes
    SELECT o.id, json_extract(p.value, '$.party'), json_extract(p.value, '$.yes'), json_extract(p.value, '$.no'),
      json_extract(p.value, '$.present'), json_extract(p.value, '$.notVoting')
    FROM roll_calls_old o, json_each(o.data, '$.parties') p
    ORDER BY o.id, p.key;
  `);
  const count = (sql: string) => db.prepare(sql).get()!.n as number;
  const expected = [
    count("SELECT COUNT(*) AS n FROM roll_calls_old"),
    count("SELECT coalesce(SUM(json_array_length(data, '$.parties')), 0) AS n FROM roll_calls_old"),
  ];
  const actual = [count("SELECT COUNT(*) AS n FROM roll_calls"), count("SELECT COUNT(*) AS n FROM party_votes")];
  if (hasMembers) {
    db.exec(`
      INSERT INTO member_votes SELECT vote_id, member_id, name, party, state, choice FROM member_votes_old
    `);
    expected.push(count("SELECT COUNT(*) AS n FROM member_votes_old"));
    actual.push(count("SELECT COUNT(*) AS n FROM member_votes"));
    db.exec("DROP TABLE member_votes_old");
  }
  if (expected.join() !== actual.join()) {
    const message = `Database conversion lost rows: expected ${expected.join()}, got ${actual.join()}`;
    throw Object.assign(new Error(message), { code: "CONVERSION_LOST_ROWS" });
  }
  db.exec("DROP TABLE roll_calls_old");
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
