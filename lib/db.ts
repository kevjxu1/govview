import type { Database, Query } from "./connection.ts";
import { database } from "./connection.ts";
import type { MemberVote, PartyVote, RollCall } from "./house.ts";
import { encodeCursor } from "./pagination.ts";
import type { Cursor, Filter, Sort } from "./pagination.ts";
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

/** What one entry in a list of roll calls shows. */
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
> & {
  summary: { short: string; generatedBy: string } | null;
  /** In a representative's list: how they voted, and their party at the time. */
  member?: { choice: MemberVote["choice"]; party: string };
};

export type Page = { items: RollCallCard[]; nextCursor: string | null };

const query: Query = async (sql, params) => (await database()).query(sql, params);
const transaction: Database["transaction"] = async (work) => (await database()).transaction(work);

async function insertRows(run: Query, table: string, rows: unknown[][], onConflict = ""): Promise<void> {
  if (!rows.length) return;
  const row = `(${rows[0].map(() => "?")})`;
  await run(`INSERT INTO ${table} VALUES ${rows.map(() => row)} ${onConflict}`, rows.flat());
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
    // Party and name as of each member's latest vote in the Congress.
    await insertRows(
      run,
      "member_congresses",
      rollCall.members.map((m) => [m.id, rollCall.congress, m.name, m.party, m.state, rollCall.votedAt]),
      `ON CONFLICT (member_id, congress) DO UPDATE SET name = excluded.name, party = excluded.party,
         state = excluded.state, last_vote = excluded.last_vote
       WHERE excluded.last_vote >= member_congresses.last_vote`,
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

const PARTY_NAME = `CASE mv.party WHEN 'R' THEN 'Republican' WHEN 'D' THEN 'Democratic' END`;
// Voted yea while most of their party voted nay, or the reverse. Ties and independents never match.
const AGAINST_PARTY = `mv.choice IN ('yes', 'no') AND EXISTS (
  SELECT 1 FROM party_votes p WHERE p.roll_call_id = v.id AND p.party = ${PARTY_NAME}
    AND ((mv.choice = 'yes' AND p.no_count > p.yes_count) OR (mv.choice = 'no' AND p.yes_count > p.no_count)))`;

/** Narrows the list to one Congress, to one representative's votes, or both. */
export type Scope = { congress?: number; member?: string; filter?: Filter };

/** One page of the list, newest, most contested or least contested first, starting after the cursor. */
export async function listPage(sort: Sort, limit: number, after?: Cursor, scope: Scope = {}): Promise<Page> {
  const params: unknown[] = [];
  const conditions: string[] = [];
  const { congress, member, filter = "all" } = scope;
  if (congress) {
    conditions.push("v.congress = ?");
    params.push(congress);
  }
  if (member) {
    conditions.push("mv.member_id = ?");
    params.push(member);
    if (filter === "missed") conditions.push("mv.choice = 'not_voting'");
    if (filter === "against") conditions.push(AGAINST_PARTY);
  }
  if (after) {
    const older = "(v.voted_at, v.roll) < (?, ?)";
    const position = [after.votedAt, Number(after.id.split("-").pop())];
    if (sort === "recent") {
      conditions.push(older);
      params.push(...position);
    } else {
      const beyond = sort === "contested" ? ">" : "<";
      conditions.push(`(${CLOSENESS} ${beyond} ? OR (${CLOSENESS} = ? AND ${older}))`);
      params.push(after.closeness, after.closeness, ...position);
    }
  }
  const newest = "v.voted_at DESC, v.roll DESC";
  const byCloseness = sort === "contested" ? CLOSENESS : `${CLOSENESS} DESC`;
  const order = sort === "recent" ? newest : `${byCloseness}, ${newest}`;
  const columns = member ? `${CARD_COLUMNS}, mv.choice, mv.party AS "memberParty"` : CARD_COLUMNS;
  const from = member ? `${FROM} JOIN member_votes mv ON mv.roll_call_id = v.id` : FROM;
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  // One extra row shows whether another page follows.
  const rows = await query(
    `SELECT ${columns}, ${CLOSENESS} AS "closeness" ${from} ${where} ORDER BY ${order} LIMIT ?`,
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
    items: shown.map(({ content, generatedBy, isAmendment, closeness, choice, memberParty, ...row }) => ({
      ...(row as Omit<RollCallCard, "isAmendment" | "parties" | "summary" | "member">),
      isAmendment: Boolean(isAmendment),
      parties: parties.get(row.id) ?? [],
      summary: content ? { short: parseSummary(content).short, generatedBy } : null,
      ...(choice && { member: { choice, party: memberParty } }),
    })),
    nextCursor:
      rows.length > limit
        ? encodeCursor(sort, { votedAt: last.votedAt, id: last.id, closeness: Number(last.closeness) })
        : null,
  };
}

/** A representative as the list and their own page show them. Party and state are from their latest vote. */
export type Member = {
  id: string;
  name: string;
  sortName: string;
  party: string;
  state: string;
  stateName: string | null;
  district: number | null;
  photoUrl: string | null;
  photoCredit: string | null;
};

const MEMBER_COLUMNS = `
  mc.member_id AS id, COALESCE(m.name, mc.name) AS name, COALESCE(m.sort_name, mc.name) AS "sortName",
  mc.party, mc.state, m.state_name AS "stateName", m.district, m.photo_url AS "photoUrl",
  m.photo_credit AS "photoCredit"
  FROM member_congresses mc LEFT JOIN members m ON m.id = mc.member_id`;
const LATEST_CONGRESS = "mc.congress = (SELECT MAX(x.congress) FROM member_congresses x WHERE x.member_id = mc.member_id)";

const bySortName = (a: Member, b: Member) => a.sortName.localeCompare(b.sortName, "en") || a.id.localeCompare(b.id);

/** Everyone who voted in the Congress, or in any if none is given. */
export async function listMembers(congress?: number): Promise<Member[]> {
  const rows = congress
    ? await query(`SELECT ${MEMBER_COLUMNS} WHERE mc.congress = ?`, [congress])
    : await query(`SELECT ${MEMBER_COLUMNS} WHERE ${LATEST_CONGRESS}`);
  return (rows as Member[]).sort(bySortName);
}

/** One Congress of a representative's service, as far as votes are saved. */
export type Term = { congress: number; party: string; state: string; votes: number; since: string };

/** One representative, with their terms newest first. Party and state are from the latest vote. */
export async function getMember(id: string): Promise<(Member & { terms: Term[] }) | null> {
  const [member] = await query(`SELECT ${MEMBER_COLUMNS} WHERE mc.member_id = ? AND ${LATEST_CONGRESS}`, [id]);
  if (!member) return null;
  const terms = await query(
    `SELECT v.congress, mc.party, mc.state, COUNT(*) AS votes, MIN(v.voted_at) AS since
     FROM member_votes mv
     JOIN roll_calls v ON v.id = mv.roll_call_id
     JOIN member_congresses mc ON mc.member_id = mv.member_id AND mc.congress = v.congress
     WHERE mv.member_id = ? GROUP BY v.congress, mc.party, mc.state ORDER BY v.congress DESC`,
    [id],
  );
  return { ...member, terms: terms.map((term) => ({ ...term, votes: Number(term.votes) })) };
}

/** Fills `member_congresses` from votes saved before the table existed. */
export async function fillMemberCongresses(): Promise<void> {
  await query(`
    INSERT INTO member_congresses (member_id, congress, name, party, state, last_vote)
    SELECT member_id, congress, name, party, state, voted_at FROM (
      SELECT mv.member_id, v.congress, mv.name, mv.party, mv.state, v.voted_at,
        ROW_NUMBER() OVER (PARTITION BY mv.member_id, v.congress ORDER BY v.voted_at DESC, v.roll DESC) AS nth
      FROM member_votes mv JOIN roll_calls v ON v.id = mv.roll_call_id
    ) AS latest
    WHERE nth = 1
    ON CONFLICT (member_id, congress) DO NOTHING`);
}

export async function savedCongresses(): Promise<number[]> {
  const rows = await query("SELECT DISTINCT congress FROM roll_calls ORDER BY congress DESC");
  return rows.map((row) => Number(row.congress));
}

/** True if someone who has voted has no profile yet. */
export async function membersMissingProfiles(): Promise<boolean> {
  const rows = await query(
    "SELECT 1 FROM member_congresses mc LEFT JOIN members m ON m.id = mc.member_id WHERE m.id IS NULL LIMIT 1",
  );
  return rows.length > 0;
}

export type Profile = Pick<Member, "id" | "name" | "sortName" | "stateName" | "district" | "photoUrl" | "photoCredit">;

export async function saveProfiles(profiles: Profile[]): Promise<void> {
  await transaction(async (run) => {
    await insertRows(
      run,
      "members",
      profiles.map((p) => [p.id, p.name, p.sortName, p.stateName, p.district, p.photoUrl, p.photoCredit]),
      `ON CONFLICT (id) DO UPDATE SET name = excluded.name, sort_name = excluded.sort_name,
         state_name = excluded.state_name, district = excluded.district, photo_url = excluded.photo_url,
         photo_credit = excluded.photo_credit`,
    );
  });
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
