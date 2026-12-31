import { describe, expect, it, vi } from "vitest";
import { AsyncTtlCache } from "../src/cache.js";

describe("AsyncTtlCache", () => {
  it("deduplicates concurrent work and reuses successful values until expiry", async () => {
    let now = 1_000;
    let resolve!: (value: string) => void;
    const loader = vi.fn(() => new Promise<string>((done) => { resolve = done; }));
    const cache = new AsyncTtlCache({ now: () => now });

    const first = cache.getOrLoad("key", 100, loader);
    const second = cache.getOrLoad("key", 100, loader);
    expect(loader).toHaveBeenCalledTimes(1);
    resolve("value");
    await expect(Promise.all([first, second])).resolves.toEqual(["value", "value"]);
    await expect(cache.getOrLoad("key", 100, loader)).resolves.toBe("value");
    expect(loader).toHaveBeenCalledTimes(1);

    now = 1_101;
    const expired = cache.getOrLoad("key", 100, async () => "new");
    await expect(expired).resolves.toBe("new");
  });

  it("does not cache rejected work", async () => {
    const cache = new AsyncTtlCache();
    await expect(cache.getOrLoad("key", 100, async () => { throw new Error("fail"); })).rejects.toThrow("fail");
    await expect(cache.getOrLoad("key", 100, async () => "recovered")).resolves.toBe("recovered");
  });
});

it("sweeps expired keys on insertion before evicting a live entry", async () => {
  let now = 0;
  const cache = new AsyncTtlCache({ now: () => now }, 2);
  const load = (key: string, ttl = 100) => cache.getOrLoad(key, ttl, async () => key);
  await load("live");
  await load("short", 1);
  now = 2;
  await load("new");
  expect(await cache.getOrLoad("live", 100, async () => "reloaded")).toBe("live");
  await load("other");
  expect(await cache.getOrLoad("new", 100, async () => "reloaded")).toBe("reloaded");
});

it("shares pending work under eviction pressure and bounds completed entries", async () => {
  const cache = new AsyncTtlCache({ now: () => 0 }, 1);
  let finish!: (value: string) => void;
  const pending = cache.getOrLoad("a", 100, () => new Promise<string>(resolve => { finish = resolve; }));
  await cache.getOrLoad("b", 100, async () => "b");
  const second = cache.getOrLoad("a", 100, async () => "unexpected");
  finish("a");
  expect(await Promise.all([pending, second])).toEqual(["a", "a"]);
  expect(await cache.getOrLoad("b", 100, async () => "new")).toBe("new");
});
