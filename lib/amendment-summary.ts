/** The summary for a roll call on an amendment: the change it would make to the bill. */
import { billBefore, findAmendment, fromRecord, fromReport } from "./amendment.ts";
import type { BillText, Sources } from "./amendment.ts";
import { billPage, billRef } from "./bill.ts";
import { getSummary, saveSummary } from "./db.ts";
import type { ListedRollCall, SummaryState } from "./db.ts";
import { aiConfig, amendmentKey, isReadInParts, summarizeAmendment } from "./summarize.ts";
import { formatSummary } from "./summary-text.ts";

// The text of a recent amendment may still be on its way, so it is retried rather than summarized from less.
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;

export const NO_BILL_NOTE =
  "The bill text this amendment changes could not be matched, so this summary describes the amendment on its own.";
export const NO_TEXT_NOTE =
  "The amendment's full text was not found, so this summary is based on its official description.";

type Gathered = { state: SummaryState; text?: string; bill?: BillText | null; fullText?: boolean };

/** The amendment's text and the bill before it, or the reason there is nothing to summarize yet. */
export async function gatherAmendment(rollCall: ListedRollCall, sources: Sources, now = new Date()): Promise<Gathered> {
  const measure = billRef(rollCall.legisNum, rollCall.congress);
  const state: SummaryState = {
    status: "none",
    note: null,
    key: null,
    sourceUrl: measure && billPage(measure),
    versionLabel: null,
  };
  const recent = now.getTime() - Date.parse(rollCall.votedAt) < RECENT_MS;
  const missing = (waiting: string, never: string) => ({
    state: { ...state, status: recent ? "pending" : "none", note: recent ? waiting : never } as SummaryState,
  });

  const amendment = await findAmendment(rollCall);
  if (!amendment) {
    return missing(
      "Congress.gov has not published this amendment's details yet.",
      "Congress.gov has no details for this amendment.",
    );
  }
  state.sourceUrl = amendment.pageUrl;

  const record = await fromRecord(sources, amendment);
  const found = record.amendment ?? (await fromReport(sources, amendment));
  if (!found && (recent || !amendment.description)) {
    return missing("The amendment's text has not been published yet.", "The amendment's text was not found.");
  }
  const description = amendment.description ? `Official description: ${amendment.description}` : "";
  const text = [description, found && `Amendment text:\n${found.text}`].filter(Boolean).join("\n\n");
  const bill = await billBefore(
    sources,
    amendment,
    rollCall.votedAt,
    found?.text ?? amendment.description,
    record.billText,
  );
  return {
    state: {
      ...state,
      sourceUrl: found?.url ?? amendment.pageUrl,
      versionLabel: found
        ? `the amendment's text in the ${record.amendment ? "Congressional Record" : "committee report"}`
        : "the amendment's official description",
    },
    text,
    bill,
    fullText: Boolean(found),
  };
}

export async function amendmentState(
  rollCall: ListedRollCall,
  sources: Sources,
  now = new Date(),
): Promise<SummaryState> {
  const gathered = await gatherAmendment(rollCall, sources, now);
  const { state, text, fullText } = gathered;
  if (!text) return state;
  const config = aiConfig();
  if (!config) return { ...state, status: "pending", note: "No AI model is configured." };

  let bill = gathered.bill ?? null;
  const summaryFor = async () => {
    const key = amendmentKey(config.deployment, text, bill?.text ?? null);
    if (!(await getSummary(key))) {
      const content = formatSummary(await summarizeAmendment(rollCall.title, text, bill?.text ?? null, { fullText }));
      await saveSummary(key, { content, sourceUrl: state.sourceUrl, generatedBy: config.deployment });
    }
    return key;
  };
  let key: string;
  try {
    try {
      key = await summaryFor();
    } catch (error) {
      // Something elsewhere in the bill can trip the filter, so try the amendment by itself.
      if ((error as { code?: string }).code !== "content_filter" || !bill) throw error;
      bill = null;
      key = await summaryFor();
    }
  } catch (error) {
    if ((error as { code?: string }).code !== "content_filter") throw error;
    return { ...state, note: "The AI service's content filter declined to summarize this amendment." };
  }

  const notes = [
    fullText ? null : NO_TEXT_NOTE,
    bill ? null : NO_BILL_NOTE,
    bill && isReadInParts(bill.text)
      ? "This is a very long bill, read in parts, so details are more likely to be missed or overstated."
      : null,
  ];
  return {
    ...state,
    key,
    status: "ready",
    note: notes.filter(Boolean).join(" ") || null,
    versionLabel: bill ? `${state.versionLabel}, read with ${bill.label}` : state.versionLabel,
  };
}
