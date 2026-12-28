/** Page sizes and the cursor that marks where the next page starts. Used by the server and the browser. */

export type Sort = "recent" | "contested" | "least-contested";

/** Which of one representative's votes to show. */
export type Filter = "all" | "missed" | "against";

export function parseFilter(value: string | null): Filter | null {
  if (value === null || value === "all") return "all";
  return value === "missed" || value === "against" ? value : null;
}

/** The last item of a page: its timestamp and id, plus its closeness when sorting by that. */
export type Cursor = { votedAt: string; id: string; closeness?: number };

export const PAGE_SIZE = 20;
export const MAX_LIMIT = 200;

export function parseSort(value: string | null): Sort | null {
  if (value === null || value === "recent") return "recent";
  return value === "contested" || value === "least-contested" ? value : null;
}

/** A representative's permanent official ID (Bioguide ID), or null for anything else. */
export const parseMemberId = (value: string) => (/^[A-Z]\d{6}$/.test(value) ? value : null);

/** Returns null for anything that is not a positive whole number. Larger requests are cut to the maximum. */
export function parseLimit(value: string | null): number | null {
  if (value === null) return PAGE_SIZE;
  if (!/^\d+$/.test(value) || Number(value) === 0) return null;
  return Math.min(Number(value), MAX_LIMIT);
}

export function encodeCursor(sort: Sort, { votedAt, id, closeness }: Cursor): string {
  const fields = sort === "recent" ? [sort, votedAt, id] : [sort, votedAt, id, closeness];
  return btoa(JSON.stringify(fields)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Returns null if the text is not a cursor made for this sort order. */
export function decodeCursor(sort: Sort, text: string): Cursor | null {
  if (text.length > 200) return null;
  try {
    const fields = JSON.parse(atob(text.replace(/-/g, "+").replace(/_/g, "/")));
    const [madeFor, votedAt, id, closeness] = fields;
    if (madeFor !== sort) return null;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(votedAt) || !/^\d{4}-house-\d{1,5}$/.test(id)) return null;
    if (sort === "recent") return { votedAt, id };
    return Number.isSafeInteger(closeness) && closeness >= 0 ? { votedAt, id, closeness } : null;
  } catch {
    return null;
  }
}
