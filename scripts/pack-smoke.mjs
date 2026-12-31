import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/client/stdio";

const root = process.cwd();
const work = await mkdtemp(join(tmpdir(), "eh-index-mcp-pack-"));
const inherited = getDefaultEnvironment();
const expectedVersion = JSON.parse(await readFile(join(root, "package.json"), "utf8")).version;
const npmCli = process.env.npm_execpath;
if (!npmCli) throw new Error("npm_execpath is unavailable; run this script through npm run pack:smoke");
const runNpm = (args, options) => execFileSync(process.execPath, [npmCli, ...args], options);
let client;

try {
  const packed = JSON.parse(runNpm(["pack", "--json", "--pack-destination", work], {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }));
  const packInfo = Array.isArray(packed) ? packed[0] : packed["eh-index-mcp"];
  if (!packInfo?.filename) throw new Error("npm pack did not return an archive filename");
  const archive = join(work, packInfo.filename);
  runNpm(["install", "--ignore-scripts", "--no-package-lock", archive], {
    cwd: work,
    env: { ...process.env, npm_config_loglevel: "error", npm_config_allow_scripts: "" },
    stdio: "pipe",
  });

  const packageJson = JSON.parse(await readFile(join(work, "node_modules", "eh-index-mcp", "package.json"), "utf8"));
  if (packageJson.version !== expectedVersion) {
    throw new Error(`Packed package version was ${packageJson.version}; expected ${expectedVersion}`);
  }

  // Consumer installs ignore root overrides. The parser must be self-contained.
  const installed = JSON.parse(runNpm(["query", "*"], { cwd: work, encoding: "utf8" }));
  const dist = join(work, "node_modules", "eh-index-mcp", "dist");
  const notices = await readFile(join(dist, "html-licenses.txt"), "utf8");
  const lock = JSON.parse(await readFile(join(root, "package-lock.json"), "utf8"));
  for (const name of ["cheerio", "css-what", "domutils-v4", "parse5"]) {
    const expected = lock.packages[`node_modules/${name}`];
    const id = expected.name ?? name;
    if (installed.some((pkg) => pkg.name === id) || !notices.includes(`${id}@${expected.version}\n`)) {
      throw new Error(`Expected bundled ${id}@${expected.version} without a second runtime copy`);
    }
  }
  if (installed.some((pkg) => pkg.name === "undici")) throw new Error("Unexpected HTTP dependency in parser");
  const { parseGalleryList } = await import(pathToFileURL(join(dist, "parsers.js")).href);
  const sample = parseGalleryList(await readFile(join(root, "tests", "fixtures", "search.html"), "utf8"));
  if (sample.galleries[0]?.title !== "Sample & Title" || sample.next !== "4121000") {
    throw new Error("Installed gallery parser failed the offline search fixture");
  }

  const launch = {
    command: process.execPath,
    args: [join(work, "node_modules", "eh-index-mcp", packageJson.bin["eh-index-mcp"])],
    cwd: work,
    env: { ...inherited, EH_MEMBER_ID: "", EH_PASS_HASH: "", EH_IGNEOUS: "" },
    stderr: "pipe",
  };
  const invalid = spawnSync(launch.command, launch.args, {
    cwd: launch.cwd,
    env: { ...launch.env, EH_TOOLSETS: "tags,invalid_placeholder" },
    encoding: "utf8",
    timeout: 5000,
  });
  if (!invalid.status || invalid.stdout || !invalid.stderr.includes("EH_TOOLSETS") || invalid.stderr.includes("invalid_placeholder")) {
    throw new Error("Expected invalid toolsets to fail before stdio startup with a redacted diagnostic");
  }
  const transport = new StdioClientTransport(launch);
  client = new Client({ name: "eh-index-mcp-pack-smoke", version: "1.0.0" });
  await client.connect(transport);
  if (client.getServerVersion()?.version !== expectedVersion) throw new Error("Unexpected stdio server version");
  const tools = await client.listTools();
  if (tools.tools.length !== 30) throw new Error(`Packed server exposed ${tools.tools.length} tools`);
  if (!tools.tools.every((tool) => tool.annotations?.readOnlyHint === true
    && tool.annotations.destructiveHint === false
    && tool.annotations.idempotentHint === true
    && tool.outputSchema)) {
    throw new Error("Packed server exposed an invalid read-only tool contract");
  }
  for (const name of ["eh_search_galleries", "eh_search_galleries_batch", "eh_search_gallery_works"]) {
    const tool = tools.tools.find(item => item.name === name);
    if (tool?.inputSchema.properties?.compact?.type !== "boolean") {
      throw new Error(`Missing compact option on ${name}`);
    }
  }
  const workFields = tools.tools.find(item => item.name === "eh_search_gallery_works")
    ?.outputSchema?.properties?.result?.required;
  if (!["duplicateCount", "partial", "metadataErrorCount", "untitledCount", "omissions"].every(field => workFields?.includes(field))) {
    throw new Error("Missing work search completeness fields");
  }
  const prompts = await client.listPrompts();
  if (prompts.prompts.length !== 4) throw new Error("Expected four read-only prompts");
  if (!prompts.prompts.some((prompt) => prompt.name === "eh_gallery_research")) {
    throw new Error("Packed server did not advertise the gallery research prompt");
  }
  const renderedPrompt = await client.getPrompt({
    name: "eh_gallery_research",
    arguments: { site: "exhentai", query: "language:chinese$", goal: "find matching galleries" },
  });
  const promptText = renderedPrompt.messages[0]?.content?.type === "text"
    ? renderedPrompt.messages[0].content.text
    : "";
  if (!promptText.includes("eh_search_galleries") || !promptText.includes("exhentai")) {
    throw new Error("Packed server rendered an invalid gallery research prompt");
  }

  const promptCases = [
    ["eh_gallery_compare", "eh_compare_gallery_versions", { site: "e-hentai", before: "1:old", after: "2:new", goal: "compare" }],
    ["eh_gallery_version_audit", "eh_get_gallery_chain", { site: "e-hentai", gallery: "1:token", goal: "audit" }],
    ["eh_tag_research", "eh_search_translated_tags", { site: "e-hentai", term: "中文标签", goal: "translate" }],
  ];
  for (const [name, tool, arguments_] of promptCases) {
    const rendered = await client.getPrompt({ name, arguments: arguments_ });
    const text = rendered.messages[0]?.content?.type === "text" ? rendered.messages[0].content.text : "";
    if (!text.includes(tool)) throw new Error(`Packed server rendered an invalid ${name} prompt`);
  }

  const query = await client.callTool({
    name: "eh_build_search_query",
    arguments: { includeTags: ["language:chinese"], exactTags: true },
  });
  if (query.isError || query.structuredContent?.result?.query !== "language:chinese$") {
    throw new Error("Packed server returned an invalid structured query result");
  }

  const access = await client.callTool({
    name: "eh_get_popular",
    arguments: { site: "exhentai" },
  });
  if (
    access.isError !== true
    || access.content?.[0]?.text !== "ExHentai requires EH_MEMBER_ID, EH_PASS_HASH, and EH_IGNEOUS credentials"
    || access.structuredContent?.error?.code !== "AUTH_REQUIRED"
    || access.structuredContent?.error?.site !== "exhentai"
  ) {
    throw new Error("Packed server returned an invalid structured authentication error");
  }
  await client.close();
  client = new Client({ name: "eh-index-mcp-filtered-smoke", version: "1.0.0" });
  await client.connect(new StdioClientTransport({
    ...launch,
    env: {
      ...launch.env,
      EH_TOOLSETS: "tags,account",
      EH_TOOLS: "eh_get_search_capabilities",
      EH_EXCLUDE_TOOLS: "eh_lookup_tag_definition",
      EH_HIDE_UNAUTHENTICATED_TOOLS: "1",
    },
  }));
  const filtered = (await client.listTools()).tools.map(t => t.name).sort();
  if (filtered.join(",") !== "eh_check_access,eh_get_search_capabilities,eh_search_translated_tags") {
    throw new Error(`Unexpected filtered tools in installed package: ${filtered.join(",")}`);
  }
  const filteredPrompts = (await client.listPrompts()).prompts;
  if (filteredPrompts.length !== 1 || filteredPrompts[0]?.name !== "eh_tag_research") {
    throw new Error("Unexpected prompts in filtered package");
  }
  const capabilities = await client.callTool({ name: "eh_get_search_capabilities", arguments: {} });
  if (capabilities.structuredContent?.result?.limits?.maxQueryLength !== 200) {
    throw new Error("Enabled tool unavailable in filtered package");
  }
  console.log("pack smoke passed: 30 read-only tools, filtered stdio tools and prompts");
} finally {
  try {
    await client?.close();
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
