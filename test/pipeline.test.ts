import assert from "node:assert/strict";
import { test } from "node:test";
import { billRef, billText, neededBase, pickVersion, textNote, versionCaveat } from "../lib/bill.ts";
import type { TextVersion } from "../lib/bill.ts";
import { listRollCalls, parseRollCall } from "../lib/house.ts";

const rollCallXml = (yeas: number, nays: number) => `<?xml version="1.0"?>
<rollcall-vote>
  <vote-metadata>
    <congress>119</congress><rollcall-num>7</rollcall-num><legis-num>H R 5</legis-num>
    <vote-question>On Passage</vote-question><vote-type>YEA-AND-NAY</vote-type><vote-result>Passed</vote-result>
    <action-date>5-Mar-2026</action-date><action-time time-etz="09:05">9:05 AM</action-time>
    <vote-desc>Test Act</vote-desc>
    <vote-totals>
      <totals-by-party><party>Republican</party><yea-total>${yeas}</yea-total><nay-total>0</nay-total>
        <present-total>0</present-total><not-voting-total>0</not-voting-total></totals-by-party>
      <totals-by-vote><yea-total>${yeas}</yea-total><nay-total>${nays}</nay-total>
        <present-total>0</present-total><not-voting-total>0</not-voting-total></totals-by-vote>
    </vote-totals>
  </vote-metadata>
  <vote-data>
    <recorded-vote><legislator name-id="A1" party="R" state="TX">Adams</legislator><vote>Aye</vote></recorded-vote>
    <recorded-vote><legislator name-id="B1" party="D" state="CA">Baker</legislator><vote>No</vote></recorded-vote>
  </vote-data>
</rollcall-vote>`;

test("reads a vote and treats Aye/No like Yea/Nay", () => {
  const rollCall = parseRollCall(rollCallXml(1, 1), 2026)!;
  assert.equal(rollCall.votedAt, "2026-03-05T09:05");
  assert.deepEqual(rollCall.members.map((m) => m.choice), ["yes", "no"]);
});

test("rejects a vote whose members do not add up to the totals", () => {
  assert.throws(() => parseRollCall(rollCallXml(2, 1), 2026), /total says 2/);
});

test("skips votes with no yea or nay, and rejects a web page served in place of a vote", () => {
  assert.equal(parseRollCall(rollCallXml(0, 0), 2026), null);
  assert.throws(() => parseRollCall("<html><body>Not found</body></html>", 2026), /not a House vote/);
});

const listPage = (rolls: number[], next?: string) =>
  Response.json({
    houseRollCallVotes: rolls.map((roll) => ({ rollCallNumber: roll, sourceDataURL: `https://example.test/${roll}` })),
    pagination: { next },
  });

test("reads every page of the vote list and puts the newest first", async (t) => {
  const pages = [listPage([74, 72], "more"), listPage([383, 100])];
  const fetch = t.mock.method(globalThis, "fetch", async () => pages.shift()!);
  const calls = await listRollCalls(2026);
  assert.deepEqual(calls.map((c) => c.roll), [383, 100, 74, 72]);
  assert.match(String(fetch.mock.calls[1].arguments[0]), /house-vote\/119\/2\?.*offset=250/);
});

const version = (type: string, date: string | null): TextVersion => ({
  type,
  date: date && `${date}T05:00:00Z`,
  xmlUrl: `https://example.test/xml/${type}.xml`,
});

const versions = [
  version("Enrolled Bill", null),
  version("Reported in House", "2026-12-16"),
  version("Engrossed in House", "2026-12-16"),
  version("Introduced in House", "2026-01-30"),
];

test("picks the latest text on or before the vote, preferring the engrossed text on the same day", () => {
  assert.equal(pickVersion(versions, "2026-12-16T12:00", "On Passage")!.type, "Engrossed in House");
  assert.equal(pickVersion(versions, "2026-06-01T12:00", "On Passage")!.type, "Introduced in House");
  assert.equal(pickVersion(versions, "2026-01-01T12:00", "On Passage"), null);
});

test("uses the final bill for a veto override", () => {
  const question = "Passage, Objections of the President To The Contrary Notwithstanding";
  assert.equal(pickVersion(versions, "2026-12-17T12:00", question)!.type, "Enrolled Bill");
});

test("warns when the text may not be what was voted on", () => {
  const bill = billRef("H R 5", 119)!;
  const reported = versions[1];
  assert.match(versionCaveat(bill, reported, "On Motion to Suspend the Rules and Pass, as Amended", "Passed")!, /differ/);
  assert.match(versionCaveat(bill, reported, "On Motion to Concur in the Senate Amendment", "Passed")!, /differ/);
  assert.equal(versionCaveat(bill, versions[2], "On Motion to Suspend the Rules and Pass, as Amended", "Passed"), null);
});

test("maps bill numbers and ignores items that are not bills", () => {
  assert.deepEqual(billRef("H CON RES 126", 119), { congress: 119, type: "hconres", number: "126" });
  assert.equal(billRef("ADJOURN", 119), null);
});

test("flags texts that are easy to misread", () => {
  const amendment = version("Engrossed Amendment Senate", "2026-12-16");
  const houseAmendment = version("Engrossed Amendment House", "2026-12-15");
  const houseBill = billRef("H R 5", 119)!;
  const senateBill = billRef("S 5", 119)!;
  const edits = "(1) On page 8, line 14, strike 20 percent and insert 25 percent.";
  const replacement = "Strike all after the enacting clause and insert the following:";
  assert.equal(neededBase(houseBill, amendment, edits)!.base, "Engrossed in House");
  assert.equal(neededBase(senateBill, houseAmendment, edits)!.base, "Engrossed in Senate");
  assert.equal(neededBase(houseBill, amendment, replacement), null);
  assert.equal(neededBase(senateBill, houseAmendment, replacement), null);
  assert.match(textNote(edits)!, /edits wording/);
  assert.match(textNote(replacement)!, /title may not match/);
  assert.equal(textNote("A plain new law."), null);
});

test("extracts bill text without metadata or struck-through language", () => {
  const xml = `<bill><metadata><title>hidden</title></metadata><legis-body>
    <section><enum>1.</enum><header>Short title</header><text>This is the <quote>Test</quote> Act.</text></section>
    <section reported-display-style="strikethrough"><text>Removed words</text></section>
  </legis-body></bill>`;
  assert.equal(billText(xml), "1. Short title\nThis is the Test Act.");
});
