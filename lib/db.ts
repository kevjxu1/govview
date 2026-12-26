import type { Database, Query } from "./connection.ts";
import { database } from "./connection.ts";
import type { Member, PartyTotal, Vote } from "./house.ts";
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

const query: Query = async (sql, params) => (await database()).query(sql, params);
const transaction: Database["transaction"] = async (work) => (await database()).transaction(work);

async function insertRows(run: Query, table: string, rows: unknown[][]): Promise<void> {
  if (!rows.length) return;
  const row = `(${rows[0].map(() => "?")})`;
  await run(`INSERT INTO ${table} VALUES ${rows.map(() => row)}`, rows.flat());
}

export async function saveVote(vote: Vote): Promise<void> {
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
  await transaction(async (run) => {
    await run(
      `INSERT INTO roll_calls (${names}) VALUES (${names.map(() => "?")}) ON CONFLICT (id) DO UPDATE SET ${updates}`,
      Object.values(columns),
    );
    await run("DELETE FROM party_votes WHERE roll_call_id = ?", [vote.id]);
    await insertRows(
      run,
      "party_votes",
      vote.parties.map((p) => [vote.id, p.party, p.yes, p.no, p.present, p.notVoting]),
    );
    await run("DELETE FROM member_votes WHERE roll_call_id = ?", [vote.id]);
    await insertRows(
      run,
      "member_votes",
      vote.members.map((m) => [vote.id, m.id, m.name, m.party, m.state, m.choice]),
    );
  });
}

export async function setSummaryState(voteId: string, state: SummaryState): Promise<void> {
  await query(
    "UPDATE roll_calls SET status = ?, note = ?, summary_key = ?, source_url = ?, version_label = ? WHERE id = ?",
    [state.status, state.note, state.key, state.sourceUrl, state.versionLabel, voteId],
  );
}

export async function getSummary(key: string): Promise<{ content: string; generatedBy: string } | null> {
  const [row] = await query(`SELECT content, generated_by AS "generatedBy" FROM summaries WHERE key = ?`, [key]);
  return row ?? null;
}

export async function saveSummary(
  key: string,
  summary: { content: string; sourceUrl: string | null; generatedBy: string },
): Promise<void> {
  await query(
    `INSERT INTO summaries (key, content, source_url, generated_at, generated_by) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (key) DO UPDATE SET content = excluded.content, source_url = excluded.source_url,
       generated_at = excluded.generated_at, generated_by = excluded.generated_by`,
    [key, summary.content, summary.sourceUrl, new Date().toISOString(), summary.generatedBy],
  );
}

// Aliases are quoted because PostgreSQL would otherwise turn them into lower case.
const COLUMNS = `
  v.id, v.year, v.congress, v.roll, v.voted_at AS "votedAt", v.legis_num AS "legisNum", v.title, v.question,
  v.vote_type AS "voteType", v.result, v.is_amendment AS "isAmendment", v.yes_count AS "yes", v.no_count AS "no",
  v.present_count AS "present", v.not_voting_count AS "notVoting", v.status, v.note, v.summary_key AS "key",
  v.source_url AS "sourceUrl", v.version_label AS "versionLabel", s.content, s.generated_by AS "generatedBy"`;
const FROM = `FROM roll_calls v LEFT JOIN summaries s ON s.key = v.summary_key`;
const PARTIES = `
  SELECT roll_call_id, party, yes_count AS "yes", no_count AS "no", present_count AS "present",
    not_voting_count AS "notVoting"
  FROM party_votes`;
// The order the Clerk's vote files use.
const PARTY_ORDER = `ORDER BY CASE party WHEN 'Republican' THEN 0 WHEN 'Democratic' THEN 1 ELSE 2 END, party`;

function toListedVote({ content, generatedBy, isAmendment, ...row }: any, parties: PartyTotal[]): ListedVote {
  return {
    ...row,
    isAmendment: Boolean(isAmendment),
    parties,
    summary: content ? { ...parseSummary(content), generatedBy } : null,
  };
}

function partiesByRollCall(rows: any[]): Map<string, PartyTotal[]> {
  const grouped = new Map<string, PartyTotal[]>();
  for (const { roll_call_id, ...party } of rows) {
    grouped.set(roll_call_id, [...(grouped.get(roll_call_id) ?? []), party as PartyTotal]);
  }
  return grouped;
}

export async function listVotes(sort: "recent" | "contested" = "recent"): Promise<ListedVote[]> {
  const parties = partiesByRollCall(await query(`${PARTIES} ${PARTY_ORDER}`));
  const rows = await query(`SELECT ${COLUMNS} ${FROM} ORDER BY v.voted_at DESC, v.roll DESC`);
  const votes = rows.map((row) => toListedVote(row, parties.get(row.id) ?? []));
  // Stable sort: votes with equal margins stay newest first.
  return sort === "contested" ? votes.sort((a, b) => margin(a) - margin(b)) : votes;
}

/** Gap between yes and no as a share of votes cast. Smaller means more contested. */
export const margin = (vote: { yes: number; no: number }) => Math.abs(vote.yes - vote.no) / (vote.yes + vote.no);

export async function getVote(id: string): Promise<{ vote: StoredVote; members: Member[] } | null> {
  const [row] = await query(`SELECT ${COLUMNS}, v.description ${FROM} WHERE v.id = ?`, [id]);
  if (!row) return null;
  const parties = partiesByRollCall(await query(`${PARTIES} WHERE roll_call_id = ? ${PARTY_ORDER}`, [id]));
  const members: Member[] = await query(
    `SELECT member_id AS id, name, party, state, choice FROM member_votes
     WHERE roll_call_id = ? ORDER BY name, state`,
    [id],
  );
  return { vote: toListedVote(row, parties.get(id) ?? []) as StoredVote, members };
}

export type Position = { year: number; roll: number };

/** The last House roll call up to which everything has been fetched. */
export async function getFetchState(): Promise<Position | null> {
  const [row] = await query("SELECT year, roll FROM fetch_state WHERE chamber = 'house'");
  return row ?? null;
}

/** Never moves backward, so overlapping refreshes can't undo each other. */
export async function advanceFetchState({ year, roll }: Position): Promise<void> {
  await query(
    `INSERT INTO fetch_state (chamber, year, roll, updated_at) VALUES ('house', ?, ?, ?)
     ON CONFLICT (chamber) DO UPDATE SET year = excluded.year, roll = excluded.roll, updated_at = excluded.updated_at
     WHERE (excluded.year, excluded.roll) > (fetch_state.year, fetch_state.roll)`,
    [year, roll, new Date().toISOString()],
  );
}

export async function hasRollCall({ year, roll }: Position): Promise<boolean> {
  const rows = await query("SELECT 1 FROM roll_calls WHERE id = ?", [`${year}-house-${roll}`]);
  return rows.length > 0;
}

export async function latestSaved(count: number): Promise<Position[]> {
  return query("SELECT year, roll FROM roll_calls ORDER BY year DESC, roll DESC LIMIT ?", [count]);
}

export async function pendingIds(): Promise<string[]> {
  const rows = await query("SELECT id FROM roll_calls WHERE status = 'pending' ORDER BY year DESC, roll DESC");
  return rows.map((row) => row.id);
}

export async function getMeta(key: string): Promise<string | null> {
  const [row] = await query("SELECT value FROM meta WHERE key = ?", [key]);
  return row?.value ?? null;
}

export async function setMeta(key: string, value: string): Promise<void> {
  await query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", [
    key,
    value,
  ]);
}
