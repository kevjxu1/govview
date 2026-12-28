import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import {
  offeredAt,
  preAmendmentVersion,
  recordBillText,
  recordText,
  replacedByPrint,
  reportRef,
  reportText,
  sectionsMatch,
} from "../lib/amendment.ts";
import type { Sources } from "../lib/amendment.ts";
import { amendmentState, NO_BILL_NOTE, NO_TEXT_NOTE } from "../lib/amendment-summary.ts";
import { closeDatabase } from "../lib/connection.ts";
import { getSummary } from "../lib/db.ts";
import type { ListedRollCall } from "../lib/db.ts";
import { kindLabel } from "../lib/kind.ts";
import { useModel } from "../lib/summarize.ts";

process.env.GOVVIEW_DB = path.join(mkdtempSync(path.join(tmpdir(), "govview-")), "test.db");
process.env.AZURE_OPENAI_ENDPOINT = "https://example.test";
process.env.AZURE_OPENAI_DEPLOYMENT = "test-model";
after(closeDatabase);

const bill = { congress: 119, type: "hr", number: "7567" };

test("labels the five kinds of roll call", () => {
  assert.equal(kindLabel("H R 7567", true), "Amendment to H.R. 7567");
  assert.equal(kindLabel("H R 5", false), "Bill");
  assert.equal(kindLabel("S 5", false), "Bill");
  assert.equal(kindLabel("H J RES 152", false), "Joint resolution (can become law)");
  for (const number of ["H RES 4", "H CON RES 5", "S CON RES 6", "S RES 7"]) {
    assert.equal(kindLabel(number, false), "Resolution (does not become law)", number);
  }
  assert.equal(kindLabel("ADJOURN", false), "Other");
  assert.equal(kindLabel("", false), "Other");
});

test("reads the Record page and the report reference from Congress.gov", () => {
  const actions = [
    { actionDate: "2026-04-30", text: "On agreeing to the amendment (consideration: CR H3306-3307)" },
    { actionDate: "2026-04-30", text: "Amendment (A018) offered by Mrs. Luna. (consideration: CR H3280-3282; text: CR H3281)" },
  ];
  assert.deepEqual(offeredAt(actions), { date: "2026-04-30", page: 3281 });
  assert.deepEqual(reportRef("An amendment numbered 28 printed in Part B of House Report 119-628 to strike"), {
    congress: 119,
    report: "628",
    part: "B",
    number: "28",
  });
  assert.equal(reportRef("An amendment numbered 3 printed House Report 119-5 to reduce")!.number, "3");
  assert.equal(reportRef("An amendment to strike the first section."), null);
});

const record = `
                 Amendment No. 8 Offered by Mrs. Luna

  Mrs. LUNA. Mr. Chair, I have an amendment at the desk.
  The text of the amendment is as follows:
       Strike section 1.

  The Acting CHAIR. Pursuant to the rule, each side has 5 minutes.
                 Amendment No. 28 Offered by Mrs. Anna Luna

  The text of the amendment is as follows:
       Strike section 10205 (relating to labeling).

[[Page H3281]]

       Strike section 10206.

  The Acting CHAIR. Pursuant to the rule, each side has 5 minutes.
`;

test("takes the amendment with the right number and sponsor out of the Record", () => {
  const text = recordText(record, "Luna", "28")!;
  assert.match(text, /^Strike section 10205/);
  assert.match(text, /10206\.$/);
  assert.doesNotMatch(text, /Pursuant|Page H|section 1\./);
  assert.equal(recordText(record, "Luna", "9"), null);
  assert.equal(recordText(record, "Moore", "28"), null);
});

test("takes every amendment in a group offered together", () => {
  const group = `
        Amendments En Bloc No. 1 Offered by Mr. Carter of Texas
  Mr. CARTER of Texas. Mr. Chair, I offer amendments en bloc.
  Amendments en bloc No. 1 consisting of amendment Nos. 2 and 3 printed in House Report 119-167:

           Amendment No. 2 Offered by Ms. Boebert of Colorado

       Page 35, line 17, after the dollar amount, insert more.

  The CHAIR. Pursuant to House Resolution 530, the gentleman has 10 minutes.
`;
  const text = recordText(group, "Carter", null)!;
  assert.match(text, /consisting of amendment Nos\. 2 and 3[\s\S]*Page 35/);
});

