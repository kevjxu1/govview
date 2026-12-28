import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, mock, test } from "node:test";
import type { Sources } from "../lib/amendment.ts";
import { backfill } from "../lib/backfill.ts";
import { closeDatabase } from "../lib/connection.ts";
import { addToMeta, getMeta, getRollCall, pendingIds, setMeta } from "../lib/db.ts";
import { useModel } from "../lib/summarize.ts";

process.env.GOVVIEW_DB = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
process.env.AZURE_OPENAI_ENDPOINT = "https://example.test";
process.env.AZURE_OPENAI_DEPLOYMENT = "test-model";
after(closeDatabase);

// Roll 1 of 2025 is a bill and roll 2 an amendment to it; 2026 has one vote that isn't about a bill.
const rollCallXml = (year: number, roll: number) => `<rollcall-vote>
  <vote-metadata>
    <congress>119</congress><rollcall-num>${roll}</rollcall-num>
    <legis-num>${year === 2025 ? "H R 5" : "ADJOURN"}</legis-num>
    <vote-question>On Passage</vote-question><vote-type>YEA-AND-NAY</vote-type><vote-result>Passed</vote-result>
    ${year === 2025 && roll === 2 ? "<amendment-num>1</amendment-num><amendment-author>Luna Amendment</amendment-author>" : ""}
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

const STATUS = `<billStatus><bill><textVersions><item><type>Reported in House</type><date>2025-03-01T04:00:00Z</date>
  <formats><item><url>https://www.govinfo.gov/content/pkg/x/xml/x.xml</url></item></formats></item></textVersions></bill></billStatus>`;
const BILL = `<bill><legis-body><section><enum>1.</enum><header>A test bill</header></section></legis-body></bill>`;

mock.method(globalThis, "fetch", async (input: string) => {
  const list = input.match(/house-vote\/119\/(\d)\?/);
  if (list) {
    const rolls = list[1] === "1" ? [1, 2] : [1];
    return Response.json({ houseRollCallVotes: rolls.map((roll) => ({ rollCallNumber: roll })), pagination: {} });
  }
  const file = input.match(/evs\/(\d+)\/roll(\d+)\.xml/);
  if (file) return new Response(rollCallXml(Number(file[1]), Number(file[2])));
  if (input.includes("/house-vote/")) {
    return Response.json({ houseRollCallVote: { amendmentNumber: "9", amendmentType: "HAMDT" } });
  }
  if (input.includes("/actions")) return Response.json({ actions: [] });
  if (input.includes("/amendment/")) {
    const amendedBill = { congress: 119, type: "HR", number: "5", title: "Test Act" };
    return Response.json({ amendment: { description: "An amendment to add a rule.", sponsors: [{ lastName: "Luna" }], amendedBill } });
  }
  if (input.includes("BILLSTATUS")) return new Response(STATUS);
  if (input.endsWith(".xml")) return new Response(BILL);
  return new Response("", { status: 404 });
});

const sources: Sources = {
  get: async (url) => (url.includes("BILLSTATUS") ? STATUS : url.endsWith("x.xml") ? BILL : null),
};

let requests = 0;
useModel(async () => {
  requests++;
  const summary = { short: "Short.", overview: "Longer.", keyPoints: [], whoItAffects: "" };
  return { content: JSON.stringify(summary), usage: { input: 1_000_000, cached: 0, output: 0 } };
});
after(() => useModel(undefined));

const run = (maxDollars?: number) => backfill({ sources, maxDollars, log: () => {}, retryDelay: 0 });

test("adds to a stored total", async () => {
  await addToMeta("total", 0.5);
  assert.equal(await addToMeta("total", 0.25), 0.75);
});

test("stops at the spending limit, keeping the rest queued and away from the refresh", async () => {
  const result = await run(0.5);
  assert.equal(result.stopped, "spending");
  assert.equal(result.saved, 3);
  // The bill's draft and check, at $0.40 each, then the limit is reached before the next roll call.
  assert.equal(requests, 2);
  assert.equal(Number(await getMeta("backfill_spent")), 0.8);
  assert.equal((await getRollCall("2025-house-2"))!.rollCall.status, "queued");
  assert.deepEqual(await pendingIds(), []);
});

test("skips amendment summaries when too few have both texts", async () => {
  const result = await run();
  assert.equal(result.stopped, "amendment-texts");
  assert.equal(result.saved, 0, "nothing is downloaded twice");
  assert.equal(requests, 2, "the bill is not paid for twice, and the amendment not at all");
  assert.equal((await getRollCall("2025-house-2"))!.rollCall.status, "queued");
});

test("finishes what is left when run again", async () => {
  await setMeta("backfill_amendment_check", "passed");
  const result = await run();
  assert.equal(result.stopped, null);
  assert.deepEqual(result.failed, []);
  assert.equal((await getRollCall("2025-house-2"))!.rollCall.status, "ready");
  assert.equal(requests, 4);
  assert.equal(JSON.parse((await getMeta("backfill_progress"))!).phase, "amendments");

  assert.equal((await run()).summarized, 0);
  assert.equal(requests, 4);
});
