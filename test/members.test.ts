import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { GET } from "../app/api/members/[id]/votes/route.ts";
import { chooseCongress, congressLabel, currentCongress, parseCongress } from "../lib/congress.ts";
import { closeDatabase, database } from "../lib/connection.ts";
import {
  getMember,
  listMembers,
  listPage,
  membersMissingProfiles,
  savedCongresses,
  saveRollCall,
} from "../lib/db.ts";
import type { Choice, RollCall } from "../lib/house.ts";
import { displayName, ensureMembers } from "../lib/members.ts";
import { decodeCursor } from "../lib/pagination.ts";
import type { Filter, Sort } from "../lib/pagination.ts";

process.env.GOVVIEW_DB = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
after(closeDatabase);

const ADA = "A000001";
const BOB = "B000002";
const IVY = "I000003";

const party = (name: string, yes: number, no: number) => ({ party: name, yes, no, present: 0, notVoting: 0 });

/** `ada` is a Republican, `bob` a Democrat and `ivy` an independent. */
const rollCall = (
  roll: number,
  tally: [number, number],
  republicans: [number, number],
  choices: { ada: Choice; bob?: Choice; ivy?: Choice },
): RollCall => ({
  id: `2026-house-${roll}`,
  year: 2026,
  congress: 119,
  roll,
  votedAt: `2026-03-0${roll}T10:00`,
  legisNum: "H R 1",
  title: `Roll ${roll}`,
  description: null,
  question: "On Passage",
  voteType: "YEA-AND-NAY",
  result: "Passed",
  isAmendment: false,
  yes: tally[0],
  no: tally[1],
  present: 0,
  notVoting: 0,
  parties: [party("Republican", ...republicans), party("Democratic", 10, 200)],
  members: [
    { id: ADA, name: "Adams", party: "R", state: "TX", choice: choices.ada },
    { id: BOB, name: "Baker", party: "D", state: "CA", choice: choices.bob ?? "no" },
    { id: IVY, name: "Ivy", party: "I", state: "VT", choice: choices.ivy ?? "yes" },
  ],
});

before(async () => {
  await saveRollCall(rollCall(1, [220, 210], [210, 5], { ada: "yes" }));
  await saveRollCall(rollCall(2, [300, 100], [210, 5], { ada: "no" })); // against her party
  await saveRollCall(rollCall(3, [215, 214], [5, 210], { ada: "yes" })); // against her party
  await saveRollCall(rollCall(4, [400, 10], [210, 5], { ada: "not_voting", bob: "yes" })); // Bob is against his
  await saveRollCall(rollCall(5, [216, 214], [100, 100], { ada: "no" })); // her party is split evenly
  await saveRollCall(rollCall(6, [300, 120], [210, 5], { ada: "present" }));
});

async function walk(member: string, sort: Sort, filter: Filter): Promise<number[]> {
  const rolls: number[] = [];
  let cursor: string | null = null;
  do {
    const page = await listPage(sort, 2, cursor ? decodeCursor(sort, cursor)! : undefined, { member, filter });
    rolls.push(...page.items.map((item) => item.roll));
    cursor = page.nextCursor;
  } while (cursor);
  return rolls;
}

test("sorts one representative's votes across pages", async () => {
  assert.deepEqual(await walk(ADA, "recent", "all"), [6, 5, 4, 3, 2, 1]);
  assert.deepEqual(await walk(ADA, "contested", "all"), [3, 5, 1, 6, 2, 4]);
  assert.deepEqual(await walk(ADA, "least-contested", "all"), [4, 2, 6, 1, 5, 3]);
});

test("filters to missed votes and votes against the member's own party", async () => {
  assert.deepEqual(await walk(ADA, "recent", "missed"), [4]);
  assert.deepEqual(await walk(ADA, "recent", "against"), [3, 2]);
  assert.deepEqual(await walk(ADA, "least-contested", "against"), [2, 3]);
  assert.deepEqual(await walk(BOB, "recent", "against"), [4]);
  assert.deepEqual(await walk(IVY, "recent", "against"), [], "independents have no party position");
  const [item] = (await listPage("recent", 1, undefined, { member: ADA })).items;
  assert.deepEqual(item!.member, { choice: "present", party: "R" });
});

test("lists representatives, with their latest party and how many votes are saved", async () => {
  assert.deepEqual((await listMembers()).map((m) => m.id), [ADA, BOB, IVY]);
  const ada = (await getMember(ADA))!;
  assert.deepEqual(ada.terms, [{ congress: 119, party: "R", state: "TX", votes: 6, since: "2026-03-01T10:00" }]);
  assert.equal(await getMember("Z000000"), null);
});

