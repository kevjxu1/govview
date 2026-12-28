/** Decides which roll calls to download, picking up after the last one fetched successfully. */
import { advanceFetchState, getFetchState, hasRollCall, latestSaved, saveRollCall } from "./db.ts";
import type { Position } from "./db.ts";
import { listRollCalls, parseRollCall } from "./house.ts";
import { fetchText } from "./http.ts";
import { codedError, errorCode, serverLog } from "./log.ts";

/** How many roll calls a new database starts with. Later runs take everything newer, with no limit. */
export const FIRST_LOAD = 20;
/** How many of the latest saved roll calls are downloaded again to pick up corrections. */
export const RECHECK = 10;
/** This many failures in a row looks like an outage, so the rest waits for the next run. */
const MAX_FAILURES_IN_A_ROW = 5;

const idOf = ({ year, roll }: Position) => `${year}-house-${roll}`;
export const clerkUrl = ({ year, roll }: Position) =>
  `https://clerk.house.gov/evs/${year}/roll${String(roll).padStart(3, "0")}.xml`;

// A new year can be missing from the list in early January. At other times "not found" means something broke.
const list = (year: number, now: Date) => listRollCalls(year, { allow404: now.getMonth() === 0 });

/** Downloads, checks and saves one roll call. Returns false for votes without yes/no results. */
async function fetchAndSave(position: Position, url = clerkUrl(position)): Promise<boolean> {
  const rollCall = parseRollCall((await fetchText(url))!, position.year);
  if (rollCall) await saveRollCall(rollCall);
  return Boolean(rollCall);
}

async function startingPosition(now: Date): Promise<Position> {
  const [newest] = await latestSaved(1);
  if (newest) return newest;
  const found: Position[] = [];
  for (const year of [now.getFullYear(), now.getFullYear() - 1]) {
    found.push(...(await list(year, now)).map(({ roll }) => ({ year, roll })));
    if (found.length >= FIRST_LOAD) break;
  }
  const oldest = found[Math.min(found.length, FIRST_LOAD) - 1];
  if (!oldest) throw codedError("NO_HOUSE_VOTES", "No House votes found.");
  return { year: oldest.year, roll: oldest.roll - 1 };
}

export async function fetchRollCalls(now = new Date()) {
  const errors: string[] = [];
  const saved = new Set<string>();
  let added = 0;
  let unbroken = true;
  let failures = 0;
  const giveUp = () => failures >= MAX_FAILURES_IN_A_ROW;
  const attempt = async (step: "fetch" | "recheck", position: Position, work: () => Promise<void>) => {
    try {
      await work();
      failures = 0;
      return true;
    } catch (error) {
      failures++;
      errors.push(`${position.year} roll ${position.roll}: ${(error as Error).message}`);
      const { year, roll } = position;
      serverLog()?.error({ code: errorCode(error), year, roll, step }, "roll call failed");
      return false;
    }
  };

  const start = (await getFetchState()) ?? (await startingPosition(now));
  await advanceFetchState(start);

  for (let year = start.year; year <= now.getFullYear() && !giveUp(); year++) {
    const urls = new Map((await list(year, now)).map(({ roll, url }) => [roll, url]));
    const last = Math.max(0, ...urls.keys());
    for (let roll = year === start.year ? start.roll + 1 : 1; roll <= last && !giveUp(); roll++) {
      const position = { year, roll };
      const ok = await attempt("fetch", position, async () => {
        // Anything saved beyond a held position is already done.
        if (!(await hasRollCall(position)) && (await fetchAndSave(position, urls.get(roll)))) {
          saved.add(idOf(position));
          added++;
        }
      });
      // A failure holds the position, so the next run starts again from there.
      unbroken &&= ok;
      if (unbroken) await advanceFetchState(position);
    }
  }
  const incomplete = errors.length > 0;

  for (const position of await latestSaved(RECHECK)) {
    if (giveUp()) break;
    if (saved.has(idOf(position))) continue;
    await attempt("recheck", position, async () => {
      if (await fetchAndSave(position)) saved.add(idOf(position));
    });
  }
  if (giveUp()) {
    errors.push(`Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row; the next refresh will retry.`);
    serverLog()?.error({ code: "TOO_MANY_FAILURES", step: "fetch" }, "refresh stopped early");
  }

  return { ids: [...saved], added, incomplete, errors };
}
