import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { closeDatabase, database } from "../lib/connection.ts";
import { getRollCall } from "../lib/db.ts";
import { checkSavingAndReading, fields } from "./db-checks.ts";

const file = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
process.env.GOVVIEW_DB = file;
after(closeDatabase);

const oldData = { id: "old", roll: 1, votedAt: "2026-01-01T00:00", title: "Old Act", ...fields };

test("converts the first SQLite layout", async () => {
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

  const converted = (await getRollCall("old"))!;
  assert.deepEqual(converted, {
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
  const { query } = await database();
  assert.deepEqual(await query("SELECT name FROM member_votes"), [{ name: "Adams" }]);
  assert.deepEqual(await query("SELECT source_url, generated_at FROM summaries"), [
    { source_url: "https://example.test/bill.htm", generated_at: null },
  ]);
});

test("saves and reads on SQLite", checkSavingAndReading);
