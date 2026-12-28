import type { Database, Query } from "./connection.ts";
import { database } from "./connection.ts";
import type { MemberVote, PartyVote, RollCall } from "./house.ts";
import { encodeCursor } from "./pagination.ts";
import type { Cursor, Sort } from "./pagination.ts";
import { CLOSENESS } from "./schema.ts";
import { parseSummary } from "./summary-text.ts";
import type { ParsedSummary } from "./summary-text.ts";

export type SummaryStatus = "ready" | "provisional" | "pending" | "queued" | "none";

export type SummaryState = {
  status: SummaryStatus;
  note: string | null;
  key: string | null;
  sourceUrl: string | null;
  versionLabel: string | null;
};

export type StoredSummary = ParsedSummary & { generatedBy: string };

export type StoredRollCall = Omit<RollCall, "members"> & SummaryState & { summary: StoredSummary | null };

export type ListedRollCall = Omit<StoredRollCall, "description">;

/** What one entry in the front page list shows. */
export type RollCallCard = Pick<
  StoredRollCall,
  | "id"
  | "roll"
  | "votedAt"
  | "legisNum"
  | "title"
  | "question"
  | "voteType"
  | "result"
  | "isAmendment"
  | "yes"
  | "no"
  | "status"
  | "note"
  | "sourceUrl"
  | "versionLabel"
  | "parties"
> & { summary: { short: string; generatedBy: string } | null };

export type Page = { items: RollCallCard[]; nextCursor: string | null };

const query: Query = async (sql, params) => (await database()).query(sql, params);
const transaction: Database["transaction"] = async (work) => (await database()).transaction(work);

async function insertRows(run: Query, table: string, rows: unknown[][]): Promise<void> {
  if (!rows.length) return;
  const row = `(${rows[0].map(() => "?")})`;
  await run(`INSERT INTO ${table} VALUES ${rows.map(() => row)}`, rows.flat());
}

/** `status` applies only when the roll call is new; saving it again keeps what it had. */
export async function saveRollCall(rollCall: RollCall, status?: SummaryStatus): Promise<void> {
  const columns = {
    id: rollCall.id,
    chamber: "house",
    year: rollCall.year,
    congress: rollCall.congress,
    roll: rollCall.roll,
    voted_at: rollCall.votedAt,
    legis_num: rollCall.legisNum,
    title: rollCall.title,
    description: rollCall.description,
    question: rollCall.question,
    vote_type: rollCall.voteType,
    result: rollCall.result,
    is_amendment: Number(rollCall.isAmendment),
    yes_count: rollCall.yes,
    no_count: rollCall.no,
    present_count: rollCall.present,
    not_voting_count: rollCall.notVoting,
  };
  const names = Object.keys(columns);
  const updates = names.filter((name) => name !== "id").map((name) => `${name} = excluded.${name}`);
  const inserted = status ? { ...columns, status } : columns;
  await transaction(async (run) => {
    await run(
      `INSERT INTO roll_calls (${Object.keys(inserted)}) VALUES (${Object.keys(inserted).map(() => "?")})
       ON CONFLICT (id) DO UPDATE SET ${updates}`,
      Object.values(inserted),
    );
    await run("DELETE FROM party_votes WHERE roll_call_id = ?", [rollCall.id]);
    await insertRows(
      run,
      "party_votes",
      rollCall.parties.map((p) => [rollCall.id, p.party, p.yes, p.no, p.present, p.notVoting]),
    );
    await run("DELETE FROM member_votes WHERE roll_call_id = ?", [rollCall.id]);
    await insertRows(
      run,
      "member_votes",
      rollCall.members.map((m) => [rollCall.id, m.id, m.name, m.party, m.state, m.choice]),
    );
  });
}

