import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { db, getVote, listVotes, saveVote } from "../lib/db.ts";
import type { Vote } from "../lib/house.ts";

test("renames an older votes table, keeps its rows and stores the description", () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
  const old = new DatabaseSync(file);
  old.exec(`
    CREATE TABLE votes (
      id TEXT PRIMARY KEY, chamber TEXT NOT NULL, voted_at TEXT NOT NULL, data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending', note TEXT, summary_key TEXT, source_url TEXT, version_label TEXT
    );
    INSERT INTO votes (id, chamber, voted_at, data) VALUES ('old', 'house', '2026-01-01T00:00', '{"id":"old"}');
    CREATE TABLE choices (
      vote_id TEXT NOT NULL, member_id TEXT NOT NULL, name TEXT NOT NULL, party TEXT NOT NULL,
      state TEXT NOT NULL, choice TEXT NOT NULL, PRIMARY KEY (vote_id, member_id)
    );
    INSERT INTO choices VALUES ('old', 'A1', 'Adams', 'R', 'TX', 'yes');
    CREATE TABLE summaries (key TEXT PRIMARY KEY, content TEXT NOT NULL, partial INTEGER NOT NULL);
    INSERT INTO summaries VALUES ('k', '{"short":"Short line.","overview":"First.\\nSecond.","keyPoints":["One","Two"],"whoItAffects":"Everyone."}', 1);
    UPDATE votes SET summary_key = 'k', source_url = 'https://example.test/bill.htm';
  `);
  old.close();
  process.env.GOVVIEW_DB = file;

  assert.equal(getVote("old")!.vote.description, null);
  assert.equal(getVote("old")!.members[0].name, "Adams");
  assert.deepEqual(getVote("old")!.vote.summary, {
    short: "Short line.",
    paragraphs: ["First.", "Second."],
    keyPoints: ["One", "Two"],
    whoItAffects: "Everyone.",
    officialStage: null,
    generatedBy: "gpt-4.1-mini",
  });
  assert.match(getVote("old")!.vote.note!, /only the first part/);
  assert.deepEqual(
    { ...db().prepare("SELECT source_url, generated_at FROM summaries").get() },
    { source_url: "https://example.test/bill.htm", generated_at: null },
  );
  saveVote({ id: "new", votedAt: "2026-01-02T00:00", description: "Protect & Serve Act", members: [] } as unknown as Vote);
  assert.equal(getVote("new")!.vote.description, "Protect & Serve Act");
  assert.ok(listVotes().every((vote) => !("description" in vote)), "the front page list must not read descriptions");
  assert.equal(db().prepare("SELECT COUNT(*) AS n FROM roll_calls").get()!.n, 2);
  db().close();
});
