import { readFile, stat } from "node:fs/promises";

const root = new URL("../", import.meta.url);
const { name, bin } = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
for (const path of [bin[name], "dist/html.js", "dist/html-licenses.txt"]) {
  const file = await stat(new URL(path, root));
  if (!file.isFile() || !file.size) throw new Error(`Invalid build output: ${path}`);
}
