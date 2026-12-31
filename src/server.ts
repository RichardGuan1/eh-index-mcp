import { McpServer } from "@modelcontextprotocol/server";
import type { EhBackend } from "./server/backend.js";
import { VERSION } from "./version.js";
import { createToolRegistry, selectTools } from "./server/toolsets.js";
import { registerPrompts } from "./server/prompts.js";
import { registerSearchTools } from "./server/tools/search.js";
import { registerGalleryTools } from "./server/tools/gallery.js";
import { registerVersionTools } from "./server/tools/versions.js";
import { registerPageTools } from "./server/tools/pages.js";
import { registerAccountTools } from "./server/tools/account.js";

export function createServer(backend: EhBackend, enabled = selectTools({})): McpServer {
  const server = new McpServer({ name: "eh-index-mcp", version: VERSION });

  const tools = createToolRegistry(server, enabled);
  registerSearchTools(tools, backend);
  registerGalleryTools(tools, backend);
  registerVersionTools(tools, backend);
  registerPageTools(tools, backend);
  registerAccountTools(tools, backend);
  registerPrompts(server, enabled);

  return server;
}
