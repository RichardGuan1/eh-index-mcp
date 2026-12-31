import { describe, expect, it, vi } from "vitest";
import { EhClient } from "../src/client.js";
import { SerialRateLimiter } from "../src/rate-limiter.js";

const noWait = () => new SerialRateLimiter(0);
const response = (value: unknown) => new Response(JSON.stringify(value));

describe("gallery version workflows", () => {
  it("compares metadata and tag changes between two versions", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      return response({ gmetadata: request.gidlist.map(([gid, token]: [number, string]) => gid === 1
        ? { gid, token, title: "Old", posted: "2025-01-01", filecount: "10", filesize: 1000, tags: ["female:a", "other:old"] }
        : { gid, token, title: "New", posted: "2026-01-01", filecount: "12", filesize: 1500, tags: ["female:a", "other:new"] }) });
    });
    const client = new EhClient({ fetch: fetchMock as typeof fetch, apiLimiter: noWait() });
    const result = await client.compareGalleryVersions(
      { gid: 1, token: "1111111111" },
      { gid: 2, token: "2222222222" },
    );
    expect(result.changes).toEqual({
      title: { before: "Old", after: "New" },
      posted: { before: "2025-01-01", after: "2026-01-01" },
      filecount: { before: 10, after: 12, delta: 2 },
      filesize: { before: 1000, after: 1500, delta: 500 },
      tagsAdded: ["other:new"],
      tagsRemoved: ["other:old"],
    });
  });

  it("compares one gallery to itself without relying on duplicate API rows", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request.gidlist).toEqual([[1, "1111111111"]]);
      return response({ gmetadata: [{
        gid: 1,
        token: "1111111111",
        title: "Same",
        posted: "2026-01-01",
        filecount: "10",
        filesize: 1000,
        tags: ["female:a"],
      }] });
    });
    const client = new EhClient({ fetch: fetchMock as typeof fetch, apiLimiter: noWait() });
    const result = await client.compareGalleryVersions(
      { gid: 1, token: "1111111111" },
      { gid: 1, token: "1111111111" },
    );
    expect(result.changes).toEqual({
      title: { before: "Same", after: "Same" },
      posted: { before: "2026-01-01", after: "2026-01-01" },
      filecount: { before: 10, after: 10, delta: 0 },
      filesize: { before: 1000, after: 1000, delta: 0 },
      tagsAdded: [],
      tagsRemoved: [],
    });
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("returns the last semantic chain entry as the latest version", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    vi.spyOn(client, "getGalleryChain").mockResolvedValue([
      { gid: 1, token: "1111111111" },
      { gid: 3, token: "3333333333" },
      { gid: 2, token: "2222222222" },
    ]);
    await expect(client.findLatestGalleryVersion({ gid: 1, token: "1111111111" })).resolves.toEqual({ gid: 2, token: "2222222222" });
  });
});

describe("gallery version chain", () => {
  it("builds a deduplicated gallery chain from API links and detail versions", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("api.php")) {
        const request = JSON.parse(String(init?.body));
        const list = request.gidlist as Array<[number, string]>;
        if (list.length === 1 && list[0]![0] === 123) return response({ gmetadata: [{ gid: 123, token: "123456789a", first_gid: "100", first_key: "aaaaaaaaaa", current_gid: "124", current_key: "bbbbbbbbbb" }] });
        return response({ gmetadata: list.map(([gid, token]) => ({ gid, token, title: `Gallery ${gid}` })) });
      }
      return new Response('<script>var gid=123;var token="123456789a";var average_rating=4;</script><div id="gn">G</div><div id="gdd"><table><tr><td>Length:</td><td>1 pages</td></tr></table></div><span id="rating_count">1</span><div id="taglist"><table></table></div><div id="gnd"><a href="https://e-hentai.org/g/124/bbbbbbbbbb/">New</a>, added 2026-01-01 00:00<br></div>');
    });
    const client = new EhClient({ fetch: fetchMock, apiIntervalMs: 0, pageIntervalMs: 0 });
    const result = await client.getGalleryChain({ gid: 123, token: "123456789a" });
    expect(result.map((entry) => entry.gid)).toEqual([100, 123, 124]);
  });

  it("keeps semantic gallery-chain order even when GIDs are not chronological", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("api.php")) {
        const request = JSON.parse(String(init?.body));
        const list = request.gidlist as Array<[number, string]>;
        if (list.length === 1 && list[0]![0] === 500) {
          return response({ gmetadata: [{ gid: 500, token: "5000000000", first_gid: "900", first_key: "9000000000", current_gid: "100", current_key: "1000000000" }] });
        }
        return response({ gmetadata: list.map(([gid, token]) => ({ gid, token })) });
      }
      return new Response('<div id="gn">G</div><div id="gdd"><table><tr><td class="gdt1">Parent:</td><td class="gdt2"><a href="https://e-hentai.org/g/800/8000000000/">800</a></td></tr></table></div><div id="taglist"><table></table></div><div id="gnd"><a href="https://e-hentai.org/g/700/7000000000/">Middle</a>, added 2026-01-01 00:00<br><a href="https://e-hentai.org/g/100/1000000000/">Current</a>, added 2026-02-01 00:00<br></div>');
    });
    const client = new EhClient({ fetch: fetchMock, apiIntervalMs: 0, pageIntervalMs: 0 });
    const result = await client.getGalleryChain({ gid: 500, token: "5000000000" });
    expect(result.map((entry) => entry.gid)).toEqual([900, 800, 500, 700, 100]);
  });

  it("reports an API error instead of returning an empty gallery chain", async () => {
    const client = new EhClient({
      fetch: vi.fn(async () => response({ gmetadata: [{ gid: 123, error: "Gallery not found" }] })),
      apiIntervalMs: 0,
    });
    await expect(client.getGalleryChain({ gid: 123, token: "123456789a" })).rejects.toThrow("Gallery not found");
  });
});

