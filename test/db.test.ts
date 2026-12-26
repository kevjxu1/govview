import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { db, getVote, listVotes, saveVote } from "../lib/db.ts";
import type { Vote } from "../lib/house.ts";

const parties = [
  { party: "Republican", yes: 1, no: 0, present: 0, notVoting: 0 },
  { party: "Democratic", yes: 0, no: 0, present: 0, notVoting: 0 },
];
const fields = {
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
  parties,
};
const oldData = { id: "old", roll: 1, votedAt: "2026-01-01T00:00", title: "Old Act", ...fields };
const newVote: Vote = {
  id: "new",
  roll: 2,
  votedAt: "2026-01-02T00:00",
  title: "Protect & Serve Act",
  description: "Protect & Serve Act",
  ...fields,
  members: [{ id: "B1", name: "Baker", party: "D", state: "CA", choice: "no" }],
};

test("converts the first database layout and saves to the new one", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE votes (
      id TEXT PRIMARY KEY, chamber TEXT NOT NULL, voted_at TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT
    );
    CREATE TABLE choices (
      vote_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
      state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (vote_id, member_id)
    );
    INSERT INTO choices VALUES ('old', 'A1', 'Adams', 'R', 'TX', 'yes');
    CREATE TABLE summaries (key TEXT PRIMARY KEY, content TEXT NOT NULL, partial INTEGER NOT NULL);
    INSERT INTO summaries VALUES ('k', '{"short":"Short line.","overview":"First.\\nSecond.","keyPoints":["One","Two"],"whoItAffects":"Everyone."}', 1);
  `);
  old
    .prepare("INSERT INTO votes (id, chamber, voted_at, data, summary_key, source_url) VALUES (?, 'house', ?, ?, 'k', ?)")
    .run("old", oldData.votedAt, JSON.stringify(oldData), "https://example.test/bill.htm");
  old.close();
  process.env.GOVVIEW_DB = file;

  const converted = getVote("old")!;
  assert.deepEqual(converted.vote, {
    ...oldData,
    description: null,
    status: "pending",
    note: "This text is very long. The summary covers only the first part.",
    key: "k",
    sourceUrl: "https://example.test/bill.htm",
    versionLabel: null,
    summary: {
      short: "Short line.",
      paragraphs: ["First.", "Second."],
      keyPoints: ["One", "Two"],
      whoItAffects: "Everyone.",
      officialStage: null,
      generatedBy: "gpt-4.1-mini",
    },
  });
  assert.equal(converted.members[0].name, "Adams");
  assert.deepEqual(
    { ...db().prepare("SELECT source_url, generated_at FROM summaries").get() },
    { source_url: "https://example.test/bill.htm", generated_at: null },
  );

  saveVote(newVote);
  saveVote(newVote);
  const saved = getVote("new")!;
  assert.equal(saved.vote.description, "Protect & Serve Act");
  assert.deepEqual(saved.vote.parties, parties);
  assert.deepEqual(saved.members.map((m) => ({ ...m })), newVote.members);
  assert.ok(listVotes().every((vote) => !("description" in vote)), "the front page list must not read descriptions");
  assert.throws(
    () => db().exec("INSERT INTO party_votes VALUES ('missing', 'Republican', 0, 0, 0, 0)"),
    /FOREIGN KEY/,
  );
  db().close();
});
