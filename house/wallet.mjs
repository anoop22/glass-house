// The wallet (DREAM 7.1): what every run cost, and a daily allowance per plan that the house
// itself enforces. Anoop's biggest fear is a surprise bill, so the numbers come from pi's own
// records and the stop is in code, never a request to the model.
//
//   Wallet/ledger.csv      one line per run per plan and model, rebuilt from the session files
//                          (and the house's own model calls that keep no session), never edited
//   Wallet/allowance.md    the daily allowance per plan, in dollars, a plain file he can change
//   Wallet/other-runs.jsonl  model calls made outside a conversation (the nightly pass, the memory
//                          check), appended as they happen; pi keeps no session file for those
//   Wallet/specialist-runs.jsonl  runs of the coding apps pi hands work to (house/specialists.mjs),
//                          one line each, on that app's plan (claude, chatgpt, google): tokens as
//                          the app reported them, cost only where it reports one (Claude Code's
//                          figure is what the run would cost at API prices; on his plan it is
//                          usage, not a bill), and any plan limits it reported, in the note
//
//   Wallet/cli-calls.jsonl  each model call made through an app signed in inside its computer
//                          (house/pi-ext/cli-provider.ts: Claude Code, agy), with the plan limits
//                          the app reported; the ledger's note for that run carries the latest
//
// A "plan" is where the bill comes from: the provider a model is reached through (openrouter), or
// for his subscriptions the plan itself (claude, chatgpt, google: house/cli-providers.mjs). A
// subscription is counted in tokens and limits, never against a dollar allowance. A day is the
// computer's local calendar day.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readEntries } from "./sessions.mjs";
import { limitsLine } from "./specialists.mjs";
import { load as loadCliProviders, planOf, subscriptionPlans } from "./cli-providers.mjs";

export const COLUMNS = ["day", "started", "source", "plan", "model", "calls", "input", "output", "cacheRead", "cacheWrite", "total", "cost", "estimated", "note"];

