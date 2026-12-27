import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { GET } from "../app/api/roll-calls/route.ts";
import { closeDatabase } from "../lib/connection.ts";
import { listPage, saveRollCall } from "../lib/db.ts";
import type { RollCall } from "../lib/house.ts";
import { decodeCursor, encodeCursor, parseLimit } from "../lib/pagination.ts";
import type { Sort } from "../lib/pagination.ts";

process.env.GOVVIEW_DB = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
after(closeDatabase);

const rollCall = (roll: number, votedAt: string, yes: number, no: number): RollCall => ({
  id: `2026-house-${roll}`,
  year: 2026,
  congress: 119,
  roll,
  votedAt,
  legisNum: "H R 1",
  title: `Roll ${roll}`,
  description: null,
  question: "On Passage",
  voteType: "YEA-AND-NAY",
  result: "Passed",
  isAmendment: false,
  yes,
  no,
  present: 0,
  notVoting: 0,
  parties: [{ party: "Republican", yes, no, present: 0, notVoting: 0 }],
  members: [],
});

before(async () => {
  // Same minute and closeness as 98, so only the roll number orders them.
  await saveRollCall(rollCall(97, "2026-03-01T10:00", 100, 300));
  await saveRollCall(rollCall(98, "2026-03-01T10:00", 300, 100));
  // Two at the same minute, on either side of a change in the number of digits.
  await saveRollCall(rollCall(99, "2026-03-02T10:00", 201, 200));
  await saveRollCall(rollCall(100, "2026-03-02T10:00", 300, 100));
  await saveRollCall(rollCall(101, "2026-03-03T10:00", 220, 200));
  await saveRollCall(rollCall(102, "2026-03-04T10:00", 100, 300));
});

async function walk(sort: Sort, limit: number): Promise<number[]> {
  const rolls: number[] = [];
  let cursor: string | null = null;
  do {
    const page = await listPage(sort, limit, cursor ? decodeCursor(sort, cursor)! : undefined);
    assert.ok(page.items.length <= limit);
    rolls.push(...page.items.map((item) => item.roll));
    cursor = page.nextCursor;
  } while (cursor);
  return rolls;
}

test("pages through newest first without repeats or gaps", async () => {
  for (const limit of [1, 2, 5, 20]) assert.deepEqual(await walk("recent", limit), [102, 101, 100, 99, 98, 97]);
});

test("pages through most contested, with equally close votes newest first", async () => {
  for (const limit of [1, 2, 5]) assert.deepEqual(await walk("contested", limit), [99, 101, 102, 100, 98, 97]);
});

test("pages through least contested, with equally wide votes newest first", async () => {
  for (const limit of [1, 2, 3, 4, 6, 20]) {
    assert.deepEqual(await walk("least-contested", limit), [102, 100, 98, 97, 101, 99], `limit ${limit}`);
  }
});

test("a roll call added between pages does not shift the next page", async () => {
  const first = await listPage("recent", 2);
  await saveRollCall(rollCall(103, "2026-03-05T10:00", 1, 0));
  const second = await listPage("recent", 2, decodeCursor("recent", first.nextCursor!)!);
  assert.deepEqual(second.items.map((item) => item.roll), [100, 99]);
});

test("limits are capped at 200 and cursors only work for the sort they came from", () => {
  assert.equal(parseLimit(null), 20);
  assert.equal(parseLimit("200"), 200);
  assert.equal(parseLimit("100000"), 200);
  for (const bad of ["0", "-1", "1.5", "ten", ""]) assert.equal(parseLimit(bad), null, bad);
  const cursor = encodeCursor("recent", { votedAt: "2026-03-02T10:00", id: "2026-house-99" });
  assert.deepEqual(decodeCursor("recent", cursor), { votedAt: "2026-03-02T10:00", id: "2026-house-99" });
  const sorts: Sort[] = ["recent", "contested", "least-contested"];
  for (const from of sorts) {
    const made = encodeCursor(from, { votedAt: "2026-03-02T10:00", id: "2026-house-99", closeness: 5 });
    for (const to of sorts) assert.equal(decodeCursor(to, made) !== null, from === to, `${from} to ${to}`);
  }
  for (const bad of ["", "nonsense", btoa('["recent","x","y"]'), "a".repeat(500)]) {
    assert.equal(decodeCursor("recent", bad), null);
  }
});

test("the API returns a page and its cursor, and rejects bad requests", async () => {
  const get = (query: string) => GET(new Request(`http://localhost/api/roll-calls?${query}`));
  const first = await (await get("limit=2")).json();
  assert.equal(first.items.length, 2);
  const next = await (await get(`limit=2&cursor=${first.nextCursor}`)).json();
  assert.notEqual(next.items[0].id, first.items[1].id);
  assert.equal((await (await get("limit=9999")).json()).nextCursor, null);
  for (const bad of ["limit=0", "sort=oldest", "cursor=nonsense", `sort=contested&cursor=${first.nextCursor}`]) {
    assert.equal((await get(bad)).status, 400, bad);
  }
  const least = await (await get("sort=least-contested&limit=2")).json();
  assert.equal((await get(`sort=least-contested&limit=2&cursor=${least.nextCursor}`)).status, 200);
  for (const other of ["recent", "contested"]) {
    assert.equal((await get(`sort=${other}&cursor=${least.nextCursor}`)).status, 400, other);
  }
});
