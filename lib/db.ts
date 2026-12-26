import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Member, PartyTotal, Vote } from "./house.ts";
import { migrate } from "./schema.ts";
import { parseSummary } from "./summary-text.ts";
import type { ParsedSummary } from "./summary-text.ts";

export type SummaryStatus = "ready" | "provisional" | "pending" | "none";

export type SummaryState = {
  status: SummaryStatus;
  note: string | null;
  key: string | null;
  sourceUrl: string | null;
  versionLabel: string | null;
};

export type StoredSummary = ParsedSummary & { generatedBy: string };

export type StoredVote = Omit<Vote, "members"> & SummaryState & { summary: StoredSummary | null };

/** What the front page gets: everything except the description, which only a vote's own page reads. */
export type ListedVote = Omit<StoredVote, "description">;

let database: DatabaseSync | undefined;

export function db(): DatabaseSync {
  if (database) return database;
  const file = process.env.GOVVIEW_DB ?? path.join(process.cwd(), "data", "govview.db");
  mkdirSync(path.dirname(file), { recursive: true });
  const opened = new DatabaseSync(file);
  opened.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  migrate(opened);
  return (database = opened);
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

export function getSummary(key: string): { content: string; generatedBy: string } | null {
  const row = db().prepare("SELECT content, generated_by AS generatedBy FROM summaries WHERE key = ?").get(key);
  return (row as { content: string; generatedBy: string } | undefined) ?? null;
}

export function saveSummary(
  key: string,
  summary: { content: string; sourceUrl: string; generatedBy: string },
): void {
  db()
    .prepare(
      `INSERT OR REPLACE INTO summaries (key, content, source_url, generated_at, generated_by)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(key, summary.content, summary.sourceUrl, new Date().toISOString(), summary.generatedBy);
}

const COLUMNS = `v.data, v.status, v.note, v.summary_key, v.source_url, v.version_label, s.content, s.generated_by`;
const FROM = `FROM roll_calls v LEFT JOIN summaries s ON s.key = v.summary_key`;

function toListedVote(row: any): ListedVote {
  return {
    ...(JSON.parse(row.data) as Omit<Vote, "members" | "description"> & { parties: PartyTotal[] }),
    status: row.status,
    note: row.note,
    key: row.summary_key,
    sourceUrl: row.source_url,
    versionLabel: row.version_label,
    summary: row.content ? { ...parseSummary(row.content), generatedBy: row.generated_by } : null,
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
