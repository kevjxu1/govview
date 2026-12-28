import { createSources } from "./amendment.ts";
import { amendmentState } from "./amendment-summary.ts";
import {
  billPage,
  billRef,
  billStatusUrl,
  billText,
  editsUnseenWording,
  neededBase,
  officialSummary,
  parseVersions,
  pickVersion,
  readableUrl,
  textNote,
  versionCaveat,
  withBaseText,
} from "./bill.ts";
import { getRollCall, getSummary, pendingIds, saveSummary, setMeta, setSummaryState } from "./db.ts";
import type { ListedRollCall, SummaryState } from "./db.ts";
import { fetchText } from "./http.ts";
import { errorCode, serverLog } from "./log.ts";
import { refreshMembers } from "./members.ts";
import { fetchRollCalls } from "./resume.ts";
import { PARTIAL_NOTE } from "./schema.ts";
import { aiConfig, EDITS_ONLY, isLongText, isPartialText, summarize, summaryKey } from "./summarize.ts";
import { formatSummary, OFFICIAL_SOURCE } from "./summary-text.ts";

export async function summaryState(rollCall: ListedRollCall): Promise<SummaryState> {
  const bill = billRef(rollCall.legisNum, rollCall.congress);
  const state: SummaryState = {
    status: "none",
    note: "This vote is not tied to a bill or resolution.",
    key: null,
    sourceUrl: bill && billPage(bill),
    versionLabel: null,
  };
  if (!bill) return state;

  const status = await fetchText(billStatusUrl(bill), { allow404: true });
  const versions = status ? parseVersions(status) : [];
  const version = pickVersion(versions, rollCall.votedAt, rollCall.question);
  if (!status || !version) return { ...state, status: "pending", note: "The bill text has not been published yet." };

  state.sourceUrl = readableUrl(version);
  state.versionLabel = version.date ? `${version.type}, ${version.date.slice(0, 10)}` : version.type;

  const config = aiConfig();
  if (!config) return { ...state, status: "pending", note: "No AI model is configured." };

  let text = billText((await fetchText(version.xmlUrl))!);
  let warning = textNote(text);
  const needed = neededBase(bill, version, text);
  if (needed) {
    const base = versions.find((v) => v.type === needed.base);
    if (!base) {
      return { ...state, status: "pending", note: `The ${needed.passedBy}-passed text needed to read these changes is missing.` };
    }
    text = withBaseText(needed, billText((await fetchText(base.xmlUrl))!), text);
    state.versionLabel += `, read together with the ${needed.passedBy}-passed bill`;
    warning =
      `This vote was on the ${needed.changedBy}'s changes. The summary describes the ${needed.passedBy} bill ` +
      "with those changes, which may not all have been applied exactly.";
  }
  const guidance = editsUnseenWording(text) ? EDITS_ONLY : "";
  const key = summaryKey(config.deployment, guidance + text);

  let generatedBy = (await getSummary(key))?.generatedBy;
  if (!generatedBy) {
    const source = { sourceUrl: state.sourceUrl };
    try {
      const content = formatSummary(await summarize(rollCall.title, text, guidance));
      generatedBy = config.deployment;
      await saveSummary(key, { ...source, content, generatedBy });
    } catch (error) {
      if ((error as { code?: string }).code !== "content_filter") throw error;
      const official = officialSummary(status, rollCall.votedAt);
      if (!official) {
        return {
          ...state,
          status: "pending",
          note: "The AI service's content filter declined to summarize this text, and there is no official summary yet.",
        };
      }
      const { stage, ...parts } = official;
      const content = formatSummary({ ...parts, keyPoints: [], whoItAffects: "", officialStage: stage });
      generatedBy = OFFICIAL_SOURCE;
      await saveSummary(key, { ...source, content, generatedBy });
    }
  }
  const caveat = versionCaveat(bill, version, rollCall.question, rollCall.result);
  const official = generatedBy === OFFICIAL_SOURCE;
  const declined = official
    ? "The AI service's content filter declined to summarize this text, so this is the official summary."
    : null;
  const long =
    !official && isLongText(text)
      ? "This is a very long bill, summarized section by section, so details are more likely to be missed or overstated."
      : null;
  const partial = !official && isPartialText(text) ? PARTIAL_NOTE : null;
  return {
    ...state,
    key,
    status: caveat ? "provisional" : "ready",
    note: [declined, warning, long, partial, caveat].filter(Boolean).join(" ") || null,
  };
}

async function run(log: (message: string) => void, now: Date) {
  const fetched = await fetchRollCalls(now).catch(async (error) => {
    await setMeta("last_error", new Date().toISOString());
    throw error;
  });
  await setMeta("last_error", fetched.incomplete ? new Date().toISOString() : "");

  const { added, errors } = fetched;
  // Names and photos are extras, so a failure here neither holds up the summaries nor counts against the votes.
  await refreshMembers().catch((error) => {
    log(`Representatives could not be refreshed: ${(error as Error).message}`);
    serverLog()?.error({ code: errorCode(error), step: "members" }, "representative refresh failed");
  });
  const ids = new Set([...fetched.ids, ...(await pendingIds())]);
  const found = await Promise.all([...ids].map((id) => getRollCall(id)));
  // Newest first, so readers see recent summaries soonest when catching up.
  // Queued ones belong to a backfill that is under way.
  const stored = found
    .map((result) => result!.rollCall)
    .filter((rollCall) => rollCall.status !== "queued")
    .sort((a, b) => b.year - a.year || b.roll - a.roll);
  const sources = createSources();
  for (const rollCall of stored) {
    try {
      const state = rollCall.isAmendment
        ? await amendmentState(rollCall, sources, now)
        : await summaryState(rollCall);
      await setSummaryState(rollCall.id, state);
      const { year, roll, legisNum } = rollCall;
      log(`Roll ${roll} ${legisNum}: ${state.status}${state.versionLabel ? ` (${state.versionLabel})` : ""}`);
      serverLog()?.info({ year, roll, step: "summarize", status: state.status }, "summary checked");
    } catch (error) {
      // An earlier good summary is left in place; otherwise it stays "pending" until the next refresh.
      const { year, roll } = rollCall;
      errors.push(`Roll ${roll}: ${(error as Error).message}`);
      serverLog()?.error({ code: errorCode(error), year, roll, step: "summarize" }, "summary failed");
      if (!rollCall.summary) {
        await setSummaryState(rollCall.id, {
          status: "pending",
          note: "The summary could not be created. It will be retried at the next refresh.",
          key: null,
          sourceUrl: null,
          versionLabel: null,
        });
      }
    }
  }
  await setMeta("last_refresh", new Date().toISOString());
  return { added, checked: stored.length, errors };
}

let running: ReturnType<typeof run> | undefined;

/** `log` receives progress for command-line use; the server relies on its log files. */
export function refresh(log: (message: string) => void = () => {}, now = new Date()) {
  running ??= run(log, now).finally(() => (running = undefined));
  return running;
}
