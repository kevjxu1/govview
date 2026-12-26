import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Member, PartyTotal, Vote } from "./house.ts";
import type { Summary } from "./summarize.ts";

export type SummaryStatus = "ready" | "provisional" | "pending" | "none";

export type SummaryState = {
  status: SummaryStatus;
  note: string | null;
  key: string | null;
  sourceUrl: string | null;
  versionLabel: string | null;
};

export type StoredVote = Omit<Vote, "members"> & SummaryState & { summary: Summary | null; partial: boolean };

/** What the front page gets: everything except the description, which only a vote's own page reads. */
export type ListedVote = Omit<StoredVote, "description">;

let database: DatabaseSync | undefined;

export function db(): DatabaseSync {
  if (database) return database;
  const file = process.env.GOVVIEW_DB ?? path.join(process.cwd(), "data", "govview.db");
  mkdirSync(path.dirname(file), { recursive: true });
  database = new DatabaseSync(file);
  database.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
  // Databases made before the table was renamed keep their rows and summaries.
  const has = (sql: string) => Boolean(database!.prepare(sql).get());
  if (has("SELECT 1 FROM sqlite_master WHERE name = 'votes'")) database.exec("ALTER TABLE votes RENAME TO roll_calls");
  if (has("SELECT 1 FROM sqlite_master WHERE name = 'choices'")) database.exec("ALTER TABLE choices RENAME TO member_votes");
  database.exec(`
    CREATE TABLE IF NOT EXISTS roll_calls (
      id TEXT PRIMARY KEY, chamber TEXT NOT NULL, voted_at TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT,
      description TEXT
    );
    CREATE TABLE IF NOT EXISTS member_votes (
      vote_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
      state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (vote_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS summaries (key TEXT PRIMARY KEY, content TEXT NOT NULL, partial INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  if (!has("SELECT 1 FROM pragma_table_info('roll_calls') WHERE name = 'description'")) {
    database.exec("ALTER TABLE roll_calls ADD COLUMN description TEXT");
  }
  return database;
}

export function saveVote(vote: Vote): void {
  const { members, description, ...data } = vote;
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection
      .prepare(
        `INSERT INTO roll_calls (id, chamber, voted_at, data, description) VALUES (?, 'house', ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           voted_at = excluded.voted_at, data = excluded.data, description = excluded.description`,
      )
      .run(vote.id, vote.votedAt, JSON.stringify(data), description);
    connection.prepare("DELETE FROM member_votes WHERE vote_id = ?").run(vote.id);
    const insert = connection.prepare("INSERT INTO member_votes VALUES (?, ?, ?, ?, ?, ?)");
    for (const m of members) insert.run(vote.id, m.id, m.name, m.party, m.state, m.choice);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function setSummaryState(voteId: string, state: SummaryState): void {
  db()
    .prepare("UPDATE roll_calls SET status = ?, note = ?, summary_key = ?, source_url = ?, version_label = ? WHERE id = ?")
    .run(state.status, state.note, state.key, state.sourceUrl, state.versionLabel, voteId);
}

export function getSummary(key: string): Summary | null {
  const row = db().prepare("SELECT content FROM summaries WHERE key = ?").get(key) as { content: string } | undefined;
  return row ? JSON.parse(row.content) : null;
}

export function saveSummary(key: string, summary: Summary, partial: boolean): void {
  db().prepare("INSERT OR REPLACE INTO summaries VALUES (?, ?, ?)").run(key, JSON.stringify(summary), Number(partial));
}

const COLUMNS = `v.data, v.status, v.note, v.summary_key, v.source_url, v.version_label, s.content, s.partial`;
const FROM = `FROM roll_calls v LEFT JOIN summaries s ON s.key = v.summary_key`;

function toListedVote(row: any): ListedVote {
  return {
    ...(JSON.parse(row.data) as Omit<Vote, "members" | "description"> & { parties: PartyTotal[] }),
    status: row.status,
    note: row.note,
    key: row.summary_key,
    sourceUrl: row.source_url,
    versionLabel: row.version_label,
    summary: row.content ? JSON.parse(row.content) : null,
    partial: Boolean(row.partial),
  };
}

export function listVotes(sort: "recent" | "contested" = "recent"): ListedVote[] {
  const votes = db()
    .prepare(`SELECT ${COLUMNS} ${FROM} ORDER BY v.voted_at DESC`)
    .all()
    .map(toListedVote);
  // Stable sort: votes with equal margins stay newest first.
  return sort === "contested" ? votes.sort((a, b) => margin(a) - margin(b)) : votes;
}

/** Gap between yes and no as a share of votes cast. Smaller means more contested. */
export const margin = (vote: { yes: number; no: number }) => Math.abs(vote.yes - vote.no) / (vote.yes + vote.no);

export function getVote(id: string): { vote: StoredVote; members: Member[] } | null {
  const row = db().prepare(`SELECT ${COLUMNS}, v.description ${FROM} WHERE v.id = ?`).get(id);
  if (!row) return null;
  const members = db()
    .prepare("SELECT member_id AS id, name, party, state, choice FROM member_votes WHERE vote_id = ? ORDER BY name, state")
    .all(id) as unknown as Member[];
  return { vote: { ...toListedVote(row), description: row.description as string | null }, members };
}

export function getMeta(key: string): string | null {
  const row = db().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db().prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
}
