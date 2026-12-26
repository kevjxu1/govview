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
  const opened = new DatabaseSync(file, { enableForeignKeyConstraints: true });
  opened.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
  migrate(opened);
  return (database = opened);
}

export function saveVote(vote: Vote): void {
  const columns = {
    id: vote.id,
    chamber: "house",
    year: vote.year,
    congress: vote.congress,
    roll: vote.roll,
    voted_at: vote.votedAt,
    legis_num: vote.legisNum,
    title: vote.title,
    description: vote.description,
    question: vote.question,
    vote_type: vote.voteType,
    result: vote.result,
    is_amendment: Number(vote.isAmendment),
    yes_count: vote.yes,
    no_count: vote.no,
    present_count: vote.present,
    not_voting_count: vote.notVoting,
  };
  const names = Object.keys(columns);
  const updates = names.filter((name) => name !== "id").map((name) => `${name} = excluded.${name}`);
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection
      .prepare(
        `INSERT INTO roll_calls (${names}) VALUES (${names.map(() => "?")}) ON CONFLICT (id) DO UPDATE SET ${updates}`,
      )
      .run(...Object.values(columns));

    connection.prepare("DELETE FROM party_votes WHERE roll_call_id = ?").run(vote.id);
    const addParty = connection.prepare("INSERT INTO party_votes VALUES (?, ?, ?, ?, ?, ?)");
    for (const p of vote.parties) addParty.run(vote.id, p.party, p.yes, p.no, p.present, p.notVoting);

    connection.prepare("DELETE FROM member_votes WHERE roll_call_id = ?").run(vote.id);
    const addMember = connection.prepare("INSERT INTO member_votes VALUES (?, ?, ?, ?, ?, ?)");
    for (const m of vote.members) addMember.run(vote.id, m.id, m.name, m.party, m.state, m.choice);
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
  summary: { content: string; sourceUrl: string | null; generatedBy: string },
): void {
  db()
    .prepare(
      `INSERT OR REPLACE INTO summaries (key, content, source_url, generated_at, generated_by)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(key, summary.content, summary.sourceUrl, new Date().toISOString(), summary.generatedBy);
}

const COLUMNS = `
  v.id, v.year, v.congress, v.roll, v.voted_at AS votedAt, v.legis_num AS legisNum, v.title, v.question,
  v.vote_type AS voteType, v.result, v.is_amendment AS isAmendment, v.yes_count AS yes, v.no_count AS "no",
  v.present_count AS present, v.not_voting_count AS notVoting, v.status, v.note, v.summary_key AS "key",
  v.source_url AS sourceUrl, v.version_label AS versionLabel, s.content, s.generated_by AS generatedBy`;
const FROM = `FROM roll_calls v LEFT JOIN summaries s ON s.key = v.summary_key`;
const PARTIES = `
  SELECT roll_call_id, party, yes_count AS yes, no_count AS "no", present_count AS present,
    not_voting_count AS notVoting
  FROM party_votes`;

function toListedVote({ content, generatedBy, isAmendment, ...row }: any, parties: PartyTotal[]): ListedVote {
  return {
    ...row,
    isAmendment: Boolean(isAmendment),
    parties,
    summary: content ? { ...parseSummary(content), generatedBy } : null,
  };
}

/** Party totals in the order the vote file lists them, grouped by roll call. */
function partiesByRollCall(rows: any[]): Map<string, PartyTotal[]> {
  const grouped = new Map<string, PartyTotal[]>();
  for (const { roll_call_id, ...party } of rows) {
    grouped.set(roll_call_id, [...(grouped.get(roll_call_id) ?? []), party as PartyTotal]);
  }
  return grouped;
}

export function listVotes(sort: "recent" | "contested" = "recent"): ListedVote[] {
  const parties = partiesByRollCall(db().prepare(`${PARTIES} ORDER BY rowid`).all());
  const votes = db()
    .prepare(`SELECT ${COLUMNS} ${FROM} ORDER BY v.voted_at DESC`)
    .all()
    .map((row) => toListedVote(row, parties.get(row.id as string) ?? []));
  // Stable sort: votes with equal margins stay newest first.
  return sort === "contested" ? votes.sort((a, b) => margin(a) - margin(b)) : votes;
}

/** Gap between yes and no as a share of votes cast. Smaller means more contested. */
export const margin = (vote: { yes: number; no: number }) => Math.abs(vote.yes - vote.no) / (vote.yes + vote.no);

export function getVote(id: string): { vote: StoredVote; members: Member[] } | null {
  const row = db().prepare(`SELECT ${COLUMNS}, v.description ${FROM} WHERE v.id = ?`).get(id);
  if (!row) return null;
  const parties = partiesByRollCall(db().prepare(`${PARTIES} WHERE roll_call_id = ? ORDER BY rowid`).all(id));
  const members = db()
    .prepare(
      `SELECT member_id AS id, name, party, state, choice FROM member_votes
       WHERE roll_call_id = ? ORDER BY name, state`,
    )
    .all(id) as unknown as Member[];
  return { vote: toListedVote(row, parties.get(id) ?? []) as StoredVote, members };
}

export type Position = { year: number; roll: number };

/** The last House roll call up to which everything has been fetched. */
export function getFetchState(): Position | null {
  const row = db().prepare("SELECT year, roll FROM fetch_state WHERE chamber = 'house'").get();
  return row ? { ...(row as Position) } : null;
}

/** Never moves backward, so overlapping refreshes can't undo each other. */
export function advanceFetchState({ year, roll }: Position): void {
  db()
    .prepare(
      `INSERT INTO fetch_state (chamber, year, roll, updated_at) VALUES ('house', ?, ?, ?)
       ON CONFLICT (chamber) DO UPDATE SET year = excluded.year, roll = excluded.roll, updated_at = excluded.updated_at
       WHERE (excluded.year, excluded.roll) > (fetch_state.year, fetch_state.roll)`,
    )
    .run(year, roll, new Date().toISOString());
}

export function hasRollCall({ year, roll }: Position): boolean {
  return Boolean(db().prepare("SELECT 1 FROM roll_calls WHERE id = ?").get(`${year}-house-${roll}`));
}

export function latestSaved(count: number): Position[] {
  const rows = db().prepare("SELECT year, roll FROM roll_calls ORDER BY year DESC, roll DESC LIMIT ?").all(count);
  return rows.map((row) => ({ ...(row as Position) }));
}

export function pendingIds(): string[] {
  return db()
    .prepare("SELECT id FROM roll_calls WHERE status = 'pending' ORDER BY year DESC, roll DESC")
    .all()
    .map((row) => row.id as string);
}

export function getMeta(key: string): string | null {
  const row = db().prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value ?? null;
}

export function setMeta(key: string, value: string): void {
  db().prepare("INSERT OR REPLACE INTO meta VALUES (?, ?)").run(key, value);
}