test("keeps each Congress apart, with the party the member had then", async () => {
  await saveRollCall({
    ...rollCall(1, [220, 210], [210, 5], { ada: "yes" }),
    id: "2027-house-1",
    year: 2027,
    congress: 120,
    votedAt: "2027-01-10T10:00",
    members: [{ id: ADA, name: "Adams", party: "D", state: "TX", choice: "yes" }],
  });
  assert.deepEqual(await savedCongresses(), [120, 119]);
  assert.deepEqual((await getMember(ADA))!.terms.map((t) => [t.congress, t.party, t.votes]), [[120, "D", 1], [119, "R", 6]]);
  assert.deepEqual((await listMembers(120)).map((m) => [m.id, m.party]), [[ADA, "D"]]);
  assert.deepEqual((await listMembers(119)).map((m) => m.party), ["R", "D", "I"]);
  const rolls = async (congress: number) =>
    (await listPage("recent", 20, undefined, { congress, member: ADA })).items.map((item) => item.id);
  assert.deepEqual(await rolls(120), ["2027-house-1"]);
  assert.equal((await rolls(119)).length, 6);
  assert.equal((await listPage("recent", 20, undefined, { congress: 120 })).items.length, 1);
});

test("starts on the current Congress, or the newest with votes", () => {
  assert.equal(currentCongress(new Date("2027-01-02T12:00:00Z")), 119);
  assert.equal(currentCongress(new Date("2027-01-03T12:00:00Z")), 120);
  const early = new Date("2027-01-10T00:00:00Z");
  assert.equal(chooseCongress(undefined, [120, 119], early), 120);
  assert.equal(chooseCongress(undefined, [119], early), 119, "the 120th isn't offered before it has votes");
  assert.equal(chooseCongress("119", [120, 119], early), 119);
  assert.equal(chooseCongress("118", [120, 119], early), 120);
  assert.equal(chooseCongress("all", [120, 119], early), undefined);
  assert.equal(chooseCongress("all", [119], early), 119);
  assert.equal(congressLabel(119), "119th Congress (2025–2027)");
  assert.equal(congressLabel(121), "121st Congress (2029–2031)");
  assert.equal(parseCongress("all"), undefined);
  assert.equal(parseCongress("abc"), null);
});

test("fills in profiles from Congress.gov, including votes saved before the tables existed", async (t) => {
  const { query } = await database();
  await query("DELETE FROM member_congresses");
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      members: [
        {
          bioguideId: ADA,
          name: "Adams, Ada B.",
          state: "Texas",
          district: 7,
          depiction: { imageUrl: "https://example.test/a.jpg", attribution: '<a href="x">Courtesy</a>' },
        },
        { bioguideId: BOB, name: "Baker, Bob, Jr.", state: "California", district: 2 },
        { bioguideId: IVY, name: "Ivy, Ivan", state: "Vermont" },
      ],
      pagination: {},
    }),
  );
  await ensureMembers();
  assert.equal(await membersMissingProfiles(), false);
  const ada = (await getMember(ADA))!;
  assert.deepEqual(
    [ada.name, ada.state, ada.stateName, ada.district, ada.photoCredit],
    ["Ada B. Adams", "TX", "Texas", 7, "Courtesy"],
  );  assert.equal(displayName('Carter, Earl L. "Buddy"'), 'Earl L. "Buddy" Carter');
  assert.equal(displayName("Johnson, Henry C. Jr."), "Henry C. Johnson, Jr.");
});

test("the API pages one representative's votes and rejects bad requests", async () => {
  const get = (id: string, query: string) =>
    GET(new Request(`http://localhost/api/members/${id}/votes?${query}`), { params: Promise.resolve({ id }) });
  const first = await (await get(ADA, "congress=119&filter=against&limit=1")).json();
  assert.equal(first.items.length, 1);
  const next = await (await get(ADA, `congress=119&filter=against&limit=1&cursor=${first.nextCursor}`)).json();
  assert.equal(next.items[0].roll, 2);
  assert.equal(next.nextCursor, null);
  for (const bad of ["filter=other", "sort=oldest", "limit=0", "cursor=nonsense", "congress=x"]) {
    assert.equal((await get(ADA, bad)).status, 400, bad);
  }
  assert.equal((await get("Z000000", "")).status, 404);
  assert.equal((await get("1 OR 1=1", "")).status, 404);
});
