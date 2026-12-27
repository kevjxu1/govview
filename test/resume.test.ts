import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { getFetchState, getMeta, getRollCall, hasRollCall } from "../lib/db.ts";
import { refresh } from "../lib/refresh.ts";

process.env.GOVVIEW_DB = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");

const lists: Record<number, number[]> = { 2026: [] };
const broken = new Set<string>();
let requested: string[] = [];

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

// Roll 3 of 2026 is about a bill whose text is never published; the others aren't about a bill.
const rollCallXml = (year: number, roll: number) => `<rollcall-vote>
  <vote-metadata>
    <congress>119</congress><rollcall-num>${roll}</rollcall-num>
    <legis-num>${year === 2026 && roll === 3 ? "H R 5" : "ADJOURN"}</legis-num>
    <vote-question>On Passage</vote-question><vote-type>YEA-AND-NAY</vote-type><vote-result>Passed</vote-result>
    <action-date>5-Mar-${year}</action-date>
    <vote-totals>
      <totals-by-party><party>Republican</party><yea-total>1</yea-total><nay-total>0</nay-total>
        <present-total>0</present-total><not-voting-total>0</not-voting-total></totals-by-party>
      <totals-by-vote><yea-total>1</yea-total><nay-total>0</nay-total>
        <present-total>0</present-total><not-voting-total>0</not-voting-total></totals-by-vote>
    </vote-totals>
  </vote-metadata>
  <vote-data>
    <recorded-vote><legislator name-id="A1" party="R" state="TX">Adams</legislator><vote>Aye</vote></recorded-vote>
  </vote-data>
</rollcall-vote>`;

mock.method(globalThis, "fetch", async (input: string) => {
  requested.push(input);
  const list = input.match(/house-vote\/(\d+)\/(\d)/);
  if (list) {
    const year = 1789 + (Number(list[1]) - 1) * 2 + Number(list[2]) - 1;
    if (!lists[year]) return new Response("", { status: 404 });
    return Response.json({ houseRollCallVotes: lists[year].map((roll) => ({ rollCallNumber: roll })), pagination: {} });
  }
  const file = input.match(/evs\/(\d+)\/roll(\d+)\.xml/);
  if (!file) return new Response("", { status: 404 });
  const [year, roll] = [Number(file[1]), Number(file[2])];
  return broken.has(`${year}/${roll}`) ? new Response("", { status: 500 }) : new Response(rollCallXml(year, roll));
});

const run = (date = "2026-06-01") => {
  requested = [];
  return refresh(() => {}, new Date(`${date}T12:00:00Z`));
};
const asked = (part: string) => requested.some((url) => url.includes(part));

test("an empty database starts with the latest 20", async () => {
  lists[2026] = range(1, 22);
  assert.equal((await run()).added, 20);
  assert.deepEqual(await getFetchState(), { year: 2026, roll: 22 });
  assert.equal(await hasRollCall({ year: 2026, roll: 2 }), false);
  assert.equal((await getRollCall("2026-house-3"))!.rollCall.status, "pending");
});

test("a failure holds the position without blocking later roll calls", async () => {
  lists[2026] = range(1, 45);
  broken.add("2026/24");
  const result = await run();
  assert.equal(result.added, 22, "all 23 new ones, with no limit, except the broken one");
  assert.match(result.errors[0], /roll 24/);
  assert.deepEqual(await getFetchState(), { year: 2026, roll: 23 });
  assert.ok(await getMeta("last_error"), "the front page is told the update was incomplete");
  assert.ok(asked("BILLSTATUS-119hr5"), "a pending summary is retried after it leaves the latest 10");
});

test("the next run resumes from the failed roll call", async () => {
  broken.clear();
  assert.equal((await run()).added, 1);
  assert.deepEqual(await getFetchState(), { year: 2026, roll: 45 });
  assert.equal(await getMeta("last_error"), "");
  assert.ok(!asked("roll023.xml"), "nothing before the position is downloaded again");
  assert.ok(asked("roll045.xml"), "recent roll calls are rechecked");
});

test("numbering restarts in a new year", async () => {
  lists[2027] = [1, 2];
  assert.equal((await run("2027-02-01")).added, 2);
  assert.deepEqual(await getFetchState(), { year: 2027, roll: 2 });
});

test("repeated failures stop the run and keep the position", async () => {
  lists[2027] = range(1, 30);
  for (const roll of range(3, 30)) broken.add(`2027/${roll}`);
  const result = await run("2027-03-01");
  assert.equal(result.added, 0);
  assert.match(result.errors.at(-1)!, /Stopped after 5 failures/);
  assert.ok(!asked("2027/roll008.xml"));
  assert.deepEqual(await getFetchState(), { year: 2027, roll: 2 });
});

test("an unavailable vote list is an error, not a silent stop", async () => {
  delete lists[2027];
  await assert.rejects(run("2027-06-01"), /returned 404/);
  assert.ok(await getMeta("last_error"));
});
