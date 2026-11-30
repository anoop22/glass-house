// Checks docs/requirements.json (unknown ids, duplicates, cycles) and builds docs/requirements.html
// from tools/requirements-page.html with the data inlined, so the page needs no server.
// Run: node tools/requirements-page.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const data = JSON.parse(readFileSync(join(root, "docs/requirements.json"), "utf8"));
const reqs = data.requirements;
const byId = new Map();
const problems = [];

for (const r of reqs) {
  if (byId.has(r.id)) problems.push(`duplicate id ${r.id}`);
  byId.set(r.id, r);
  r.status ??= "todo";
  if (!data.statuses.includes(r.status)) problems.push(`${r.id}: unknown status ${r.status}`);
}
for (const r of reqs) {
  for (const d of r.deps) if (!byId.has(d)) problems.push(`${r.id} depends on unknown ${d}`);
}

// Depth = longest chain of prerequisites; a cycle shows up as a node revisited while on the stack.
const depth = new Map();
const onStack = new Set();
function depthOf(id, path = []) {
  if (depth.has(id)) return depth.get(id);
  if (onStack.has(id)) {
    problems.push(`cycle: ${[...path, id].join(" -> ")}`);
    return 0;
  }
  onStack.add(id);
  const r = byId.get(id);
  const d = r.deps.filter((x) => byId.has(x)).reduce((m, x) => Math.max(m, depthOf(x, [...path, id]) + 1), 0);
  onStack.delete(id);
  depth.set(id, d);
  return d;
}
for (const r of reqs) r.depth = depthOf(r.id);

// Build order: always pick, among requirements whose prerequisites are placed, the earliest stage
// first, so the order follows the plan's stages wherever the dependencies allow.
const placed = new Set();
const order = [];
while (order.length < reqs.length && !problems.some((p) => p.startsWith("cycle"))) {
  const ready = reqs.filter((r) => !placed.has(r.id) && r.deps.every((d) => placed.has(d)));
  if (!ready.length) break;
  ready.sort((a, b) => a.stage - b.stage || a.depth - b.depth || reqs.indexOf(a) - reqs.indexOf(b));
  placed.add(ready[0].id);
  order.push(ready[0].id);
}
order.forEach((id, i) => (byId.get(id).step = i + 1));

// A prerequisite from a later stage means the plan's stage order cannot be followed as written.
const forward = [];
for (const r of reqs) {
  for (const d of r.deps) {
    const dep = byId.get(d);
    if (dep && dep.stage > r.stage) forward.push({ from: d, to: r.id });
  }
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}

const template = readFileSync(join(root, "tools/requirements-page.html"), "utf8");
const payload = JSON.stringify({ ...data, forward }).replace(/</g, "\\u003c");
writeFileSync(join(root, "docs/requirements.html"), template.replace("/*DATA*/null", payload));

console.log(
  `${reqs.length} requirements, ${reqs.reduce((n, r) => n + r.deps.length, 0)} dependencies, ` +
    `longest chain ${Math.max(...reqs.map((r) => r.depth)) + 1}, no cycles.`
);
console.log(`ready now: ${reqs.filter((r) => r.deps.length === 0).map((r) => r.id).join(", ")}`);
for (const f of forward) {
  console.log(`later-stage prerequisite: ${f.to} (stage ${byId.get(f.to).stage}) needs ${f.from} (stage ${byId.get(f.from).stage})`);
}
