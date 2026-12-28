/**
 * Finds what an amendment roll call needs: the amendment's text and the bill as it stood before the amendment.
 * The amendment text comes from the Congressional Record or else a committee report. Nothing here calls the AI.
 */
import { billStatusUrl, billText, parseVersions } from "./bill.ts";
import type { Bill, TextVersion } from "./bill.ts";
import { congressApi } from "./house.ts";
import { fetchText } from "./http.ts";
import { MEASURE_NAMES } from "./kind.ts";

export type Amendment = {
  number: string;
  description: string;
  purpose: string | null;
  sponsor: string;
  bill: Bill | null;
  billTitle: string;
  /** Where the Congressional Record prints the text: the day and the first House page. */
  offered: { date: string; page: number } | null;
  report: ReportRef | null;
  /** The amendment's page on Congress.gov. */
  pageUrl: string;
};

export type ReportRef = { congress: number; report: string; part: string | null; number: string | null };

export type FoundText = { text: string; url: string };

export type BillText = FoundText & { label: string };

export type PrintedText = FoundText & { cut: boolean };

/** Fetches once and remembers, for the length of one run. */
export type Sources = { get: (url: string) => Promise<string | null> };

// The government sites now and then time out or refuse a request that succeeds a moment later.
async function download(url: string, attempts = 3): Promise<string | null> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchText(url, { allow404: true });
    } catch (error) {
      if (attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, attempt * 2_000));
    }
  }
}

// Enough for the Record pages of a full backfill while keeping memory in check.
const REMEMBER_CHARS = 150_000_000;

export function createSources(limit = REMEMBER_CHARS): Sources {
  const seen = new Map<string, Promise<string | null>>();
  const sizes = new Map<string, number>();
  let held = 0;
  return {
    get(url) {
      let found = seen.get(url);
      if (!found) {
        found = download(url);
        seen.set(url, found);
        found.then(
          (text) => {
            sizes.set(url, text?.length ?? 0);
            held += text?.length ?? 0;
            // Oldest first.
            for (const [old, size] of sizes) {
              if (held <= limit) break;
              held -= size;
              sizes.delete(old);
              seen.delete(old);
            }
          },
          () => seen.delete(url),
        );
      }
      return found;
    },
  };
}

const TYPE_PATHS: Record<string, string> = { HAMDT: "house-amendment", SAMDT: "senate-amendment" };

export function offeredAt(actions: { actionDate: string; text?: string }[]): Amendment["offered"] {
  for (const action of actions) {
    if (!/offered by/i.test(action.text ?? "")) continue;
    const page =
      action.text!.match(/text[^;:)]*:\s*CR\s+H(\d+)/i)?.[1] ?? action.text!.match(/CR\s+H(\d+)/i)?.[1];
    if (page) return { date: action.actionDate, page: Number(page) };
  }
  return null;
}

/** Reads "numbered 5 printed in Part B of House Report 119-399" from an official description. */
export function reportRef(description: string): ReportRef | null {
  const match = description.match(
    /(?:numbered\s+(\d+)\s+)?printed\s+(?:in\s+)?(?:Part\s+([A-Z])\s+of\s+)?House\s+Report\s+(\d+)-(\d+)/i,
  );
  if (!match) return null;
  const [, number, part, congress, report] = match;
  return { congress: Number(congress), report, part: part?.toUpperCase() ?? null, number: number ?? null };
}

/** Returns null if Congress.gov doesn't yet say which amendment the roll call was on. */
export async function findAmendment(rollCall: { congress: number; year: number; roll: number }): Promise<Amendment | null> {
  const session = rollCall.year % 2 ? 1 : 2;
  const vote = await congressApi(`house-vote/${rollCall.congress}/${session}/${rollCall.roll}`, { allow404: true });
  const detail = vote?.houseRollCallVote;
  if (!detail?.amendmentNumber || !detail.amendmentType) return null;
  const base = `amendment/${rollCall.congress}/${detail.amendmentType.toLowerCase()}/${detail.amendmentNumber}`;
  const found = (await congressApi(base, { allow404: true }))?.amendment;
  if (!found) return null;
  const actions = (await congressApi(`${base}/actions?limit=250`, { allow404: true }))?.actions ?? [];
  const bill = found.amendedBill;
  const description: string = found.description ?? "";
  const path = TYPE_PATHS[detail.amendmentType] ?? "house-amendment";
  return {
    number: String(detail.amendmentNumber),
    description,
    purpose: found.purpose ?? null,
    sponsor: found.sponsors?.[0]?.lastName ?? "",
    bill: bill ? { congress: bill.congress, type: bill.type.toLowerCase(), number: String(bill.number) } : null,
    billTitle: bill?.title ?? "",
    offered: offeredAt(actions),
    report: reportRef(description),
    pageUrl: `https://www.congress.gov/amendment/${rollCall.congress}th-congress/${path}/${detail.amendmentNumber}`,
  };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };

