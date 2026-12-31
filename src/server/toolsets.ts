import type { McpServer, ToolCallback } from "@modelcontextprotocol/server";
import type * as z from "zod/v4";
import type { annotations } from "./schemas.js";

// Public groups follow the catalog, independently of where handlers live.
const groups = {
  search: [
    "eh_search_galleries", "eh_search_galleries_batch", "eh_find_similar_galleries",
    "eh_search_gallery_works", "eh_search_by_hash", "eh_search_by_file",
    "eh_build_search_query", "eh_get_search_capabilities", "eh_get_popular",
  ],
  gallery: [
    "eh_get_gallery_metadata", "eh_get_gallery_metadata_batch", "eh_get_gallery_detail",
    "eh_get_gallery_comments", "eh_get_gallery_chain", "eh_find_latest_gallery_version",
    "eh_compare_gallery_versions",
  ],
  tags: ["eh_lookup_tag_definition", "eh_search_translated_tags"],
  pages: [
    "eh_get_gallery_pages", "eh_get_all_gallery_pages", "eh_get_image_page",
    "eh_resolve_gallery", "eh_resolve_gallery_batch",
  ],
  account: [
    "eh_check_access", "eh_search_watched", "eh_search_favorites",
    "eh_get_favorite_categories", "eh_get_favorite_detail", "eh_get_archive_options",
  ],
  torrents: ["eh_get_torrents"],
} as const;

type ToolName = (typeof groups)[keyof typeof groups][number];
type ToolEnvironment = Record<string, string | undefined>;
const toolsets = {
  ...groups,
  default: [...groups.search, ...groups.gallery, ...groups.tags],
  all: Object.values(groups).flat(),
};

function parseList(env: ToolEnvironment, key: string, valid: (name: string) => boolean): string[] {
  const raw = env[key];
  if (!raw) return [];
  const values = raw.split(",").map(value => value.trim());
  for (const [index, name] of values.entries()) {
    if (!valid(name)) throw new Error(`${key}: unknown or empty name at position ${index + 1}`);
  }
  return values;
}

export function selectTools(env: ToolEnvironment): ReadonlySet<string> {
  const sets = parseList(env, "EH_TOOLSETS", name => Object.hasOwn(toolsets, name));
  const known = (name: string) => toolsets.all.some(tool => tool === name);
  const tools = parseList(env, "EH_TOOLS", known);
  const excluded = parseList(env, "EH_EXCLUDE_TOOLS", known);

  // Existing clients and exclusion-only configurations start from the full catalog.
  if (!sets.length && !tools.length) sets.push("all");
  const enabled = new Set(tools);
  for (const set of sets) {
    for (const tool of toolsets[set as keyof typeof toolsets]) enabled.add(tool);
  }
  for (const tool of excluded) enabled.delete(tool);
  const hide = env.EH_HIDE_UNAUTHENTICATED_TOOLS;
  if (hide && hide !== "0" && hide !== "1") {
    throw new Error("EH_HIDE_UNAUTHENTICATED_TOOLS must be 0 or 1");
  }
  // Credential presence is only a hint. The backend still enforces access on every call.
  if (hide === "1" && (!env.EH_MEMBER_ID || !env.EH_PASS_HASH)) {
    for (const tool of groups.account) {
      if (tool !== "eh_check_access") enabled.delete(tool);
    }
  }
  if (!enabled.size) throw new Error("No tools enabled after applying tool selection and account filters");
  return enabled;
}

export function createToolRegistry(server: McpServer, enabled: ReadonlySet<string>) {
  return {
    has: (name: ToolName) => enabled.has(name),
    registerTool<Input extends z.ZodObject, Output extends z.ZodType>(
      name: ToolName,
      config: { title: string; description: string; inputSchema: Input; outputSchema: Output; annotations: typeof annotations },
      callback: ToolCallback<Input>,
    ) {
      if (enabled.has(name)) server.registerTool(name, config, callback);
    },
  };
}

export type ToolRegistry = ReturnType<typeof createToolRegistry>;
