/** `summaries.content` is plain text. This file writes it and reads it back for display. */

export const OFFICIAL_SOURCE = "Congressional Research Service";

export type SummaryParts = {
  short: string;
  overview: string;
  keyPoints: string[];
  whoItAffects: string;
  /** For official summaries: the bill stage described. */
  officialStage?: string;
};

export type ParsedSummary = {
  short: string;
  paragraphs: string[];
  keyPoints: string[];
  whoItAffects: string;
  officialStage: string | null;
};

const PROVISIONS = "Main provisions:\n";
const AFFECTS = "Who it affects:\n";
const STAGE = "Bill stage: ";

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export function formatSummary(parts: SummaryParts): string {
  const blocks = [oneLine(parts.short), ...parts.overview.split(/\n+/).map(oneLine)];
  if (parts.keyPoints.length) blocks.push(PROVISIONS + parts.keyPoints.map((point) => `- ${oneLine(point)}`).join("\n"));
  if (parts.whoItAffects) blocks.push(AFFECTS + oneLine(parts.whoItAffects));
  if (parts.officialStage) blocks.push(STAGE + oneLine(parts.officialStage));
  return blocks.filter(Boolean).join("\n\n");
}

export function parseSummary(content: string): ParsedSummary {
  const [short, ...blocks] = content.split("\n\n");
  const summary: ParsedSummary = { short, paragraphs: [], keyPoints: [], whoItAffects: "", officialStage: null };
  for (const block of blocks) {
    if (block.startsWith(PROVISIONS)) {
      summary.keyPoints = block.slice(PROVISIONS.length).split("\n").map((line) => line.replace(/^- /, ""));
    } else if (block.startsWith(AFFECTS)) summary.whoItAffects = block.slice(AFFECTS.length);
    else if (block.startsWith(STAGE)) summary.officialStage = block.slice(STAGE.length);
    else summary.paragraphs.push(block);
  }
  return summary;
}
