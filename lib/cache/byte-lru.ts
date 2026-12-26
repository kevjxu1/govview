export type ByteLruOptions = {
  maxBytes: number;
  ttlMs: number;
  now?: () => number;
};

type Entry = { value: Uint8Array; expires: number };

/** Allowance for the memory an entry takes besides its key and value. */
const ENTRY_OVERHEAD = 200;

/**
 * Holds byte values for a fixed time, within a memory budget. When full, the least recently used entry goes first.
 * Storage only: it knows nothing about where values come from.
 */
export class ByteLruCache {
  // A Map remembers insertion order, so re-inserting on use keeps the least recently used entry first.
  #entries = new Map<string, Entry>();
  #bytes = 0;
  #sweptAt: number;
  readonly #maxBytes: number;
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor({ maxBytes, ttlMs, now = Date.now }: ByteLruOptions) {
    this.#maxBytes = maxBytes;
    this.#ttlMs = ttlMs;
    this.#now = now;
    this.#sweptAt = now();
  }

  get bytes(): number {
    return this.#bytes;
  }

  get size(): number {
    return this.#entries.size;
  }

  get(key: string): Uint8Array | undefined {
    const entry = this.#entries.get(key);
    if (!entry) return undefined;
    if (entry.expires <= this.#now()) {
      this.delete(key);
      return undefined;
    }
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return entry.value;
  }

  /** A value too large for the whole budget is not stored. */
  set(key: string, value: Uint8Array): void {
    this.delete(key);
    this.#sweepExpired();
    const cost = costOf(key, value);
    if (cost > this.#maxBytes) return;
    for (const oldest of this.#entries.keys()) {
      if (this.#bytes + cost <= this.#maxBytes) break;
      this.delete(oldest);
    }
    this.#entries.set(key, { value, expires: this.#now() + this.#ttlMs });
    this.#bytes += cost;
  }

  delete(key: string): void {
    const entry = this.#entries.get(key);
    if (!entry) return;
    this.#entries.delete(key);
    this.#bytes -= costOf(key, entry.value);
  }

  clear(): void {
    this.#entries.clear();
    this.#bytes = 0;
  }

  // Expired entries that are never asked for again would otherwise stay until the budget fills.
  #sweepExpired(): void {
    const now = this.#now();
    if (now - this.#sweptAt < this.#ttlMs) return;
    this.#sweptAt = now;
    for (const [key, entry] of this.#entries) {
      if (entry.expires <= now) this.delete(key);
    }
  }
}

const costOf = (key: string, value: Uint8Array) => key.length * 2 + value.byteLength + ENTRY_OVERHEAD;
