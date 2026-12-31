import { connectMcp } from "./mcp-client.js";
import { describe, expect, it, vi } from "vitest";
import { EhClient } from "../src/client.js";

const summary = (gid: number) => ({
  gid,
  site: "e-hentai" as const,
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

describe("gallery work search workflow", () => {
  it("follows search cursors and deduplicates galleries before metadata lookup", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    const search = vi.spyOn(client, "search")
      .mockResolvedValueOnce({ galleries: [summary(1), summary(2)], prev: null, next: "cursor-2" })
      .mockResolvedValueOnce({ galleries: [summary(2), summary(3)], prev: "cursor-1", next: "cursor-3" });
    const metadata = vi.spyOn(client, "getGalleryMetadataBatch").mockImplementation(async (refs) => ({
      galleries: refs.map((ref) => ({
        ...ref,
        title: `Work ${ref.gid}`,
        tags: [`group:creator-${ref.gid}`],
      })),
      inputCount: refs.length,
      successCount: refs.length,
      errorCount: 0,
      preservedOrder: true,
    }));

    const result = await client.searchGalleryWorks({ query: "test", maxPages: 2 });

    expect(search).toHaveBeenNthCalledWith(1, { query: "test", site: "e-hentai" });
    expect(search).toHaveBeenNthCalledWith(2, { query: "test", site: "e-hentai", next: "cursor-2" });
    expect(metadata).toHaveBeenCalledWith([
      { gid: 1, token: "0000000001" },
      { gid: 2, token: "0000000002" },
      { gid: 3, token: "0000000003" },
    ], "e-hentai");
    expect(result).toMatchObject({
      pagesScanned: 2,
      searchedGalleryCount: 4,
      duplicateCount: 1, metadataErrorCount: 0, untitledCount: 0, partial: false, omissions: [],
      galleryCount: 3,
      uniqueWorkCount: 3,
      truncated: true,
      next: "cursor-3",
    });
  });

  it("stops at the last page and reports a complete scan", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    const search = vi.spyOn(client, "search").mockResolvedValue({ galleries: [summary(1)], prev: null, next: null });
    vi.spyOn(client, "getGalleryMetadataBatch").mockResolvedValue({
      galleries: [{ gid: 1, token: "0000000001", title: "Work 1", tags: ["group:creator"] }],
      inputCount: 1,
      successCount: 1,
      errorCount: 0,
      preservedOrder: true,
    });

    const result = await client.searchGalleryWorks({ query: "test", maxPages: 5 });

    expect(search).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ pagesScanned: 1, truncated: false, next: null });
  });

  it("rejects page budgets outside the supported range before searching", async () => {
    const client = new EhClient({ fetch: vi.fn() as typeof fetch });
    const search = vi.spyOn(client, "search");

    await expect(client.searchGalleryWorks({ query: "test", maxPages: 11 })).rejects.toThrow("1 to 10");
    expect(search).not.toHaveBeenCalled();
  });
});

describe("work search completeness over MCP", () => {
  const run = async (ids: number[], compact = false) => {
    const backend = new EhClient({ fetch: async (_url, init) => {
      const { gidlist } = JSON.parse(String(init?.body)) as { gidlist: [number, string][] };
      return Response.json({ gmetadata: gidlist.reverse().map(([gid, token]) => {
        if (gid === 2) return { gid, error: "private upstream text" };
        return { gid, token, title: gid === 3 ? "  " : "Atlas", tags: ["artist:Star"] };
      }) });
    } });
    vi.spyOn(backend, "search").mockResolvedValue({
      galleries: ids.map(summary),
      prev: null, next: ids.length ? "cursor-2" : null,
    });
    const client = await connectMcp(backend);
    return client.callTool({ name: "eh_search_gallery_works", arguments: { site: "e-hentai", maxPages: 1, compact } });
  };

  it("distinguishes duplicate hits, failed lookups and untitled uploads in both output modes", async () => {
    const full = await run([1, 1, 2, 3]);
    const compact = await run([1, 1, 2, 3], true);
    for (const response of [full, compact]) {
      expect(response.isError).not.toBe(true);
      expect(response.structuredContent).toMatchObject({ result: {
        searchedGalleryCount: 4, galleryCount: 1, duplicateCount: 1, metadataErrorCount: 1,
        untitledCount: 1, partial: true, truncated: true, next: "cursor-2",
        omissions: [
          { site: "e-hentai", gid: 2, token: "0000000002", reason: "metadata_error" },
          { site: "e-hentai", gid: 3, token: "0000000003", reason: "missing_title" },
        ],
        series: [{ works: [{ groupingBasis: "standalone", preferredGallery: { gid: 1 },
          variants: [{ site: "e-hentai", gid: 1, token: "0000000001", languages: [] }] }] }],
      } });
      expect(JSON.stringify(response)).not.toContain("private upstream text");
      expect(response.content).toEqual([{ type: "text", text: JSON.stringify(response.structuredContent) }]);
    }
    expect(JSON.stringify(full.structuredContent)).toContain("groupingExplanation");
    expect(JSON.stringify(compact.structuredContent)).not.toContain("groupingExplanation");
  });

  it.each([[2, "UPSTREAM_ERROR"], [3, "PARSE_ERROR"]] as const)("reports unusable matches for gid %i", async (gid, code) => {
    const response = await run([gid]);
    expect(response.isError).toBe(true);
    expect(response.structuredContent).toMatchObject({ error: { code, stage: "work-metadata", site: "e-hentai" } });
    expect(JSON.stringify(response)).not.toContain("private upstream text");
  });

  it("keeps genuine empty searches successful", async () => {
    const response = await run([]);
    expect(response.structuredContent).toMatchObject({ result: {
      searchedGalleryCount: 0, galleryCount: 0, partial: false, omissions: [], series: [],
    } });
  });
});