export async function setSummaryState(rollCallId: string, state: SummaryState): Promise<void> {
  await query(
    "UPDATE roll_calls SET status = ?, note = ?, summary_key = ?, source_url = ?, version_label = ? WHERE id = ?",
    [state.status, state.note, state.key, state.sourceUrl, state.versionLabel, rollCallId],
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

function toListedRollCall({ content, generatedBy, isAmendment, ...row }: any, parties: PartyVote[]): ListedRollCall {
  return {
    ...row,
    isAmendment: Boolean(isAmendment),
    parties,
    summary: content ? { ...parseSummary(content), generatedBy } : null,
  };
}

function partiesByRollCall(rows: any[]): Map<string, PartyVote[]> {
  const grouped = new Map<string, PartyVote[]>();
  for (const { roll_call_id, ...party } of rows) {
    grouped.set(roll_call_id, [...(grouped.get(roll_call_id) ?? []), party as PartyVote]);
  }
  return grouped;
}

const CARD_COLUMNS = `
  v.id, v.roll, v.voted_at AS "votedAt", v.legis_num AS "legisNum", v.title, v.question,
  v.vote_type AS "voteType", v.result, v.is_amendment AS "isAmendment", v.yes_count AS "yes", v.no_count AS "no",
  v.status, v.note, v.source_url AS "sourceUrl", v.version_label AS "versionLabel",
  s.content, s.generated_by AS "generatedBy"`;

/** One page of the list, newest, most contested or least contested first, starting after the cursor. */
export async function listPage(sort: Sort, limit: number, after?: Cursor): Promise<Page> {
  const params: unknown[] = [];
  let where = "";
  if (after) {
    const older = "(v.voted_at, v.roll) < (?, ?)";
    const position = [after.votedAt, Number(after.id.split("-").pop())];
    if (sort === "recent") {
      where = `WHERE ${older}`;
      params.push(...position);
    } else {
      const beyond = sort === "contested" ? ">" : "<";
      where = `WHERE ${CLOSENESS} ${beyond} ? OR (${CLOSENESS} = ? AND ${older})`;
      params.push(after.closeness, after.closeness, ...position);
    }
  }
  const newest = "v.voted_at DESC, v.roll DESC";
  const byCloseness = sort === "contested" ? CLOSENESS : `${CLOSENESS} DESC`;
  const order = sort === "recent" ? newest : `${byCloseness}, ${newest}`;
  // One extra row shows whether another page follows.
  const rows = await query(
    `SELECT ${CARD_COLUMNS}, ${CLOSENESS} AS "closeness" ${FROM} ${where} ORDER BY ${order} LIMIT ?`,
    [...params, limit + 1],
  );
  const shown = rows.slice(0, limit);
  if (!shown.length) return { items: [], nextCursor: null };

  const ids = shown.map((row) => row.id);
  const parties = partiesByRollCall(
    await query(`${PARTIES} WHERE roll_call_id IN (${ids.map(() => "?")}) ${PARTY_ORDER}`, ids),
  );
  const last = shown[shown.length - 1];
  return {
    items: shown.map(({ content, generatedBy, isAmendment, closeness, ...row }) => ({
      ...(row as Omit<RollCallCard, "isAmendment" | "parties" | "summary">),
      isAmendment: Boolean(isAmendment),
      parties: parties.get(row.id) ?? [],
      summary: content ? { short: parseSummary(content).short, generatedBy } : null,
    })),
    nextCursor:
      rows.length > limit
        ? encodeCursor(sort, { votedAt: last.votedAt, id: last.id, closeness: Number(last.closeness) })
        : null,
  };
}

export async function getRollCall(id: string): Promise<{ rollCall: StoredRollCall; members: MemberVote[] } | null> {
  const [row] = await query(`SELECT ${COLUMNS}, v.description ${FROM} WHERE v.id = ?`, [id]);
  if (!row) return null;
  const parties = partiesByRollCall(await query(`${PARTIES} WHERE roll_call_id = ? ${PARTY_ORDER}`, [id]));
  const members: MemberVote[] = await query(
    `SELECT member_id AS id, name, party, state, choice FROM member_votes
     WHERE roll_call_id = ? ORDER BY name, state`,
    [id],
  );
  return { rollCall: toListedRollCall(row, parties.get(id) ?? []) as StoredRollCall, members };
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

/** Roll calls a backfill saved and has not summarized yet. */
export async function queuedIds(congress: number): Promise<string[]> {
  const rows = await query(
    "SELECT id FROM roll_calls WHERE status = 'queued' AND congress = ? ORDER BY year DESC, roll DESC",
    [congress],
  );
  return rows.map((row) => row.id);
}

/** Adds to a stored number in one step, so that two writers can't lose each other's amounts. */
export async function addToMeta(key: string, amount: number): Promise<number> {
  const [row] = await query(
    `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE
     SET value = CAST(CAST(meta.value AS DECIMAL(12, 6)) + CAST(excluded.value AS DECIMAL(12, 6)) AS TEXT)
     RETURNING value`,
    [key, amount.toFixed(6)],
  );
  return Number(row.value);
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
