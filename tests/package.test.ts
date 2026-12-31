import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const packageJson = JSON.parse(read("package.json"));
const readmes = [read("README.md"), read("README.zh-CN.md")];

describe("package layout", () => {
  it("declares the CLI entry point and public package metadata", () => {
    expect(packageJson.name).toBe("eh-index-mcp");
    expect(packageJson.bin).toEqual({ "eh-index-mcp": "dist/index.js" });
    expect(packageJson.engines.node).toBe(">=20.19.0");
    expect(packageJson.author).toBe("Richard Guan");
    expect(packageJson.repository).toEqual({
      type: "git",
      url: "git+https://github.com/RichardGuan1/eh-index-mcp.git",
    });
    expect(packageJson.homepage).toBe("https://github.com/RichardGuan1/eh-index-mcp#readme");
    expect(packageJson.bugs).toEqual({ url: "https://github.com/RichardGuan1/eh-index-mcp/issues" });
    expect(packageJson.publishConfig).toEqual({ access: "public" });
    expect(packageJson.scripts["smoke:auth"]).toBe("npm run build && node scripts/auth-smoke.mjs");
    expect(packageJson.files).not.toContain("scripts");
    expect(packageJson.keywords).toEqual(expect.arrayContaining([
      "mcp",
      "model-context-protocol",
      "e-hentai",
      "exhentai",
      "read-only",
    ]));
    const license = read("LICENSE");
    expect(license).toContain("Copyright (c) 2026 Richard Guan");
  });

  it("keeps public repository documentation free of machine-local paths and proxy endpoints", () => {
    for (const readme of readmes) {
      expect(readme).not.toMatch(/\b[A-Za-z]:[\\/]/);
      expect(readme).not.toMatch(/\/(?:home|Users)\/[^<\s/]+/);
      expect(readme).not.toContain(["127.0.0.1", "7897"].join(":"));
    }
  });

  it("keeps npm, runtime, lockfile, and MCP Registry metadata aligned", () => {
    const lockfile = JSON.parse(read("package-lock.json"));
    const manifest = JSON.parse(read("server.json"));
    const glama = JSON.parse(read("glama.json"));
    expect(VERSION).toBe("0.4.0");
    expect(glama.version).toBe(VERSION);
    expect(lockfile.packages[""].engines).toEqual(packageJson.engines);
    expect(packageJson.version).toBe(VERSION);
    expect(packageJson.mcpName).toBe("io.github.RichardGuan1/eh-index-mcp");
    expect(lockfile.version).toBe(VERSION);
    expect(lockfile.packages[""].version).toBe(VERSION);
    expect(manifest.name).toBe(packageJson.mcpName);
    expect(manifest.version).toBe(VERSION);
    expect(manifest.packages).toEqual([expect.objectContaining({
      registryType: "npm",
      identifier: "eh-index-mcp",
      version: VERSION,
      transport: { type: "stdio" },
    })]);
    const variables = manifest.packages[0].environmentVariables;
    for (const name of ["EH_TOOLSETS", "EH_TOOLS", "EH_EXCLUDE_TOOLS", "EH_HIDE_UNAUTHENTICATED_TOOLS"]) {
      expect(variables).toContainEqual(expect.objectContaining({ name, isRequired: false, format: "string" }));
      for (const readme of readmes) expect(readme).toContain(name);
    }
    expect(readmes[0]).toContain("30 read-only tools");
    expect(readmes[1]).toContain("30 个只读工具");
    for (const readme of readmes) {
      expect(readme).toContain("eh_search_watched");
      expect(readme).toContain("eh_search_galleries_batch");
    }
  });
});