test("reads a replacement draft of the bill, and rejects one that was cut off early", () => {
  const printed = `  The Chair. For consideration of H.R. 7567.
  The text of the bill, as amended, is as follows:

                               H.R. 7567

       SECTION 1. SHORT TITLE.
  "The Secretary shall act."
`;
  const whole = recordBillText(`${printed}\n  The CHAIR. No amendment shall be in order.\n`, bill)!;
  assert.equal(whole.cut, false);
  assert.match(whole.text, /SHORT TITLE[\s\S]*Secretary shall act/);
  assert.doesNotMatch(whole.text, /No amendment/);
  assert.equal(recordBillText(printed, bill), null);
  assert.equal(recordBillText(printed + "       More text.\n".repeat(60_000), bill)!.cut, true);
  assert.equal(recordBillText(`${printed}\n  The CHAIR. Done.\n`, { ...bill, number: "75" }), null);
});

test("takes one amendment from a committee report and checks the sponsor", () => {
  const report = [
    "PART B--TEXT OF AMENDMENTS TO H.R. 3383 MADE IN ORDER",
    "1. An Amendment To Be Offered by Representative Self of Texas",
    "  Strike line 1.",
    "                              ----------",
    "2. An Amendment To Be Offered by Representative Waters of California",
    "  Add at the end.",
  ].join("\n");
  const ref = { congress: 119, report: "399", part: "B", number: "2" };
  assert.match(reportText(report, ref, "Waters")!, /Add at the end/);
  assert.equal(reportText(report, ref, "Self"), null);
  assert.equal(reportText(report, { ...ref, part: "C" }, "Waters"), null);
});

test("knows when the rule swapped in a separately printed draft", () => {
  const rules =
    "The resolution provides for consideration of H.R. 3898 under a rule. The amendment now printed in the bill " +
    "shall be considered as adopted. The resolution further provides for consideration of H.R. 3383. An amendment " +
    "consisting of the text of Rules Committee Print 119-15 shall be considered as adopted.";
  assert.equal(replacedByPrint(rules, { ...bill, number: "3383" }), true);
  assert.equal(replacedByPrint(rules, { ...bill, number: "3898" }), false);
});

test("never treats a text that may already include amendments as the bill before them", () => {
  const version = (type: string, date: string) => ({ type, date: `${date}T05:00:00Z`, xmlUrl: type });
  const versions = [
    version("Engrossed in House", "2026-04-30"),
    version("Introduced in House", "2026-02-13"),
    version("Reported in House", "2026-04-21"),
    version("Referred in Senate", "2026-05-04"),
  ];
  assert.equal(preAmendmentVersion(versions, bill, "2026-04-30T10:44")!.type, "Reported in House");
  assert.equal(preAmendmentVersion([versions[0]!], bill, "2026-04-30T10:44"), null);
});

test("notices when the bill text lacks a section the amendment changes", () => {
  const text = "1. Short title\nSEC. 10205. Labeling\n";
  assert.ok(sectionsMatch("Strike section 10205 (relating to labeling).", text));
  assert.ok(!sectionsMatch("In section 99, strike the last word.", text));
  assert.ok(sectionsMatch("Add at the end the following new section: SEC. 5. In section 99, do more.", text));
  assert.ok(sectionsMatch("Strike line 2 and amend section 117 of the Higher Education Act.", text));
});

const rollCall = {
  id: "2026-house-148",
  year: 2026,
  congress: 119,
  roll: 148,
  votedAt: "2026-04-30T10:44",
  legisNum: "H R 7567",
  title: "Luna of Florida Part B Amendment No. 28",
  isAmendment: true,
} as ListedRollCall;

const STATUS = `<billStatus><bill><textVersions><item><type>Reported in House</type><date>2026-04-21T04:00:00Z</date>
  <formats><item><url>https://www.govinfo.gov/content/pkg/x/xml/x.xml</url></item></formats></item></textVersions></bill></billStatus>`;
