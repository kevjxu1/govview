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

export function latestRoll(indexHtml: string): number {
  const rolls = [...indexHtml.matchAll(/rollnumber=(\d+)/gi)].map((m) => Number(m[1]));
  return rolls.length ? Math.max(...rolls) : 0;
}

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

export async function fetchLatestVotes(count: number, now = new Date()) {
  const votes: Vote[] = [];
  const errors: string[] = [];
  for (const year of [now.getFullYear(), now.getFullYear() - 1]) {
    const index = await fetchText(`https://clerk.house.gov/evslegacy/${year}/index.asp`, { allow404: true });
    for (let roll = latestRoll(index ?? ""); roll > 0 && votes.length < count; roll--) {
      try {
        const url = `https://clerk.house.gov/evs/${year}/roll${String(roll).padStart(3, "0")}.xml`;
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
