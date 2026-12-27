import { ByteLruCache } from "./cache/byte-lru.ts";
import { CacheAside } from "./cache/cache-aside.ts";
import { getMeta, getRollCall, listPage } from "./db.ts";
import type { Page, StoredRollCall } from "./db.ts";
import type { MemberVote } from "./house.ts";
import { encodeCursor } from "./pagination.ts";
import type { Cursor, Sort } from "./pagination.ts";

const TTL_MS = 60_000;
const DEFAULT_CACHE_MB = 1024;

/** Everything the website reads, served through the cache. The refresh job reads the database directly. */
export class RollCallReader {
  readonly #cache: CacheAside;

  constructor(cache: CacheAside) {
    this.#cache = cache;
  }

  async list(sort: Sort, limit: number, after?: Cursor): Promise<Page> {
    const key = `list:${sort}:${limit}:${after ? encodeCursor(sort, after) : ""}`;
    return (await this.#cache.getOrLoad(key, () => listPage(sort, limit, after)))!;
  }

  detail(id: string): Promise<{ rollCall: StoredRollCall; members: MemberVote[] } | null> {
    return this.#cache.getOrLoad(`roll:${id}`, () => getRollCall(id));
  }

  /** When the data was last refreshed, and whether that refresh was incomplete. */
  async status(): Promise<{ updated: string | null; failed: boolean }> {
    return (await this.#cache.getOrLoad("status", async () => ({
      updated: await getMeta("last_refresh"),
      failed: Boolean(await getMeta("last_error")),
    })))!;
  }
}

// Shared through globalThis because Next.js loads separate copies of this file for pages and API routes.
const shared = globalThis as { govviewReader?: RollCallReader };

export function reader(): RollCallReader {
  const maxBytes = Number(process.env.CACHE_MAX_MB || DEFAULT_CACHE_MB) * 1024 * 1024;
  shared.govviewReader ??= new RollCallReader(new CacheAside(new ByteLruCache({ maxBytes, ttlMs: TTL_MS })));
  return shared.govviewReader;
}
