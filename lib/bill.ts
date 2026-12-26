import { XMLParser } from "fast-xml-parser";
import { codedError } from "./log.ts";

export type TextVersion = { type: string; date: string | null; xmlUrl: string };

export type Bill = { congress: number; type: string; number: string };

const TYPES: Record<string, { type: string; path: string }> = {
  HR: { type: "hr", path: "house-bill" },
  S: { type: "s", path: "senate-bill" },
  HJRES: { type: "hjres", path: "house-joint-resolution" },
  SJRES: { type: "sjres", path: "senate-joint-resolution" },
  HCONRES: { type: "hconres", path: "house-concurrent-resolution" },
  SCONRES: { type: "sconres", path: "senate-concurrent-resolution" },
  HRES: { type: "hres", path: "house-resolution" },
  SRES: { type: "sres", path: "senate-resolution" },
};

export function billRef(legisNum: string, congress: number): Bill | null {
  const match = legisNum.replace(/[\s.]/g, "").toUpperCase().match(/^([A-Z]+)(\d+)$/);
  const known = match && TYPES[match[1]];
  return known ? { congress, type: known.type, number: match[2] } : null;
}

export function billPage({ congress, type, number }: Bill): string {
  const path = Object.values(TYPES).find((t) => t.type === type)!.path;
  return `https://www.congress.gov/bill/${congress}th-congress/${path}/${number}`;
}

export function billStatusUrl({ congress, type, number }: Bill): string {
  return `https://www.govinfo.gov/bulkdata/BILLSTATUS/${congress}/${type}/BILLSTATUS-${congress}${type}${number}.xml`;
}

export function readableUrl(version: TextVersion): string {
  return version.xmlUrl.replace("/xml/", "/html/").replace(/\.xml$/, ".htm");
}

const statusParser = new XMLParser({ parseTagValue: false, isArray: (name) => name === "item" });

export function parseVersions(billStatusXml: string): TextVersion[] {
  const bill = statusParser.parse(billStatusXml).billStatus?.bill;
  if (!bill) throw codedError("NOT_BILL_STATUS", "Response is not a bill status file");
  return (bill.textVersions?.item ?? []).flatMap((item: any) => {
    const xmlUrl = item.formats?.item?.map((f: any) => f.url).find((url: string) => url.includes("/xml/"));
    return xmlUrl ? [{ type: item.type, date: item.date || null, xmlUrl }] : [];
  });
}