describe("gallery reference integrity", () => {
  const ref = { gid: 1, token: "1111111111" };
  const wrong = { gid: 1, token: "aaaaaaaaaa" };
  const current = { gid: 3, token: "3333333333" };
  const root = { ...ref, current_gid: "3", current_key: current.token };
  const clientFor = (fetch: typeof globalThis.fetch) =>
    new EhClient({ fetch, apiIntervalMs: 0, pageIntervalMs: 0, maxRetries: 0 });

  it.each([true, false])("never uses another token's success for a missing row (error present: %s)", async (error) => {
    const client = clientFor(async () => response({
      gmetadata: [...(error ? [{ gid: 1, error: "Invalid token" }] : []), ref],
    }));
    const result = await client.getGalleryMetadataBatch([wrong, ref, wrong]);
    expect(result).toMatchObject({
      successCount: 1, errorCount: 2,
      galleries: [{ error: expect.any(String) }, ref, { error: expect.any(String) }],
    });
    await expect(client.compareGalleryVersions(ref, wrong)).rejects.toThrow("After gallery metadata failed");
  });

  it("honors the official current token and order when newer links are newest first", async () => {
    const client = clientFor(async (_, init) => {
      if (!init?.body) return new Response('<div id="gn">Atlas</div><div id="gnd"><a href="/g/3/aaaaaaaaaa/">Current</a>, added today<br><a href="/g/2/2222222222/">Middle</a>, added yesterday</div>');
      const ids: [number, string][] = JSON.parse(String(init.body)).gidlist;
      return response({ gmetadata: ids.map(([gid, token]) => gid === 1 ? root : { gid, token }) });
    });
    expect((await client.getGalleryChain(ref)).map(entry => entry.gid)).toEqual([1, 2, 3]);
    expect(await client.findLatestGalleryVersion(ref)).toEqual(current);
  });

  it("reports a missing current gallery as a tool error", async () => {
    const client = clientFor(async (_, init) => init?.body
      ? response({ gmetadata: [root, { gid: 3, error: "Gallery not found" }] })
      : new Response('<div id="gn">Atlas</div>'));
    await expect(client.findLatestGalleryVersion(ref)).rejects.toMatchObject({ code: "NOT_FOUND", site: "e-hentai" });
  });

  it.each([
    { status: 404, code: "NOT_FOUND", retryable: false, message: "resource not found" },
    { status: 503, code: "UPSTREAM_ERROR", retryable: true, message: "service unavailable" },
  ])("preserves HTTP $status from a failed detail lookup", async ({ status, code, retryable, message }) => {
    const client = clientFor(async (_, init) => init?.body
      ? response({ gmetadata: [root] }) : new Response(null, { status }));
    await expect(client.getGalleryChain(ref)).rejects.toMatchObject({
      site: "e-hentai", stage: "http-request", status, code, retryable, message: expect.stringContaining(message),
    });
  });
});
