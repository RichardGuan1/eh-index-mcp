import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";
import { EhClient } from "../src/client.js";
import { createServer } from "../src/server.js";
import { selectTools } from "../src/server/toolsets.js";

const closeables: Array<{ close(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(closeables.splice(0).map(item => item.close()));
});

async function connect(env: Record<string, string>) {
  const server = createServer(new EhClient(), selectTools(env));
  const client = new Client({ name: "toolsets-test", version: "1" });
  closeables.push(client, server);
  const [local, remote] = InMemoryTransport.createLinkedPair();
  await server.connect(remote);
  await client.connect(local);
  return client;
}

async function names(client: Client) {
  return (await client.listTools()).tools.map(t => t.name).sort();
}

describe("MCP tool selection", () => {
  it("exposes only the two tag tools and keeps their prompt usable without search", async () => {
    const client = await connect({ EH_TOOLSETS: "tags" });
    expect(await names(client)).toEqual(["eh_lookup_tag_definition", "eh_search_translated_tags"]);
    expect((await client.listPrompts()).prompts.map(p => p.name)).toEqual(["eh_tag_research"]);
    const prompt = await client.getPrompt({ name: "eh_tag_research", arguments: { term: "Star Map", goal: "translate" } });
    expect(JSON.stringify(prompt)).not.toMatch(/eh_build_search_query|eh_search_galleries/);
  });

  it("composes default with account and leaves out pages and torrents", async () => {
    const client = await connect({ EH_TOOLSETS: " default, account, account " });
    const tools = await names(client);
    expect(tools).toHaveLength(24);
    expect(tools).toEqual(expect.arrayContaining(["eh_get_popular", "eh_search_watched", "eh_check_access",
      "eh_find_latest_gallery_version", "eh_search_translated_tags", "eh_get_archive_options"]));
    expect(tools).not.toContain("eh_get_torrents");
    expect(tools).not.toContain("eh_resolve_gallery");
  });

  it("combines individual tools and sets, with exclusions taking priority even over explicit tools", async () => {
    const client = await connect({
      EH_TOOLSETS: "tags, torrents",
      EH_TOOLS: "eh_lookup_tag_definition, eh_build_search_query,eh_build_search_query",
      EH_EXCLUDE_TOOLS: "eh_lookup_tag_definition",
    });
    expect(await names(client)).toEqual(["eh_build_search_query", "eh_get_torrents", "eh_search_translated_tags"]);
    const result = await client.callTool({ name: "eh_build_search_query", arguments: { title: "Atlas" } });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ result: { query: expect.stringContaining("Atlas") } });
  });

  it("selects individual tools alone without activating unrelated prompts", async () => {
    const client = await connect({ EH_TOOLS: "eh_get_search_capabilities" });
    expect(await names(client)).toEqual(["eh_get_search_capabilities"]);
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
  });

  it("blocks direct calls to an excluded offline tool even when the client knows its name", async () => {
    const client = await connect({ EH_EXCLUDE_TOOLS: "eh_get_search_capabilities" });
    await expect(client.callTool({ name: "eh_get_search_capabilities", arguments: {} })).rejects.toThrow(/not found|unknown tool/i);
    expect(await names(client)).toHaveLength(29);
  });

  it("does not advertise references to unavailable tools in descriptions or research prompts", async () => {
    const client = await connect({ EH_TOOLSETS: "default" });
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(18);
    expect(tools.map(t => t.name)).not.toContain("eh_search_watched");
    const prompt = await client.getPrompt({ name: "eh_gallery_research", arguments: { query: "Atlas", goal: "compare" } });
    expect(JSON.stringify([tools, prompt])).not.toContain("eh_get_torrents");
  });

  it("only advertises the page tools and respects exclusions from all", async () => {
    const pages = await connect({ EH_TOOLSETS: "pages" });
    const all = await connect({ EH_TOOLSETS: "all", EH_EXCLUDE_TOOLS: "eh_search_watched" });
    expect(await names(pages)).toEqual(["eh_get_all_gallery_pages", "eh_get_gallery_pages", "eh_get_image_page",
      "eh_resolve_gallery", "eh_resolve_gallery_batch"]);
    expect(await names(all)).toHaveLength(29);
    expect(await names(all)).not.toContain("eh_search_watched");
  });

  it("can hide tools requiring account cookies while keeping access diagnostics", async () => {
    const client = await connect({ EH_TOOLSETS: "account", EH_HIDE_UNAUTHENTICATED_TOOLS: "1", EH_MEMBER_ID: "test" });
    expect(await names(client)).toEqual(["eh_check_access"]);
  });

  it("allows account tools with both identity settings but never restores exclusions", async () => {
    const client = await connect({
      EH_TOOLSETS: "account", EH_EXCLUDE_TOOLS: "eh_search_watched",
      EH_HIDE_UNAUTHENTICATED_TOOLS: "1", EH_MEMBER_ID: "test", EH_PASS_HASH: "example",
    });
    expect(await names(client)).toEqual(["eh_check_access", "eh_get_archive_options",
      "eh_get_favorite_categories", "eh_get_favorite_detail", "eh_search_favorites"]);
  });

  it("does not override an empty selection when account tools are unavailable", () => {
    expect(() => selectTools({
      EH_TOOLS: "eh_search_watched", EH_HIDE_UNAUTHENTICATED_TOOLS: "1",
    })).toThrow(/no tools/i);
  });

  it("rejects malformed credential filtering flags", () => {
    expect(() => selectTools({ EH_HIDE_UNAUTHENTICATED_TOOLS: "yes" }))
      .toThrow("EH_HIDE_UNAUTHENTICATED_TOOLS");
  });

  it.each([
    ["EH_TOOLSETS", "tags,typo"], ["EH_TOOLSETS", "constructor"], ["EH_TOOLS", "eh_unknown"],
    ["EH_EXCLUDE_TOOLS", "eh_unknown"], ["EH_TOOLSETS", ", ,"],
  ])("rejects invalid %s selection %s at startup", (key, value) => {
    expect(() => selectTools({ [key]: value })).toThrow(key);
  });

  it("never falls back to all if exclusions remove the entire selection", () => {
    expect(() => selectTools({
      EH_TOOLS: "eh_get_popular", EH_EXCLUDE_TOOLS: "eh_get_popular",
    })).toThrow(/no tools/i);
  });
});

it("enforces the translation tool's input limits when rendering its prompt", async () => {
  const client = await connect({ EH_TOOLSETS: "tags" });
  const render = (term: string) => client.getPrompt({ name: "eh_tag_research", arguments: { term, goal: "translate" } });
  expect((await render("a".repeat(100))).messages).toHaveLength(1);
  for (const term of ["a".repeat(101), "", "a\nb"]) {
    await expect(render(term)).rejects.toThrow(/invalid|argument|validation/i);
  }
});