const BILL = `<bill><legis-body><section><enum>10205.</enum><header>Uniform pesticide labeling</header></section></legis-body></bill>`;

/** The pages an amendment's texts come from; leave parts out to see the fallbacks. */
const sources = (pages: { record?: string; bill?: boolean }): Sources => ({
  get: async (url) => {
    if (url.includes("/metadata/pkg/CREC-2026-04-30")) {
      return `<mods><relatedItem type="constituent" ID="id-CREC-2026-04-30-pt1-PgH3280"><titleInfo><title>FARM ACT</title></titleInfo></relatedItem></mods>`;
    }
    if (url.includes("PgH3280.htm")) return pages.record ?? null;
    if (url.includes("BILLSTATUS")) return pages.bill ? STATUS : null;
    if (url.endsWith("x.xml")) return BILL;
    return null;
  },
});

const mockCongress = (t: import("node:test").TestContext) =>
  t.mock.method(globalThis, "fetch", async (input: string) => {
    if (input.includes("/house-vote/")) {
      return Response.json({ houseRollCallVote: { amendmentNumber: "196", amendmentType: "HAMDT" } });
    }
    if (input.includes("/actions")) {
      return Response.json({ actions: [{ actionDate: "2026-04-30", text: "offered by Mrs. Luna. (text: CR H3280)" }] });
    }
    return Response.json({
      amendment: {
        description: "An amendment to strike section 10205 (relating to labeling).",
        sponsors: [{ lastName: "Luna" }],
        amendedBill: { congress: 119, type: "HR", number: "7567", title: "Farm Act" },
      },
    });
  });

const PAGE = `<pre>[Pages H3280-H3282]
                 Amendment No. 28 Offered by Mrs. Luna
  The text of the amendment is as follows:
       Strike section 10205 (relating to labeling).

  The Acting CHAIR. Time.
</pre>`;

const prompts: string[] = [];
useModel(async (user) => {
  prompts.push(user);
  const summary = { short: "Would remove labeling rules.", overview: "It removes a section.", keyPoints: ["Removes 10205."], whoItAffects: "States." };
  return { content: JSON.stringify(summary), usage: { input: 10, cached: 0, output: 10 } };
});
after(() => useModel(undefined));

const later = new Date("2026-06-01T00:00:00Z");

test("summarizes the change using the whole bill, bill first", async (t) => {
  mockCongress(t);
  prompts.length = 0;
  const state = await amendmentState(rollCall, sources({ record: PAGE, bill: true }), later);
  assert.equal(state.status, "ready");
  assert.equal(state.note, null);
  assert.match(state.versionLabel!, /Congressional Record, read with the bill as reported in house, 2026-04-21/);
  assert.match(state.sourceUrl!, /PgH3280\.htm$/);
  assert.equal(prompts.length, 2);
  assert.ok(prompts.every((p) => p.startsWith("<bill>") && p.includes("Uniform pesticide labeling")));
  assert.match(prompts[0]!, /Summarize what the amendment would change/);
  assert.match((await getSummary(state.key!))!.content, /Would remove labeling rules/);

  await amendmentState(rollCall, sources({ record: PAGE, bill: true }), later);
  assert.equal(prompts.length, 2, "a saved summary is not paid for twice");
});

test("says so when the bill or the full text is missing", async (t) => {
  mockCongress(t);
  prompts.length = 0;
  const alone = await amendmentState(rollCall, sources({ record: PAGE }), later);
  assert.equal(alone.note, NO_BILL_NOTE);
  assert.ok(prompts.every((p) => !p.includes("<bill>") && p.includes("bill itself is not supplied")));

  const described = await amendmentState(rollCall, sources({ bill: true }), later);
  assert.equal(described.note, NO_TEXT_NOTE);
  assert.match(described.versionLabel!, /official description, read with/);
});

test("waits for the text of a recent amendment instead of using less", async (t) => {
  mockCongress(t);
  prompts.length = 0;
  const state = await amendmentState(rollCall, sources({ bill: true }), new Date("2026-05-02T00:00:00Z"));
  assert.equal(state.status, "pending");
  assert.equal(prompts.length, 0);
});
