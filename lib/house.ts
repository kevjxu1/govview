import { XMLParser } from "fast-xml-parser";
import { fetchText } from "./http.ts";

export type Choice = "yes" | "no" | "present" | "not_voting";

export type Member = { id: string; name: string; party: string; state: string; choice: Choice };

export type PartyTotal = { party: string; yes: number; no: number; present: number; notVoting: number };

export type Vote = {
  id: string;
  year: number;
  congress: number;
  roll: number;
  votedAt: string;
  legisNum: string;
  title: string;
  /** The vote file's `vote-desc`, unchanged. Empty when the file leaves it blank. */
  description: string | null;
  question: string;
  voteType: string;
  result: string;
  isAmendment: boolean;
  yes: number;
  no: number;
  present: number;
  notVoting: number;
  parties: PartyTotal[];
  members: Member[];
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  parseTagValue: false,
  htmlEntities: true,
  isArray: (name) => name === "recorded-vote" || name === "totals-by-party",
});

const CHOICES: Record<string, Choice> = {
  Yea: "yes",
  Aye: "yes",
  Nay: "no",
  No: "no",
  Present: "present",
  "Not Voting": "not_voting",
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Returns null for votes without a yes/no tally, such as quorum calls and Speaker elections. */
export function parseVote(xml: string, year: number): Vote | null {
  const root = parser.parse(xml)["rollcall-vote"];
  if (!root) throw new Error("Response is not a House vote file");
  const meta = root["vote-metadata"];
  const totals = meta["vote-totals"]["totals-by-vote"];
  const yes = Number(totals?.["yea-total"] ?? 0);
  const no = Number(totals?.["nay-total"] ?? 0);
  if (yes + no === 0) return null;

  const members: Member[] = root["vote-data"]["recorded-vote"].map((row: any) => {
    const choice = CHOICES[row.vote];
    if (!choice) throw new Error(`Unknown vote value "${row.vote}"`);
    const who = row.legislator;
    return { id: who["name-id"], name: who["#text"], party: who.party, state: who.state, choice };
  });

  const vote: Vote = {
    id: `${year}-house-${meta["rollcall-num"]}`,
    year,
    congress: Number(meta.congress),
    roll: Number(meta["rollcall-num"]),
    votedAt: isoDate(meta["action-date"], meta["action-time"]?.["time-etz"]),
    legisNum: meta["legis-num"] ?? "",
    title: meta["vote-desc"] || meta["amendment-author"] || meta["vote-question"],
    description: meta["vote-desc"] ?? null,
    question: meta["vote-question"],
    voteType: meta["vote-type"],
    result: meta["vote-result"],
    isAmendment: Boolean(meta["amendment-num"]),
    yes,
    no,
    present: Number(totals["present-total"]),
    notVoting: Number(totals["not-voting-total"]),
    parties: meta["vote-totals"]["totals-by-party"].map((p: any) => ({
      party: p.party,
      yes: Number(p["yea-total"]),
      no: Number(p["nay-total"]),
      present: Number(p["present-total"]),
      notVoting: Number(p["not-voting-total"]),
    })),
    members,
  };

  const expected = { yes, no, present: vote.present, not_voting: vote.notVoting };
  for (const [choice, total] of Object.entries(expected)) {
    const counted = members.filter((m) => m.choice === choice).length;
    if (counted !== total) {
      throw new Error(`Roll ${vote.roll}: ${counted} members voted "${choice}" but the total says ${total}`);
    }
  }
  return vote;
}

function isoDate(date: string, time = "00:00"): string {
  const [day, month, year] = date.split("-");
  const monthNumber = MONTHS.indexOf(month) + 1;
  return `${year}-${String(monthNumber).padStart(2, "0")}-${day.padStart(2, "0")}T${time}`;
}

const LIST_API = "https://api.congress.gov/v3/house-vote";
const PAGE_SIZE = 250;

/** Every roll call Congress.gov lists for one year, newest first. The API does not return them in that order. */
export async function listRollCalls(year: number, { allow404 = false } = {}) {
  const congress = Math.floor((year - 1789) / 2) + 1;
  const session = year % 2 ? 1 : 2;
  // Sent as a header so the key never appears in an address or error message.
  const headers = { "X-Api-Key": process.env.CONGRESS_API_KEY || "DEMO_KEY" };
  const calls: { roll: number; url: string }[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = `${LIST_API}/${congress}/${session}?format=json&limit=${PAGE_SIZE}&offset=${offset}`;
    const body = await fetchText(page, { allow404, headers });
    if (body === null) break;
    const data = JSON.parse(body);
    if (!Array.isArray(data.houseRollCallVotes)) throw new Error("Congress.gov did not return a vote list");
    for (const v of data.houseRollCallVotes) calls.push({ roll: Number(v.rollCallNumber), url: v.sourceDataURL });
    if (!data.pagination?.next) break;
  }
  return calls.sort((a, b) => b.roll - a.roll);
}

export async function fetchLatestVotes(count: number, now = new Date()) {
  const votes: Vote[] = [];
  const errors: string[] = [];
  for (const year of [now.getFullYear(), now.getFullYear() - 1]) {
    // A new year can be missing from the list in early January. At other times "not found" means something broke.
    const calls = await listRollCalls(year, { allow404: now.getMonth() === 0 });
    for (const { roll, url } of calls) {
      if (votes.length >= count) break;
      try {
        const vote = parseVote((await fetchText(url))!, year);
        if (vote) votes.push(vote);
      } catch (error) {
        errors.push(`${year} roll ${roll}: ${(error as Error).message}`);
        if (errors.length > 5) throw new Error(`Too many vote files failed. ${errors.join("; ")}`);
      }
    }
    if (votes.length >= count) break;
  }
  if (!votes.length) throw new Error(`No House votes found. ${errors.join("; ")}`);
  return { votes, errors };
}
