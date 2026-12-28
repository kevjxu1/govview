/** The two-year terms of Congress. Used by the server and the browser. */

/** A new Congress starts every odd year; the 1st began in 1789. */
export const congressOf = (year: number) => Math.floor((year - 1789) / 2) + 1;

export function currentCongress(now = new Date()): number {
  const year = now.getUTCFullYear();
  // Each one starts on January 3, so the first two days of an odd year still belong to the one before.
  const notYet = year % 2 === 1 && now.getUTCMonth() === 0 && now.getUTCDate() < 3;
  return congressOf(notYet ? year - 1 : year);
}

function ordinal(n: number): string {
  const teens = n % 100 >= 11 && n % 100 <= 13;
  return `${n}${teens ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}

/** "119th Congress (2025–2027)" */
export function congressLabel(congress: number): string {
  const start = 1789 + (congress - 1) * 2;
  return `${ordinal(congress)} Congress (${start}–${start + 2})`;
}

/** For the API: undefined means every Congress, and null means the value makes no sense. */
export function parseCongress(value: string | null): number | undefined | null {
  if (value === null || value === "all") return undefined;
  return /^[1-9]\d{0,2}$/.test(value) ? Number(value) : null;
}

/**
 * For the pages: what to show among the Congresses that have votes (newest first). Without a usable
 * request that is the current one, or else the newest. Undefined means all of them.
 */
export function chooseCongress(asked: string | undefined, loaded: number[], now = new Date()): number | undefined {
  if (asked === "all" && loaded.length > 1) return undefined;
  if (loaded.includes(Number(asked))) return Number(asked);
  const current = currentCongress(now);
  return loaded.includes(current) ? current : loaded[0];
}
