import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import { EhClient } from "../src/client.js";

const jsonResponse = (body: unknown) => Response.json(body, {
  headers: { "content-type": "text/html" },
});

describe("gallery client", () => {
  it("searches by an exact SHA-1 hash", async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      expect(new URL(String(url)).searchParams.get("f_shash")).toBe("a".repeat(40));
      return new Response('<html><p>No hits found</p></html>');
    });
    const client = new EhClient({ fetch: fetchMock, searchIntervalMs: 0 });
    await expect(client.searchByHash("a".repeat(40))).resolves.toEqual({ galleries: [], prev: null, next: null });
  });

  it("preserves the ExHentai host in popular relative gallery links", async () => {
    const html = '<table class="itg"><tr><td class="gl3c glname"><a href="/g/7/123456789a/"><div class="glink">Popular</div></a></td></tr></table>';
    const client = new EhClient({
      cookies: { memberId: "42", passHash: "valid", igneous: "valid" },
      fetch: vi.fn(async () => new Response(html)),
      pageIntervalMs: 0,
    });

    await expect(client.popular("exhentai")).resolves.toMatchObject({
      galleries: [expect.objectContaining({ url: "https://exhentai.org/g/7/123456789a/" })],
    });
  });

  it("fetches gallery details and torrent records", async () => {
    const detail = await readFile(new URL("./fixtures/gallery-detail.html", import.meta.url), "utf8");
    const torrents = await readFile(new URL("./fixtures/torrents.html", import.meta.url), "utf8");
    const fetchMock = vi.fn(async (url: string | URL | Request) => new Response(String(url).includes("gallerytorrents") ? torrents : detail));
    const client = new EhClient({ fetch: fetchMock, pageIntervalMs: 0 });
    const ref = { gid: 123, token: "123456789a" };
    await expect(client.getGalleryDetail(ref)).resolves.toEqual(expect.objectContaining({ gallery: expect.objectContaining({ gid: 123 }) }));
    await expect(client.getTorrents(ref)).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ id: 99 })]));
  });
});

describe("gallery metadata", () => {
  it("rejects more than 25 gallery metadata entries", async () => {
    const client = new EhClient({ fetch: vi.fn() });
    const entries = Array.from({ length: 26 }, (_, i) => ({ gid: i + 1, token: "123456789a" }));
    await expect(client.getGalleryMetadata(entries)).rejects.toThrow("at most 25");
  });

  it("preserves duplicate and per-entry error metadata when the API deduplicates rows", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request.gidlist).toEqual([[1, "123456789a"], [2, "123456789a"]]);
      return jsonResponse({ gmetadata: [
        { gid: 1, token: "123456789a" },
        { gid: 2, error: "Key missing" },
      ] });
    });
    const client = new EhClient({ fetch: fetchMock, apiIntervalMs: 0 });
    const refs = [{ gid: 1, token: "123456789a" }, { gid: 2, token: "123456789a" }, { gid: 1, token: "123456789a" }];
    const result = await client.getGalleryMetadataBatch(refs);
    expect(result).toMatchObject({
      galleries: [
        { gid: 1, token: "123456789a" },
        { gid: 2, error: "Key missing" },
        { gid: 1, token: "123456789a" },
      ],
      inputCount: 3,
      successCount: 2,
      errorCount: 1,
      preservedOrder: true,
    });
  });

  it("batches metadata in groups of 25 and preserves result order", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      expect(request.gidlist.length).toBeLessThanOrEqual(25);
      return jsonResponse({ gmetadata: request.gidlist.map(([gid, token]: [number, string]) => ({ gid, token })) });
    });
    const client = new EhClient({ fetch: fetchMock, apiIntervalMs: 0 });
    const refs = Array.from({ length: 52 }, (_, i) => ({ gid: i + 1, token: "123456789a" }));
    const result = await client.getGalleryMetadataBatch(refs);
    expect(result.galleries.map((item) => item.gid)).toEqual(refs.map((item) => item.gid));
    expect(result).toMatchObject({ inputCount: 52, successCount: 52, errorCount: 0, preservedOrder: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("restores input order when the metadata API reorders unique rows", async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body));
      return jsonResponse({
        gmetadata: [...request.gidlist].reverse().map(([gid, token]: [number, string]) => ({ gid, token })),
      });
    });
    const client = new EhClient({ fetch: fetchMock, apiIntervalMs: 0 });
    const result = await client.getGalleryMetadata([
      { gid: 1, token: "1111111111" },
      { gid: 2, token: "2222222222" },
    ]);

    expect(result.map((item) => item.gid)).toEqual([1, 2]);
  });

  it.each([
    { longCacheTtlMs: undefined, requests: 1 },
    { longCacheTtlMs: 0, requests: 2 },
  ])("makes $requests requests for repeated metadata lookups with TTL $longCacheTtlMs", async ({ longCacheTtlMs, requests }) => {
    const refs = [{ gid: 1, token: "123456789a" }];
    const fetch = vi.fn(async () => jsonResponse({ gmetadata: refs }));
    const client = new EhClient({ fetch, apiIntervalMs: 0, longCacheTtlMs });
    await expect(client.getGalleryMetadata(refs)).resolves.toEqual(refs);
    await expect(client.getGalleryMetadata(refs)).resolves.toEqual(refs);
    expect(fetch).toHaveBeenCalledTimes(requests);
  });
});