const plainText = (html: string) =>
  html
    .replace(/<\/(p|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** The Congressional Research Service summary of the bill as it stood on or before the vote. */
export function officialSummary(billStatusXml: string, voteDate: string) {
  const summaries = [statusParser.parse(billStatusXml).billStatus?.bill?.summaries?.summary ?? []].flat();
  const [latest] = summaries
    .filter((s: any) => s.actionDate <= voteDate.slice(0, 10))
    .sort((a: any, b: any) => b.actionDate.localeCompare(a.actionDate));
  if (!latest) return null;
  const lines = plainText(latest.text ?? latest.cdata?.text ?? "");
  const short = lines.find((line) => /[.]$/.test(line));
  return short ? { short, overview: lines.join("\n"), stage: latest.actionDesc as string } : null;
}

const REPLACED = /strike all after the (enacting|resolving) clause/i;

const OTHER_CHAMBER: Record<string, { billType: string; base: string; passedBy: string; changedBy: string }> = {
  "Engrossed Amendment Senate": { billType: "h", base: "Engrossed in House", passedBy: "House", changedBy: "Senate" },
  "Engrossed Amendment House": { billType: "s", base: "Engrossed in Senate", passedBy: "Senate", changedBy: "House" },
};

/** For an amendment that only edits the other chamber's bill: which text is needed to make sense of it. */
export function neededBase(bill: Bill, version: TextVersion, text: string) {
  const match = OTHER_CHAMBER[version.type];
  return match && bill.type.startsWith(match.billType) && !REPLACED.test(text) ? match : null;
}

export const withBaseText = (
  { passedBy, changedBy }: { passedBy: string; changedBy: string },
  base: string,
  changes: string,
) =>
  `THE BILL AS THE ${passedBy.toUpperCase()} PASSED IT:\n${base}\n\n` +
  `THE ${changedBy.toUpperCase()}'S CHANGES TO THAT BILL:\n${changes}`;

export const editsUnseenWording = (text: string) =>
  !REPLACED.test(text) && text.length < 5000 && /by (striking|inserting)|strike .{1,200} and insert/i.test(text);

/** Warnings about texts that are easy to misread. */
export function textNote(text: string): string | null {
  if (REPLACED.test(text))
    return "The bill's original contents were replaced, so its title may not match what this text does.";
  if (editsUnseenWording(text))
    return "This text mostly edits wording that is not shown here, so the summary cannot tell you its overall effect. Adding words to a definition, for example, can exclude things as well as include them.";
  return null;
}

const rank = (type: string) => (type.startsWith("Engrossed") ? 2 : /^(Introduced|Reported)/.test(type) ? 0 : 1);

/** The latest text dated on or before the vote. A veto override votes on the enrolled (final) bill. */
export function pickVersion(versions: TextVersion[], voteDate: string, question: string): TextVersion | null {
  if (/objections of the president/i.test(question)) {
    const enrolled = versions.find((v) => v.type === "Enrolled Bill");
    if (enrolled) return enrolled;
  }
  const day = voteDate.slice(0, 10);
  const [latest] = versions
    .filter((v) => v.date !== null && v.date.slice(0, 10) <= day)
    .sort((a, b) => b.date!.slice(0, 10).localeCompare(a.date!.slice(0, 10)) || rank(b.type) - rank(a.type));
  return latest ?? null;
}

/** Explains why the chosen text might not be what the House voted on, or returns null. */
export function versionCaveat(bill: Bill, version: TextVersion, question: string, result: string): string | null {
  const caveat = "The exact text the House voted on may not be published yet, so this summary could differ from it.";
  const passed = /passed|agreed/i.test(result);
  if (/objections of the president/i.test(question)) return version.type === "Enrolled Bill" ? null : caveat;
  if (/as amended/i.test(question)) {
    const expected = bill.type.startsWith("h") ? "Engrossed in House" : "Engrossed Amendment House";
    return passed && version.type === expected ? null : caveat;
  }
  if (/senate amendment/i.test(question)) return version.type === "Engrossed Amendment Senate" ? null : caveat;
  const isPassage = /passage|and pass|agreeing to the resolution/i.test(question);
  return isPassage && passed && !version.type.startsWith("Engrossed") ? caveat : null;
}

const textParser = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  trimValues: false,
  htmlEntities: true,
});

const BLOCKS = new Set([
  "section", "subsection", "paragraph", "subparagraph", "clause", "subclause", "item", "title", "subtitle",
  "chapter", "part", "division", "header", "text", "official-title", "resolution-body", "quoted-block", "toc-entry",
]);

/** Plain text of a bill XML file, without metadata or struck-through text. */
export function billText(xml: string): string {
  let out = "";
  const walk = (nodes: any[]) => {
    for (const node of nodes) {
      if ("#text" in node) {
        out += node["#text"];
        continue;
      }
      const tag = Object.keys(node).find((key) => key !== ":@")!;
      const attributes = node[":@"] ?? {};
      if (tag === "metadata" || tag.startsWith("?")) continue;
      if (attributes["reported-display-style"] === "strikethrough" || attributes.changed === "deleted") continue;
      walk(node[tag]);
      if (BLOCKS.has(tag)) out += "\n";
      else if (tag === "enum") out += " ";
    }
  };
  walk(textParser.parse(xml));
  return out.replace(/[ \t\r]+/g, " ").replace(/ ?\n[\s]*/g, "\n").trim();
}
