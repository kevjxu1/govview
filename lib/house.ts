import { XMLParser } from "fast-xml-parser";
import { fetchText } from "./http.ts";
import { codedError } from "./log.ts";

export type Choice = "yes" | "no" | "present" | "not_voting";

export type MemberVote = { id: string; name: string; party: string; state: string; choice: Choice };

export type PartyVote = { party: string; yes: number; no: number; present: number; notVoting: number };

export type RollCall = {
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
  parties: PartyVote[];
  members: MemberVote[];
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
export function parseRollCall(xml: string, year: number): RollCall | null {
  const root = parser.parse(xml)["rollcall-vote"];
  if (!root) throw codedError("NOT_HOUSE_VOTE", "Response is not a House vote file");
  const meta = root["vote-metadata"];
  const totals = meta["vote-totals"]["totals-by-vote"];
  const yes = Number(totals?.["yea-total"] ?? 0);
  const no = Number(totals?.["nay-total"] ?? 0);
  if (yes + no === 0) return null;

  const members: MemberVote[] = root["vote-data"]["recorded-vote"].map((row: any) => {
    const choice = CHOICES[row.vote];
    if (!choice) throw codedError("UNKNOWN_VOTE_VALUE", `Unknown vote value "${row.vote}"`);
    const who = row.legislator;
    return { id: who["name-id"], name: who["#text"], party: who.party, state: who.state, choice };
  });

  const rollCall: RollCall = {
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

  const expected = { yes, no, present: rollCall.present, not_voting: rollCall.notVoting };
  for (const [choice, total] of Object.entries(expected)) {
    const counted = members.filter((m) => m.choice === choice).length;
    if (counted !== total) {
      const message = `Roll ${rollCall.roll}: ${counted} members voted "${choice}" but the total says ${total}`;
      throw codedError("VOTE_TOTAL_MISMATCH", message);
    }
  }
  return rollCall;
}

function isoDate(date: string, time = "00:00"): string {
  const [day, month, year] = date.split("-");
  const monthNumber = MONTHS.indexOf(month) + 1;
  return `${year}-${String(monthNumber).padStart(2, "0")}-${day.padStart(2, "0")}T${time}`;
}

const API = "https://api.congress.gov/v3";
const PAGE_SIZE = 250;

/** One Congress.gov API request. Returns null for "not found" when that is allowed. */
export async function congressApi(path: string, { allow404 = false } = {}): Promise<any> {
  // Sent as a header so the key never appears in an address or error message.
  const headers = { "X-Api-Key": process.env.CONGRESS_API_KEY || "DEMO_KEY" };
  const url = `${API}/${path}${path.includes("?") ? "&" : "?"}format=json`;
  const body = await fetchText(url, { allow404, headers });
  return body === null ? null : JSON.parse(body);
}

export const congressOf = (year: number) => Math.floor((year - 1789) / 2) + 1;

/** Every roll call Congress.gov lists for one year, newest first. The API does not return them in that order. */
export async function listRollCalls(year: number, { allow404 = false } = {}) {
  const congress = congressOf(year);
  const session = year % 2 ? 1 : 2;
  const calls: { roll: number; url: string }[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = `house-vote/${congress}/${session}?limit=${PAGE_SIZE}&offset=${offset}`;
    const data = await congressApi(page, { allow404 });
    if (data === null) break;
    if (!Array.isArray(data.houseRollCallVotes)) {
      throw codedError("NO_VOTE_LIST", "Congress.gov did not return a vote list");
    }
    for (const v of data.houseRollCallVotes) calls.push({ roll: Number(v.rollCallNumber), url: v.sourceDataURL });
    if (!data.pagination?.next) break;
  }
  return calls.sort((a, b) => b.roll - a.roll);
}