export const plainPage = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot);/g, (_, name) => ENTITIES[name]!)
    .replace(/\r/g, "");

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The sponsor's last name as the Record and reports print it: accents dropped, first names allowed before it. */
const namePattern = (lastName: string) =>
  escape(lastName.normalize("NFD").replace(/\p{M}/gu, "")).replace(/\s+/g, "\\s+");

// The presiding officer or a member speaking, indented two spaces. Quoted legislative text is set differently.
const SPEAKING =
  /\n {2}(?=(The (Acting )?(CHAIR|Chair|SPEAKER|Speaker|Clerk)\b|(Mr|Mrs|Ms|Miss)\. [A-Z][A-Z'-]+|Pursuant to |A recorded vote |It is now in order ))/;

const pageNumber = (text: string) => text.replace(/\n*\[\[Page [A-Z]\d+\]\]\n*/g, "\n");

/** The text read out when this member offered this amendment, or null if this page of the Record lacks it. */
export function recordText(record: string, sponsor: string, number: string | null): string | null {
  if (!sponsor) return null;
  const heading = new RegExp(
    `Amendments?(\\s+En\\s+Bloc)?(\\s+No\\.\\s+(\\d+))?\\s+Offered\\s+By\\s+(Mr|Mrs|Ms|Miss)\\.\\s+` +
      `(?:(?!Mr\\.|Mrs\\.|Ms\\.)[A-Z][\\p{L}.'-]*\\s+){0,3}?${namePattern(sponsor)}(?![\\p{L}])`,
    "giu",
  );
  for (const match of record.matchAll(heading)) {
    const enBloc = Boolean(match[1]);
    if (number && !enBloc && match[3] && match[3] !== number) continue;
    const after = record.slice(match.index);
    const marker = after.match(
      enBloc
        ? /consisting\s+of\s+amendment\s+Nos\.|text\s+of\s+the\s+amendments[^:]{0,60}is\s+as\s+follows\s*:/i
        : /(text\s+of\s+the\s+amendment\s+is\s+as\s+follows|Clerk\s+read\s+as\s+follows)\s*:/i,
    );
    if (!marker || marker.index! > 2500) continue;
    // Without a number in the heading, the number announced just after it must agree.
    const announced = after.slice(0, marker.index).match(/amendment\s+No\.\s+(\d+)/i)?.[1];
    if (number && !enBloc && !match[3] && announced && announced !== number) continue;
    const body = pageNumber(after.slice(enBloc ? marker.index! : marker.index! + marker[0].length));
    const end = body.search(SPEAKING);
    if (end < 0) continue;
    const text = body.slice(0, end).trim();
    if (text) return text;
  }
  return null;
}

/** True if the text names this measure, such as "H.R. 3383" or "H. R. 3383". */
function mentions(text: string, bill: Bill): boolean {
  const letters = MEASURE_NAMES[bill.type]!.split(".").filter(Boolean).join("\\.\\s*");
  return new RegExp(`(?<![A-Za-z.])${letters}\\.\\s*${bill.number}(?!\\d)`, "i").test(text);
}

// A printed text this long with no end was cut off by GovInfo's size limit, inside its closing tables.
const CUT_OFF_AFTER = 1_000_000;

/** A replacement draft that the House adopted as the text to be amended, printed in the Record. */
export function recordBillText(record: string, bill: Bill): { text: string; cut: boolean } | null {
  const markers = [
    ...record.matchAll(
      /(text\s+of\s+the\s+bill,?(\s+as\s+amended,?)?\s+is\s+as\s+follows|text\s+of\s+the\s+(joint\s+)?resolution,?(\s+as\s+amended,?)?\s+is\s+as\s+follows)\s*:/gi,
    ),
  ];
  for (const marker of markers.reverse()) {
    const around = record.slice(Math.max(0, marker.index - 20_000), marker.index + 2_000);
    if (!mentions(around, bill)) continue;
    const body = pageNumber(record.slice(marker.index + marker[0].length));
    const end = body.search(SPEAKING);
    const cut = end < 0;
    if (cut && body.length < CUT_OFF_AFTER) continue;
    const text = body.slice(0, cut ? undefined : end).trim();
    if (text) return { text, cut };
  }
  return null;
}

const dayBefore = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

type Granule = { id: string; start: number; title: string };

export function granules(mods: string): Granule[] {
  const found = new Map<string, Granule>();
  for (const item of mods.split("<relatedItem")) {
    const match = item.match(/ID="id-(CREC-\d{4}-\d{2}-\d{2}-pt\d+-PgH(\d+)(?:-\d+)?)"/);
    if (match) found.set(match[1]!, { id: match[1]!, start: Number(match[2]), title: item.match(/<title>([^<]*)/)?.[1] ?? "" });
  }
  return [...found.values()];
}

const granuleUrl = (day: string, id: string) => `https://www.govinfo.gov/content/pkg/CREC-${day}/html/${id}.htm`;

/** The sections of the day's Record that cover a page. */
async function* sectionsAt(sources: Sources, day: string, page: number) {
  const mods = await sources.get(`https://www.govinfo.gov/metadata/pkg/CREC-${day}/mods.xml`);
  if (!mods) return;
  const all = granules(mods);
  const before = all.filter((g) => g.start <= page).sort((a, b) => b.start - a.start);
  let covered = false;
  for (const granule of before.slice(0, 40)) {
    const url = granuleUrl(day, granule.id);
    const html = await sources.get(url);
    if (!html) continue;
    const text = plainPage(html);
    const range = text.match(/\[Pages? H(\d+)(?:-H?(\d+))?\]/);
    if (!range) continue;
    const last = Number(range[2] ?? range[1]);
    if (page <= last) {
      covered = true;
      yield { ...granule, url, text };
    } else if (covered) return;
  }
}

const titleKey = (title: string) => title.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 20);

/**
 * The amendment's text from the Record, and any replacement draft of the bill printed there. The draft
 * is often printed before the day of the vote, when debate on the bill began.
 */
export async function fromRecord(sources: Sources, amendment: Amendment) {
  let text: FoundText | null = null;
  let billTextFound: PrintedText | null = null;
  if (!amendment.offered) return { amendment: text, billText: billTextFound };
  const { date, page } = amendment.offered;
  const titles = new Set([titleKey(amendment.billTitle)]);
  const candidates: string[] = [];
  // The Record files a late sitting under the day it began.
  for (const day of [date, dayBefore(date, 1)]) {
    for await (const section of sectionsAt(sources, day, page)) {
      titles.add(titleKey(section.title));
      const found = recordText(section.text, amendment.sponsor, amendment.report?.number ?? null);
      if (!found) continue;
      text = { text: found, url: section.url };
      candidates.push(section.url);
      break;
    }
    if (text) break;
  }
  if (!amendment.bill) return { amendment: text, billText: billTextFound };

  titles.delete("");
  for (const daysBack of [0, 1, 2, 3]) {
    const day = dayBefore(date, daysBack);
    const mods = await sources.get(`https://www.govinfo.gov/metadata/pkg/CREC-${day}/mods.xml`);
    if (!mods) continue;
    const sameBill = granules(mods)
      .filter((g) => titles.has(titleKey(g.title)) && (daysBack > 1 || g.start <= page))
      .sort((a, b) => b.start - a.start);
    candidates.push(...sameBill.slice(0, 12).map((g) => granuleUrl(day, g.id)));
  }
  for (const url of new Set(candidates)) {
    const html = await sources.get(url);
    const found = html && recordBillText(plainPage(html), amendment.bill);
    if (found) {
      billTextFound = { ...found, url };
      break;
    }
  }
  return { amendment: text, billText: billTextFound };
}

const reportUrl = ({ congress, report }: ReportRef) =>
  `https://www.govinfo.gov/content/pkg/CRPT-${congress}hrpt${report}/html/CRPT-${congress}hrpt${report}.htm`;

/** One numbered amendment from a committee report, checked against the sponsor's name. */
export function reportText(report: string, { part, number }: ReportRef, sponsor: string): string | null {
  if (!number || !sponsor) return null;
  const lines = report.split("\n");
  const headings = lines
    .map((line, index) => ({ line: line.trim(), index }))
    .filter(({ line }) => /^(PART [A-Z]\s*--\s*)?TEXT OF .*AMENDMENTS?/.test(line));
  const at = part ? headings.findIndex(({ line }) => line.startsWith(`PART ${part}`)) : 0;
  if (at < 0 || !headings.length) return null;
  const block = lines.slice(headings[at]!.index + 1, headings[at + 1]?.index);
  const start = block.findIndex((line) => new RegExp(`^\\s{0,3}${number}\\. An? Amendment`, "i").test(line));
  if (start < 0) return null;
  const next = block.findIndex(
    (line, i) =>
      i > start && (/^\s*-{10}/.test(line) || new RegExp(`^\\s{0,3}${Number(number) + 1}\\. An? Amendment`, "i").test(line)),
  );
  const chosen = block.slice(start, next < 0 ? undefined : next);
  if (!new RegExp(namePattern(sponsor), "i").test(chosen.slice(0, 3).join(" "))) return null;
  return chosen.join("\n").trim();
}

export async function fromReport(sources: Sources, amendment: Amendment): Promise<FoundText | null> {
  if (!amendment.report) return null;
  const url = reportUrl(amendment.report);
  const html = await sources.get(url);
  const text = html && reportText(plainPage(html), amendment.report, amendment.sponsor);
  return text ? { text, url } : null;
}

/**
 * True when the House swapped in a separately printed draft before taking amendments, so no version of
 * the bill on GovInfo is what was amended. The rule's report says so, bill by bill.
 */
export function replacedByPrint(report: string, bill: Bill): boolean {
  const flat = report.replace(/-\n/g, "-").replace(/\s+/g, " ");
  const start = flat.search(/The resolution (further )?provides for (the )?consideration of/i);
  if (start < 0) return false;
  const segments = flat.slice(start).split(/(?=The resolution (?:further )?provides for (?:the )?consideration of)/i);
  const own = segments.find((segment) => mentions(segment.slice(0, 200), bill));
  return Boolean(own && /consisting of the text of (the )?Rules Committee Print/i.test(own));
}

const rank = (type: string) => (type.startsWith("Reported") ? 1 : 0);

/** The latest version that can't already contain the House's amendments. */
export function preAmendmentVersion(versions: TextVersion[], bill: Bill, voteDate: string): TextVersion | null {
  const day = voteDate.slice(0, 10);
  // A Senate measure reaches the House as the Senate passed it.
  const allowed = bill.type.startsWith("h") ? /^(Introduced|Reported) (in|to) / : /^(Engrossed in Senate|Referred in House)/;
  const [latest] = versions
    .filter((v) => allowed.test(v.type) && v.date !== null && v.date.slice(0, 10) <= day)
    .sort((a, b) => b.date!.slice(0, 10).localeCompare(a.date!.slice(0, 10)) || rank(b.type) - rank(a.type));
  return latest ?? null;
}

/**
 * False if the amendment changes a section of the bill that this text doesn't have. Only the instructions
 * before any new wording are checked, since new wording refers to its own sections and to other laws.
 */
export function sectionsMatch(amendment: string, bill: string): boolean {
  const flat = amendment.replace(/\s+/g, " ").split(/the following(?: new [a-z ]{0,40})?\s*[:.\u2014-]/i)[0]!;
  const named = flat.matchAll(
    /\b(?:strike|in|after|before|at the end of|amend) section (\d+[A-Z]?)(?:\([0-9A-Za-z]+\))*(?!\d| ?\([^)]*\) of | of (?!the bill|this))/gi,
  );
  for (const [, section] of named) {
    if (!new RegExp(`(^|\\n)\\s*(SEC(TION|\\.)?\\s+)?${section}\\.`, "i").test(bill)) return false;
  }
  return true;
}

/** The bill as it stood before the amendment, or null if that text can't be matched. */
export async function billBefore(
  sources: Sources,
  amendment: Amendment,
  voteDate: string,
  amendmentText: string,
  printed: PrintedText | null,
): Promise<BillText | null> {
  const bill = amendment.bill;
  if (!bill) return null;
  if (printed) {
    const cut = printed.cut ? " (the online copy is cut off near the end)" : "";
    return sectionsMatch(amendmentText, printed.text)
      ? { text: printed.text, url: printed.url, label: `the bill as printed in the Congressional Record for amendment${cut}` }
      : null;
  }
  if (amendment.report) {
    const report = await sources.get(reportUrl(amendment.report));
    if (report && replacedByPrint(plainPage(report), bill)) return null;
  }
  const status = await sources.get(billStatusUrl(bill));
  const version = status ? preAmendmentVersion(parseVersions(status), bill, voteDate) : null;
  if (!version) return null;
  const xml = await sources.get(version.xmlUrl);
  if (!xml) return null;
  const text = billText(xml);
  if (!sectionsMatch(amendmentText, text)) return null;
  return { text, url: version.xmlUrl, label: `the bill as ${version.type.toLowerCase()}, ${version.date!.slice(0, 10)}` };
}
