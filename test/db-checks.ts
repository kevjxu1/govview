/** Saving and reading, shared by the SQLite and PostgreSQL tests. */
import assert from "node:assert/strict";
import { database } from "../lib/connection.ts";
import { advanceFetchState, getFetchState, getRollCall, listPage, saveRollCall, saveSummary } from "../lib/db.ts";
import type { RollCall } from "../lib/house.ts";

export const fields = {
  year: 2026,
  congress: 119,
  legisNum: "H R 5",
  question: "On Passage",
  voteType: "YEA-AND-NAY",
  result: "Passed",
  isAmendment: false,
  yes: 1,
  no: 0,
  present: 0,
  notVoting: 0,
  parties: [
    { party: "Republican", yes: 1, no: 0, present: 0, notVoting: 0 },
    { party: "Democratic", yes: 0, no: 0, present: 0, notVoting: 0 },
  ],
};

const newRollCall: RollCall = {
  id: "new",
  roll: 2,
  votedAt: "2026-01-02T00:00",
  title: "Protect & Serve Act",
  description: "Protect & Serve Act",
  ...fields,
  members: [{ id: "B1", name: "Baker", party: "D", state: "CA", choice: "no" }],
};

export async function checkSavingAndReading(): Promise<void> {
  await saveRollCall(newRollCall);
  await saveRollCall(newRollCall);
  const saved = (await getRollCall("new"))!;
  const { members, ...expected } = newRollCall;
  assert.deepEqual(saved, {
    ...expected,
    status: "pending",
    note: null,
    key: null,
    sourceUrl: null,
    versionLabel: null,
    summary: null,
  });
  const { query } = await database();
  assert.deepEqual(
    await query("SELECT member_id AS id, name, party, state, choice FROM member_votes WHERE roll_call_id = 'new'"),
    members,
  );
  assert.equal(await getRollCall("missing"), null);
  const { items } = await listPage("recent", 10);
  assert.ok(items.every((item) => !("description" in item)), "the front page must not read descriptions");

  await saveSummary("s", { content: "First", sourceUrl: null, generatedBy: "model" });
  await saveSummary("s", { content: "Second", sourceUrl: null, generatedBy: "model" });

  await advanceFetchState({ year: 2027, roll: 1 });
  await advanceFetchState({ year: 2026, roll: 400 });
  assert.deepEqual(await getFetchState(), { year: 2027, roll: 1 }, "the position never moves backward");

  await assert.rejects(query("INSERT INTO party_votes VALUES ('missing', 'Republican', 0, 0, 0, 0)"), /foreign key/i);
}
