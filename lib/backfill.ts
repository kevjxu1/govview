/**
 * Loads every roll call of one Congress and summarizes it, once. Safe to stop and run again: saved roll
 * calls are not downloaded twice and finished summaries are not paid for twice.
 */
import { createSources } from "./amendment.ts";
import type { Sources } from "./amendment.ts";
import { amendmentState, gatherAmendment } from "./amendment-summary.ts";
import {
  addToMeta,
  getMeta,
  getRollCall,
  hasRollCall,
  queuedIds,
  saveRollCall,
  setMeta,
  setSummaryState,
} from "./db.ts";
import type { ListedRollCall } from "./db.ts";
import { listRollCalls, parseRollCall } from "./house.ts";
import { fetchText } from "./http.ts";
import { codedError, errorCode } from "./log.ts";
import { summaryState } from "./refresh.ts";
import { clerkUrl } from "./resume.ts";
import { aiConfig, trackUsage } from "./summarize.ts";
import type { Usage } from "./summarize.ts";

// US dollars for a million tokens of gpt-4.1-mini (global standard).
const PRICES = { input: 0.4, cached: 0.1, output: 1.6 };
const MAX_DOLLARS = 25;
/** Amendments are summarized only if at least this share have both the amendment's text and the bill's. */
const MIN_BOTH_TEXTS = 0.7;
const ATTEMPTS = 3;
const MAX_FAILURES_IN_A_ROW = 10;

export const cost = ({ input, cached, output }: Usage) =>
  ((input - cached) * PRICES.input + cached * PRICES.cached + output * PRICES.output) / 1_000_000;

const SPENT = "backfill_spent";
const CHECKED = "backfill_amendment_check";
const PROGRESS = "backfill_progress";

export type BackfillResult = {
  saved: number;
  summarized: number;
  failed: string[];
  /** Why it ended with work left over. */
  stopped: "spending" | "amendment-texts" | null;
  spent: number;
};

type Options = {
  congress?: number;
  maxDollars?: number;
  log?: (message: string) => void;
  sources?: Sources;
  /** Milliseconds to wait before the second attempt; the third waits twice as long. */
  retryDelay?: number;
};

export async function backfill({
  congress = 119,
  maxDollars = MAX_DOLLARS,
  log = console.log,
  sources = createSources(),
  retryDelay = 5_000,
}: Options = {}): Promise<BackfillResult> {
  if (!aiConfig()) throw codedError("NO_AI_MODEL", "Set AZURE_OPENAI_ENDPOINT and AZURE_OPENAI_DEPLOYMENT.");
  const result: BackfillResult = { saved: 0, summarized: 0, failed: [], stopped: null, spent: 0 };
  result.spent = Number((await getMeta(SPENT)) ?? 0);

  let unsaved = 0;
  trackUsage((usage) => (unsaved += cost(usage)));
  const recordSpending = async () => {
    if (!unsaved) return;
    const amount = unsaved;
    unsaved = 0;
    result.spent = await addToMeta(SPENT, amount);
  };

  let failuresInARow = 0;
  const attempt = async (what: string, work: () => Promise<void>) => {
    for (let tries = 1; ; tries++) {
      try {
        await work();
        failuresInARow = 0;
        return true;
      } catch (error) {
        if (tries < ATTEMPTS) {
          await new Promise((resolve) => setTimeout(resolve, tries * retryDelay));
          continue;
        }
        result.failed.push(what);
        // Only the code: messages can hold request details.
        log(`${what} failed: ${errorCode(error)}`);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) {
          throw codedError("TOO_MANY_FAILURES", `Stopped after ${MAX_FAILURES_IN_A_ROW} failures in a row.`);
        }
        return false;
      }
    }
  };

  const progress = async (phase: string, done: number, total: number) => {
    const state = { phase, done, total, failed: result.failed.length, spent: result.spent, stopped: result.stopped };
    await setMeta(PROGRESS, JSON.stringify({ ...state, at: new Date().toISOString() }));
    log(`${phase}: ${done}/${total}, $${result.spent.toFixed(2)} spent`);
  };

  try {
    await saveAll(congress, result, attempt, progress);

    const found = await Promise.all((await queuedIds(congress)).map(async (id) => (await getRollCall(id))!.rollCall));
    const bills = found.filter((rollCall) => !rollCall.isAmendment);
    // Votes on the same bill run together, so the model can reuse its cache of the bill.
    const amendments = found
      .filter((rollCall) => rollCall.isAmendment)
      .sort((a, b) => a.legisNum.localeCompare(b.legisNum) || a.year - b.year || a.roll - b.roll);

    const summarizeAll = async (
      phase: string,
      rollCalls: ListedRollCall[],
      state: (rollCall: ListedRollCall) => ReturnType<typeof summaryState>,
    ) => {
      for (const [i, rollCall] of rollCalls.entries()) {
        if (result.spent >= maxDollars) {
          result.stopped = "spending";
          await progress(phase, i, rollCalls.length);
          return;
        }
        const done = await attempt(`${rollCall.year} roll ${rollCall.roll}`, async () => {
          try {
            await setSummaryState(rollCall.id, await state(rollCall));
          } finally {
            await recordSpending();
          }
        });
        if (done) result.summarized++;
        if ((i + 1) % 10 === 0 || i + 1 === rollCalls.length) await progress(phase, i + 1, rollCalls.length);
      }
    };

    await summarizeAll("bills", bills, summaryState);
    if (result.stopped || !amendments.length) return result;
    if (result.spent >= maxDollars) {
      result.stopped = "spending";
      await progress("amendments", 0, amendments.length);
      return result;
    }

    if ((await getMeta(CHECKED)) !== "passed") {
      let both = 0;
      for (const rollCall of amendments) {
        try {
          const gathered = await gatherAmendment(rollCall, sources);
          if (gathered.fullText && gathered.bill) both++;
        } catch (error) {
          log(`${rollCall.year} roll ${rollCall.roll} check failed: ${errorCode(error)}`);
        }
      }
      log(`Both texts found for ${both} of ${amendments.length} amendments.`);
      if (both < amendments.length * MIN_BOTH_TEXTS) {
        result.stopped = "amendment-texts";
        await setMeta(CHECKED, `failed: ${both} of ${amendments.length}`);
        await progress("amendments", 0, amendments.length);
        return result;
      }
      await setMeta(CHECKED, "passed");
    }

    await summarizeAll("amendments", amendments, (rollCall) => amendmentState(rollCall, sources));
    return result;
  } finally {
    await recordSpending();
    trackUsage(undefined);
  }
}

/** Saves every roll call that isn't saved yet, marked so the website's refresh leaves it alone. */
async function saveAll(
  congress: number,
  result: BackfillResult,
  attempt: (what: string, work: () => Promise<void>) => Promise<boolean>,
  progress: (phase: string, done: number, total: number) => Promise<void>,
): Promise<void> {
  const firstYear = 1789 + (congress - 1) * 2;
  for (const year of [firstYear, firstYear + 1]) {
    const calls = (await listRollCalls(year)).reverse();
    for (const [i, { roll, url }] of calls.entries()) {
      const position = { year, roll };
      await attempt(`${year} roll ${roll}`, async () => {
        if (await hasRollCall(position)) return;
        const rollCall = parseRollCall((await fetchText(url ?? clerkUrl(position)))!, year);
        if (!rollCall) return;
        await saveRollCall(rollCall, "queued");
        result.saved++;
      });
      if ((i + 1) % 100 === 0 || i + 1 === calls.length) await progress(`saving ${year}`, i + 1, calls.length);
    }
  }
}