const pad = (n) => String(n).padStart(2, "0");
export const localDay = (d) => {
  const t = new Date(d);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`;
};

const zero = () => ({ calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0, estimated: false });
function add(t, u) {
  if (!u) return;
  t.calls++;
  t.input += u.input || 0;
  t.output += u.output || 0;
  t.cacheRead += u.cacheRead || 0;
  t.cacheWrite += u.cacheWrite || 0;
  t.total += u.totalTokens ?? (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  t.cost += u.cost?.total || 0;
  if ((u.cost?.total || 0) > 0 && !u.cost?.totalFromProvider) t.estimated = true;
}

// The usage records of one session file, each with its run (the user message it answers), plan
// and model. The same records sessions.mjs's tokenTotals counts, so the two always agree: assistant
// messages, tool results carrying nested model work, `usage` entries, compaction and branch
// summaries. File order is the order pi wrote them, so a record belongs to the last request before
// it; a message sent while it worked (after a tool result) steers the same run, it does not start
// one.
let cliCache = { at: 0, entries: [] };
const cliEntries = () => {
  if (Date.now() - cliCache.at > 5000) cliCache = { at: Date.now(), entries: loadCliProviders().entries };
  return cliCache.entries;
};

export function sessionRuns(file) {
  const entries = readEntries(file);
  const header = entries.find((e) => e.type === "session") || {};
  const runs = new Map(); // key -> { started, plan, model, totals }
  const selfOf = new Map(); // started -> note for a run it started itself
  let started = header.timestamp || null;
  let prevRole = null;
  let model = { provider: null, id: null };
  for (const e of entries) {
    if (e.type === "model_change") model = { provider: e.provider, id: e.modelId };
    if (e.type !== "message" && e.type !== "usage" && e.type !== "compaction" && e.type !== "branch_summary") continue;
    const m = e.type === "message" ? e.message : null;
    if (m?.role === "user") {
      if (prevRole !== "toolResult") {
        started = e.timestamp || started;
        // a run it started itself (house/wake.mjs) says so in its first message
        const t = (Array.isArray(m.content) ? m.content.find((c) => c.type === "text")?.text : m.content) || "";
        const woke = String(t).match(/^\[woke:\s*([^\]]*)\]/);
        selfOf.set(started, woke ? `self-started: ${woke[1].trim()}` : null);
      }
      prevRole = "user";
      continue;
    }
    if (m && m.role !== "system") prevRole = m.role;
    let u = null;
    let plan = model.provider;
    let id = model.id;
    if (m && (m.role === "assistant" || m.role === "toolResult")) {
      u = m.usage;
      if (m.provider) plan = m.provider;
      if (m.model) id = m.model;
    } else if (e.type === "usage") u = e.usage;
    else if (e.usage) u = e.usage;
    if (!u) continue;
    plan = plan ? planOf(plan, cliEntries()) : "unknown";
    id ||= "unknown";
    const key = `${started}\u0000${plan}\u0000${id}`;
    if (!runs.has(key)) runs.set(key, { started, plan, model: id, totals: zero() });
    add(runs.get(key).totals, u);
  }
  // a watch's look (house/watch.mjs) is a run of its own too: it was started by the watch
  const watch = /\/watches\/[^/]+$/.test(file);
  return [...runs.values()].map((r) => {
    const note = selfOf.get(r.started) || (watch ? "self-started: a watch's look" : null);
    return { ...r, source: `Sessions/${watch ? "watches/" : ""}${basename(file)}`, ...(note ? { note } : {}) };
  });
}

// Model calls the house makes outside a conversation, one JSON line each.
export function recordOther(wallet, { what, provider, model, usage, at = new Date().toISOString() }) {
  mkdirSync(wallet, { recursive: true });
  appendFileSync(join(wallet, "other-runs.jsonl"), JSON.stringify({ at, what, provider, model, usage }) + "\n");
}

function otherRuns(wallet) {
  const f = join(wallet, "other-runs.jsonl");
  if (!existsSync(f)) return [];
  const out = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      const totals = zero();
      add(totals, r.usage);
      out.push({ started: r.at, plan: r.provider ? planOf(r.provider, cliEntries()) : "unknown", model: r.model || "unknown", totals, source: r.what || "house" });
    } catch {}
  }
  return out;
}

// The specialists' runs: one ledger line each, source "specialist:<app>". calls is 1 (one run; the
// apps do not all say how many model calls a run made).
function specialistRuns(wallet) {
  const f = join(wallet, "specialist-runs.jsonl");
  if (!existsSync(f)) return [];
  const out = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      const u = r.usage || {};
      const totals = zero();
      totals.calls = 1;
      totals.input = u.input || 0;
      totals.output = u.output || 0;
      totals.cacheRead = u.cacheRead || 0;
      totals.cacheWrite = u.cacheWrite || 0;
      totals.total = totals.input + totals.output + totals.cacheRead + totals.cacheWrite;
      totals.cost = u.cost || 0;
      const note = [r.status && r.status !== "ok" ? r.status : "", (r.limits ? limitsLine(r.limits) : r.limitsText) || "", u.cost ? "cost at API prices, on his plan" : "", teamNote(r)].filter(Boolean).join("; ");
      out.push({ started: r.at, plan: r.plan || "unknown", model: r.model || "unknown", totals, source: `specialist:${r.harness}`, note });
    } catch {}
  }
  return out;
}

// A team member's run (Stage 16) says whose it was and which plan step it was for.
const teamNote = (r) => [r.member ? `member ${r.member}` : "", r.teamPlan ? `${r.teamPlan} step ${r.step ?? "?"}` : ""].filter(Boolean).join(", ");

// The house's own tools that the Mac makes for (music, narration): one ledger line each, free,
// source "tool:<name>", with what it made in the note.
function toolRuns(wallet) {
  const f = join(wallet, "tool-runs.jsonl");
  if (!existsSync(f)) return [];
  const out = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      const totals = zero();
      totals.calls = 1;
      const note = [`made on the Mac, free`, r.seconds != null ? `${Math.round(r.seconds * 10) / 10} s of audio in ${r.tookSeconds} s` : "", r.loudness != null ? `${r.loudness} LUFS` : "", teamNote(r)].filter(Boolean).join("; ");
      out.push({ started: r.at, plan: "free", model: r.model || "unknown", totals, source: `tool:${r.tool}`, note });
    } catch {}
  }
  return out;
}

// A run on a subscription through an app (Claude Code, agy) gets the plan limits the app last
// reported during it, from Wallet/cli-calls.jsonl, in its note.
function noteCliLimits(rows, wallet) {
  const f = join(wallet, "cli-calls.jsonl");
  if (!existsSync(f)) return;
  const calls = [];
  for (const line of readFileSync(f, "utf8").split("\n")) {
    try {
      if (line.trim()) calls.push(JSON.parse(line));
    } catch {}
  }
  if (!calls.length) return;
  const bySource = new Map();
  for (const r of rows) if (r.started && !String(r.source).startsWith("specialist:")) (bySource.get(r.source) || bySource.set(r.source, []).get(r.source)).push(r);
  for (const list of bySource.values()) {
    const starts = [...new Set(list.map((r) => r.started))].sort();
    for (const r of list) {
      const until = starts.find((t) => t > r.started) || "9999";
      const mine = calls.filter((c) => c.plan === r.plan && c.model === r.model && c.at >= r.started && c.at < until);
      if (!mine.length) continue;
      const lim = mine.filter((c) => c.limits).at(-1)?.limits;
      const words = [`through ${mine[0].provider}, on his plan`, lim ? limitsLine([lim]) : ""].filter(Boolean).join("; ");
      r.note = [r.note, words].filter(Boolean).join("; ");
    }
  }
}

// Every run, oldest first.
export function ledgerRows({ sessions, wallet }) {
  let names = [];
  try {
    names = readdirSync(sessions).filter((n) => n.endsWith(".jsonl"));
  } catch {}
  // the watches' looks keep their conversations in Sessions/watches/
  try {
    names.push(...readdirSync(join(sessions, "watches")).filter((n) => n.endsWith(".jsonl")).map((n) => join("watches", n)));
  } catch {}
  const rows = [...names.flatMap((n) => sessionRuns(join(sessions, n))), ...(wallet ? [...otherRuns(wallet), ...specialistRuns(wallet), ...toolRuns(wallet)] : [])];
  if (wallet) noteCliLimits(rows, wallet);
  // a run on one of his plans is not a bill: pi's catalog price stays in the note, the cost is 0
  const plans = subscriptionPlans(cliEntries());
  for (const r of rows) {
    if (String(r.source).startsWith("specialist:") || !plans.has(r.plan) || !r.totals.cost) continue;
    r.note = [r.note, `on his plan; at pi's catalog price it would be $${r.totals.cost.toFixed(4)}`].filter(Boolean).join("; ");
    r.totals.cost = 0;
    r.totals.estimated = false;
  }
  return rows
    .filter((r) => r.totals.calls)
    .map((r) => ({ day: r.started ? localDay(r.started) : "", ...r }))
    .sort((a, b) => String(a.started).localeCompare(String(b.started)) || a.source.localeCompare(b.source));
}

