import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { EhClient } from "../src/client.js";
import type { GallerySummary, SearchOptions } from "../src/types.js";

const summary = (gid: number): GallerySummary => ({
  gid,
  token: gid.toString(16).padStart(10, "0"),
  url: `https://e-hentai.org/g/${gid}/${gid.toString(16).padStart(10, "0")}/`,
  title: `Gallery ${gid}`,
  category: "Doujinshi",
  uploader: null,
  posted: null,
  pages: 10,
  rating: 4,
  tags: [],
  thumbnailUrl: null,
});

type BatchSearchOptions = SearchOptions & { maxPages?: number };
type BatchSearchResult = {
  galleries: GallerySummary[];
  inputCount: number;
  pagesScanned: number;
  resultCount: number;
  errorCount: 0;
  preservedOrder: true;
  truncated: boolean;
  next: string | null;
};

describe("multi-page gallery search", () => {
  it("rejects an already visited resume cursor on the final budgeted page", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    vi.spyOn(client, "search")
      .mockResolvedValueOnce({ galleries: [summary(1)], prev: null, next: "second" })
      .mockResolvedValueOnce({ galleries: [summary(2)], prev: null, next: "first" });

    await expect(client.searchBatch({ next: "first", maxPages: 2 })).rejects.toMatchObject({
      code: "PARSE_ERROR", stage: "search-pagination", retryable: false, site: "e-hentai",
    });
  });

  it("shares equivalent searches but fetches distinct pages separately", async () => {
    const html = readFileSync(new URL("./fixtures/search.html", import.meta.url), "utf8");
    const fetchMock = vi.fn(async () => new Response(html));
    const client = new EhClient({ fetch: fetchMock as typeof fetch, searchIntervalMs: 0 });
    const [first, same] = await Promise.all([
      client.search({ query: "map", hasTorrent: true }),
      client.searchBatch({ hasTorrent: true, query: "map", site: "e-hentai", maxPages: 1 }),
    ]);

    expect(same.galleries).toEqual(first.galleries);
    expect(same.next).toBe("4121000");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await client.search({ query: "map", hasTorrent: true, next: "4121000" });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("follows cursors, deduplicates galleries, and returns a resume cursor", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    const search = vi.spyOn(client, "search")
      .mockResolvedValueOnce({ galleries: [summary(1), summary(2)], prev: null, next: "cursor-2" })
      .mockResolvedValueOnce({ galleries: [summary(2), summary(3)], prev: "cursor-1", next: "cursor-3" });
    const searchBatch = (client as unknown as {
      searchBatch(options: BatchSearchOptions): Promise<BatchSearchResult>;
    }).searchBatch.bind(client);

    const result = await searchBatch({ site: "exhentai", query: "test", maxPages: 2 });

    expect(search).toHaveBeenNthCalledWith(1, { site: "exhentai", query: "test" });
    expect(search).toHaveBeenNthCalledWith(2, { site: "exhentai", query: "test", next: "cursor-2" });
    expect(result).toEqual({
      galleries: [summary(1), summary(2), summary(3)],
      inputCount: 3,
      pagesScanned: 2,
      resultCount: 3,
      errorCount: 0,
      preservedOrder: true,
      truncated: true,
      next: "cursor-3",
    });
  });
});
