// Sets one requirement's status in docs/requirements.json without reformatting the file (one
// requirement per line), then rebuilds docs/requirements.html.
// Run: node tools/mark.mjs HS-1 done
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const file = join(root, "docs/requirements.json");
const [id, status] = process.argv.slice(2);
if (!id || !["todo", "doing", "done", "dropped"].includes(status)) {
  console.error("usage: node tools/mark.mjs <ID> todo|doing|done|dropped");
  process.exit(2);
}
const lines = readFileSync(file, "utf8").split("\n");
const at = lines.findIndex((l) => l.includes(`{ "id": "${id}",`));
if (at < 0) throw new Error(`no requirement ${id}`);
let line = lines[at].replace(/ "status": "[a-z]+",/, "");
line = line.replace(`{ "id": "${id}",`, `{ "id": "${id}", "status": "${status}",`);
lines[at] = line;
writeFileSync(file, lines.join("\n"));
JSON.parse(readFileSync(file, "utf8"));
execFileSync(process.execPath, [join(root, "tools/requirements-page.mjs")], { stdio: "inherit" });