const csvCell = (v) => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export function toCsv(rows) {
  const lines = [COLUMNS.join(",")];
  for (const r of rows) {
    const t = r.totals;
    lines.push([r.day, r.started, r.source, r.plan, r.model, t.calls, t.input, t.output, t.cacheRead, t.cacheWrite, t.total, t.cost.toFixed(8), t.estimated ? "yes" : "no", r.note || ""].map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

// The ledger file, written whole (to a temporary file, then moved over) so a reader never sees half.
export function writeLedger({ sessions, wallet }) {
  const rows = ledgerRows({ sessions, wallet });
  mkdirSync(wallet, { recursive: true });
  const f = join(wallet, "ledger.csv");
  const tmp = join(wallet, ".ledger.csv.tmp");
  writeFileSync(tmp, toCsv(rows));
  renameSync(tmp, f);
  return rows;
}

// Reading the ledger file back (the live view does this: what it shows is what the file says).
export function readLedger(wallet) {
  const f = join(wallet, "ledger.csv");
  if (!existsSync(f)) return [];
  const [head, ...lines] = readFileSync(f, "utf8").trim().split("\n");
  const cols = head.split(",");
  return lines.filter(Boolean).map((l) => {
    const cells = [];
    for (const m of l.matchAll(/("([^"]|"")*"|[^,]*)(,|$)/g)) {
      if (m.index === l.length && m[0] === "") break;
      cells.push(m[1].startsWith('"') ? m[1].slice(1, -1).replace(/""/g, '"') : m[1]);
    }
    const r = Object.fromEntries(cols.map((c, i) => [c, cells[i]]));
    for (const k of ["calls", "input", "output", "cacheRead", "cacheWrite", "total", "cost"]) r[k] = Number(r[k]);
    return r;
  });
}

export const ALLOWANCE_SEED = `# Daily allowance

How much each plan may spend in one day, in US dollars, counted from Wallet/ledger.csv. When a
plan's day is spent, the house starts no more runs on it until the next day (a run going when it
runs out is stopped after the step it is on). A plan with no line here starts no runs at all.
Change a number and save: it holds from the next run.

openrouter: 2.00
`;

// "plan: dollars" lines; anything else in the file is words for a person.
export function readAllowance(wallet) {
  const f = join(wallet, "allowance.md");
  if (!existsSync(f)) {
    mkdirSync(wallet, { recursive: true });
    writeFileSync(f, ALLOWANCE_SEED);
  }
  const out = {};
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = line.match(/^\s*[-*]?\s*([a-z0-9][a-z0-9._-]*)\s*:\s*\$?\s*(\d+(?:\.\d+)?)\s*$/i);
    if (m) out[m[1].toLowerCase()] = Number(m[2]);
  }
  return out;
}

// Today's spend per plan, from ledger rows (as built, or as read back from the file).
export function spentOn(rows, today) {
  const out = {};
  for (const r of rows) {
    if (r.day !== today) continue;
    const cost = r.totals ? r.totals.cost : r.cost;
    const calls = r.totals ? r.totals.calls : r.calls;
    const o = (out[r.plan] ??= { cost: 0, calls: 0, runs: 0 });
    o.cost += cost;
    o.calls += calls;
    o.runs++;
  }
  return out;
}

// Dollars as a person reads them: cents, or more places for amounts under a cent.
export const money = (n) => (n === 0 ? "$0" : n >= 0.01 ? `$${n.toFixed(2)}` : `$${Number(n.toPrecision(2))}`);

// May a run start on this plan now? Rebuilds the ledger first, so the answer is today's truth.
export function mayRun({ sessions, wallet, plan: provider, free = false, now = new Date() }) {
  const rows = writeLedger({ sessions, wallet });
  // the plan the bill comes from; a subscription is counted, not held to a dollar allowance
  const plan = planOf(provider, cliEntries());
  if (subscriptionPlans(cliEntries()).has(plan)) return { ok: true, plan, subscription: true, spent: 0, limit: null, today: localDay(now) };
  // nor is a model priced at nothing (a local model on his own Mac): it is counted, and can't spend
  if (free) return { ok: true, plan, free: true, spent: 0, limit: null, today: localDay(now) };
  const allowance = readAllowance(wallet);
  const today = localDay(now);
  const spent = spentOn(rows, today)[plan]?.cost || 0;
  const limit = allowance[plan];
  if (limit == null) return { ok: false, plan, spent, limit: null, today, why: `There is no daily allowance for ${plan} in Wallet/allowance.md, so I won't start a run on it.` };
  if (spent >= limit) return { ok: false, plan, spent, limit, today, why: `Today's allowance for ${plan} is spent: ${money(spent)} of ${money(limit)}. I won't start another run on it until tomorrow. To change it, edit Wallet/allowance.md.` };
  return { ok: true, plan, spent, limit, today, left: limit - spent };
}

export const walletDir = (work) => join(work, "Wallet");
