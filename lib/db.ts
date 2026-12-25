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

let database: DatabaseSync | undefined;

export function db(): DatabaseSync {
  if (database) return database;
  const file = process.env.GOVVIEW_DB ?? path.join(process.cwd(), "data", "govview.db");
  mkdirSync(path.dirname(file), { recursive: true });
  database = new DatabaseSync(file);
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS votes (
      id TEXT PRIMARY KEY, chamber TEXT NOT NULL, voted_at TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT
    );
    CREATE TABLE IF NOT EXISTS choices (
      vote_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
      state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (vote_id, member_id)
    );
    CREATE TABLE IF NOT EXISTS summaries (key TEXT PRIMARY KEY, content TEXT NOT NULL, partial INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  return database;
}

export function saveVote(vote: Vote): void {
  const { members, ...data } = vote;
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection
      .prepare(
        `INSERT INTO votes (id, chamber, voted_at, data) VALUES (?, 'house', ?, ?)
         ON CONFLICT (id) DO UPDATE SET voted_at = excluded.voted_at, data = excluded.data`,
      )
      .run(vote.id, vote.votedAt, JSON.stringify(data));
    connection.prepare("DELETE FROM choices WHERE vote_id = ?").run(vote.id);
    const insert = connection.prepare("INSERT INTO choices VALUES (?, ?, ?, ?, ?, ?)");
    for (const m of members) insert.run(vote.id, m.id, m.name, m.party, m.state, m.choice);
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function setSummaryState(voteId: string, state: SummaryState): void {
  db()
    .prepare("UPDATE votes SET status = ?, note = ?, summary_key = ?, source_url = ?, version_label = ? WHERE id = ?")
    .run(state.status, state.note, state.key, state.sourceUrl, state.versionLabel, voteId);
}

export function getSummary(key: string): Summary | null {
  const row = db().prepare("SELECT content FROM summaries WHERE key = ?").get(key) as { content: string } | undefined;
  return row ? JSON.parse(row.content) : null;
}

export function saveSummary(key: string, summary: Summary, partial: boolean): void {
  db().prepare("INSERT OR REPLACE INTO summaries VALUES (?, ?, ?)").run(key, JSON.stringify(summary), Number(partial));
}

const SELECT_VOTES = `SELECT v.*, s.content, s.partial FROM votes v LEFT JOIN summaries s ON s.key = v.summary_key`;

function toStoredVote(row: any): StoredVote {
  return {
    ...(JSON.parse(row.data) as Omit<Vote, "members"> & { parties: PartyTotal[] }),
    status: row.status,
    note: row.note,
    key: row.summary_key,
    sourceUrl: row.source_url,
    versionLabel: row.version_label,
    summary: row.content ? JSON.parse(row.content) : null,
    partial: Boolean(row.partial),
  };
}

export function listVotes(sort: "recent" | "contested" = "recent"): StoredVote[] {
  const votes = db()
    .prepare(`${SELECT_VOTES} ORDER BY v.voted_at DESC`)
    .all()
    .map(toStoredVote);
  // Stable sort: votes with equal margins stay newest first.
  return sort === "contested" ? votes.sort((a, b) => margin(a) - margin(b)) : votes;
}

/** Gap between yes and no as a share of votes cast. Smaller means more contested. */
export const margin = (vote: { yes: number; no: number }) => Math.abs(vote.yes - vote.no) / (vote.yes + vote.no);

export function getVote(id: string): { vote: StoredVote; members: Member[] } | null {
  const row = db().prepare(`${SELECT_VOTES} WHERE v.id = ?`).get(id);
  if (!row) return null;
  const members = db()
    .prepare("SELECT member_id AS id, name, party, state, choice FROM choices WHERE vote_id = ? ORDER BY name, state")
    .all(id) as unknown as Member[];
  return { vote: toStoredVote(row), members };
}

export function getMeta(key: string): string | null {
  const row = db().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db().prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
}
