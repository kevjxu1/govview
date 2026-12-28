import { ByteLruCache } from "./cache/byte-lru.ts";
import { CacheAside } from "./cache/cache-aside.ts";
import { getMember, getMeta, getRollCall, listMembers, listPage, savedCongresses } from "./db.ts";
import type { Member, Page, Scope, StoredRollCall, Term } from "./db.ts";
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

  async list(sort: Sort, limit: number, after?: Cursor, scope: Scope = {}): Promise<Page> {
    const { congress = "", member = "", filter = "all" } = scope;
    const position = after ? encodeCursor(sort, after) : "";
    const key = `list:${congress}:${member}:${filter}:${sort}:${limit}:${position}`;
    return (await this.#cache.getOrLoad(key, () => listPage(sort, limit, after, scope)))!;
  }

  detail(id: string): Promise<{ rollCall: StoredRollCall; members: MemberVote[] } | null> {
    return this.#cache.getOrLoad(`roll:${id}`, () => getRollCall(id));
  }

  /** The Congresses that have saved votes, newest first. */
  async congresses(): Promise<number[]> {
    return (await this.#cache.getOrLoad("congresses", savedCongresses))!;
  }

  async members(congress?: number): Promise<Member[]> {
    return (await this.#cache.getOrLoad(`members:${congress ?? ""}`, () => listMembers(congress)))!;
  }

  member(id: string): Promise<(Member & { terms: Term[] }) | null> {
    return this.#cache.getOrLoad(`member:${id}`, () => getMember(id));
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
