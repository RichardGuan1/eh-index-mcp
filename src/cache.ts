export interface CacheClock {
  now(): number;
}

interface CacheEntry {
  expiresAt: number;
  value: unknown;
}

export class AsyncTtlCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #pending = new Map<string, Promise<unknown>>();

  constructor(
    private readonly clock: CacheClock = { now: () => Date.now() },
    private readonly capacity = 256,
  ) {}

  getOrLoad<T>(key: string, ttlMs: number, loader: () => Promise<T>): Promise<T> {
    const pending = this.#pending.get(key);
    if (pending) return pending as Promise<T>;

    const existing = this.#entries.get(key);
    if (existing) {
      this.#entries.delete(key);
      if (existing.expiresAt > this.clock.now()) {
        this.#entries.set(key, existing);
        return Promise.resolve(existing.value as T);
      }
    }

    const promise = loader().then(value => {
      // A clear during the request must not repopulate the cache.
      if (this.#pending.get(key) !== promise) return value;
      const now = this.clock.now();
      for (const [name, entry] of this.#entries) {
        if (entry.expiresAt <= now) this.#entries.delete(name);
      }
      this.#entries.set(key, { value, expiresAt: now + ttlMs });
      if (this.#entries.size > this.capacity) this.#entries.delete(this.#entries.keys().next().value!);
      return value;
    }).finally(() => {
      if (this.#pending.get(key) === promise) this.#pending.delete(key);
    });
    this.#pending.set(key, promise);
    return promise;
  }

  clear(): void {
    this.#entries.clear();
    this.#pending.clear();
  }
}
