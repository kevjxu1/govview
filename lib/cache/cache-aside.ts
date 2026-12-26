import type { ByteLruCache } from "./byte-lru.ts";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const decode = <T>(bytes: Uint8Array) => JSON.parse(decoder.decode(bytes)) as T;

/**
 * Cache-aside loading: answer from the store, or load, store and answer.
 * Values are kept as JSON bytes, so every caller gets its own copy.
 */
export class CacheAside {
  readonly #store: ByteLruCache;
  #loading = new Map<string, Promise<Uint8Array | null>>();

  constructor(store: ByteLruCache) {
    this.#store = store;
  }

  /** Callers that miss at the same time share one load. Failures and "not found" (null) are not stored. */
  async getOrLoad<T>(key: string, load: () => Promise<T | null>): Promise<T | null> {
    const hit = this.#store.get(key);
    if (hit) return decode<T>(hit);

    let pending = this.#loading.get(key);
    if (!pending) {
      pending = load()
        .then((value) => {
          if (value === null) return null;
          const bytes = encoder.encode(JSON.stringify(value));
          this.#store.set(key, bytes);
          return bytes;
        })
        .finally(() => this.#loading.delete(key));
      this.#loading.set(key, pending);
    }
    const bytes = await pending;
    return bytes && decode<T>(bytes);
  }
}
