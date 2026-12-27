import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

// Cheerio's browser entry exposes the same load() without its HTTP client.
// npm ignores dependency overrides in a consumer's project.
const { metafile } = await build({
  entryPoints: ["src/html.ts"],
  outfile: "dist/html.js",
  bundle: true,
  platform: "node",
  conditions: ["browser"],
  target: "node20.19",
  format: "esm",
  metafile: true,
  sourcemap: true,
});

const output = metafile.outputs["dist/html.js"];
if (output.imports.length) throw new Error("Expected a standalone HTML parser");
const notices = new Map();
for (const input of Object.keys(output.inputs)) {
  const dir = input.match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
  if (!dir) continue;
  const { name, version } = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  const id = `${name}@${version}`;
  if (notices.has(id)) continue;
  // boolbase 1.0.0 omits the upstream ISC license file from its tarball.
  const license = id === "boolbase@1.0.0" ? "compat/html/boolbase.LICENSE" : join(dir, "LICENSE");
  notices.set(id, (await readFile(license, "utf8")).trim());
}
const text = [...notices.keys()].sort().map((id) => `${id}\n${notices.get(id)}\n`).join("\n");
await writeFile("dist/html-licenses.txt", text);
