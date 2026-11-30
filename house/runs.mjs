// The longest runs (Stage 21, TT-3), worked out from pi's session files alone: for every
// conversation in Sessions/, each run (his message and everything done for it) with its time, its
// tool calls and the models that answered, by the same rule the chat uses for "the time it took"
// (page/conversation.js runSpans / runFacts). Runs it started itself (woke) are left out: the
// scorecard is what he asked for (his choice, 24 Nov). A deep research run or a plan's go is one
// run, its time from his message to the last thing it did.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { branch, readEntries, summary } from "./sessions.mjs";
import { runFacts, runSpans } from "../page/conversation.js";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.log("[runs]", ...a);

const stamp = (f) => {
  try {
    const st = statSync(f);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return "-";
  }
};
const readLines = (f) => {
  try {
    return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
};

// A plan's go names its file; the plan's own title says what it was for.
function planTitle(home, path) {
  try {
    const head = readFileSync(join(home, path.replace(/^~\//, "")), "utf8").match(/^#\s*Plan:\s*(.+)$/m);
    // pi sometimes escapes the quotes in a title (\"): shown as plain quotes
    return head ? head[1].replace(/\\"/g, '"').trim() : null;
  } catch {
    return null;
  }
}

// The runs of one conversation file, timed ones only.
export function runsOfFile(file, { desktop } = {}) {
  const msgs = branch(readEntries(file))
    .filter((e) => e.type === "message")
    .map((e) => ({ ...e.message, at: e.timestamp }));
  const name = file.split("/").pop();
  const inner = readLines(join(file, "..", "inner", name));
  const out = [];
  for (const s of runSpans(msgs)) {
    if (s.ms == null) continue;
    const f = runFacts(msgs, s, inner);
    if (f.woke) continue;
    const go = f.asked.match(/^go: plan: (\S+plan\.md)/);
    if (go && desktop) {
      const t = planTitle(desktop, go[1]);
      if (t) f.asked = `Go on the plan: ${t}`;
    }
    out.push({ file, ...f });
  }
  return out;
}

// Every file's runs are kept while the file (and its inner calls) are unchanged. Files that are new
// or changed are read one at a time between the house's other work (a first reading of every
// conversation took seconds, and the house must not stall for it, SP17); until then the answer
// says it is still reading. A file being written by the run going now waits for that run's end.
const kept = new Map(); // file -> { key, runs }
let reading = null;
function readSoon(todo, opts) {
  if (reading) return;
  reading = setImmediate(function next() {
    const job = todo.shift();
    if (!job) return void (reading = null);
    const t0 = Date.now();
    kept.set(job.file, { key: job.key, runs: runsOfFile(job.file, opts) });
    debug("read", job.file.split("/").pop(), `${Date.now() - t0} ms`);
    reading = setImmediate(next);
  });
}
export function longestRuns(dir, { n = 5, busy = null, desktop } = {}) {
  let names = [];
  try {
    names = readdirSync(dir).filter((x) => x.endsWith(".jsonl"));
  } catch {}
  const all = [];
  const todo = [];
  for (const name of names) {
    const file = join(dir, name);
    const key = `${stamp(file)}|${stamp(join(dir, "inner", name))}`;
    const hit = kept.get(file);
    if (!hit || (hit.key !== key && file !== busy)) todo.push({ file, key });
    if (hit) all.push(...hit.runs);
  }
  if (todo.length) readSoon(todo, { desktop });
  all.sort((a, b) => b.ms - a.ms);
  // still reading: conversations not read even once yet (a changed one keeps its last answer)
  return { reading: todo.filter((j) => !kept.has(j.file)).length, runs: all.slice(0, n).map((r) => ({ ...r, title: summary(r.file).title })) };
}

// For tests: read everything now.
export function longestRunsNow(dir, opts = {}) {
  for (const name of readdirSync(dir).filter((x) => x.endsWith(".jsonl"))) kept.delete(join(dir, name));
  const files = readdirSync(dir).filter((x) => x.endsWith(".jsonl"));
  for (const name of files) {
    const file = join(dir, name);
    kept.set(file, { key: `${stamp(file)}|${stamp(join(dir, "inner", name))}`, runs: runsOfFile(file, opts) });
  }
  return longestRuns(dir, opts);
}
