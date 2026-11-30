// A plan before the work (Stage 16): when a request needs more than one member of the team, pi
// writes the plan first, Projects/<name>/plan.md on its Desktop, and shows it as a card; Anoop can
// change a step's member or model on the card (written into the file) or say go. The file is the
// truth: it survives a restart, pi reads it again on his go, and the house writes each step's
// state and what it spent into it as the work goes. Plain enough to read and edit by hand:
//
//   # Plan: A 45-second video about tides
//
//   asked: make a 45 second video about tides with narration and music
//   status: waiting for your go          (going, done, stopped)
//   made: 2026-11-24 10:12
//   go:                                   (when he said go, and from where)
//
//   ## 1. Script
//   who: Claude Code
//   model: claude-opus-5-5
//   folder: Projects/tides/script
//   takes in: the request
//   hands on: script.md (the narration and a shot list)
//   after: start                          (or the steps it waits for: 1, 2)
//   estimate: 40k tokens
//   state: waiting                        (running, done, failed, cut off)
//   spent:
//
//   What the member is asked to do, in full.
//
// What a step spent comes from the wallet (Wallet/specialist-runs.jsonl and tool-runs.jsonl,
// whose lines name the plan and the step), so the card's figures are the ledger's.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const HEAD = { asked: "asked", status: "status", made: "made", go: "go" };
const STEP = { who: "who", model: "model", folder: "folder", "takes in": "takesIn", "hands on": "handsOn", after: "after", estimate: "estimate", state: "state", spent: "spent" };
export const STATES = ["waiting", "running", "done", "failed", "cut off"];
const local = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
export const slug = (s) =>
  String(s || "plan")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "plan";

function keyLines(block, keys) {
  const out = {};
  const rest = [];
  let inKeys = true;
  for (const line of block.split("\n")) {
    const i = line.indexOf(":");
    const k = inKeys && i > 0 ? keys[line.slice(0, i).trim().toLowerCase()] : null;
    if (k) out[k] = line.slice(i + 1).trim();
    else {
      if (line.trim()) inKeys = false;
      if (!inKeys) rest.push(line);
    }
  }
  return { ...out, rest: rest.join("\n").trim() };
}

const afterList = (s) =>
  !s || /^start$/i.test(String(s).trim())
    ? []
    : String(s)
        .split(/[,\s]+/)
        .map((x) => parseInt(x))
        .filter((n) => n > 0);

export function parsePlan(text) {
  const t = String(text).replace(/\r/g, "");
  const parts = t.split(/^## /m);
  const head = parts.shift();
  const title = (head.match(/^# (?:Plan:\s*)?(.+)$/m) || [])[1]?.trim() || "Plan";
  const h = keyLines(head.replace(/^# .*$/m, ""), HEAD);
  const steps = parts.map((p) => {
    const nl = p.indexOf("\n");
    const top = (nl < 0 ? p : p.slice(0, nl)).trim();
    const m = top.match(/^(\d+)\.\s*(.*)$/);
    const s = keyLines(nl < 0 ? "" : p.slice(nl + 1), STEP);
    return {
      n: m ? +m[1] : 0,
      title: m ? m[2] : top,
      who: s.who || "",
      model: s.model || "",
      folder: s.folder || "",
      takesIn: s.takesIn || "",
      handsOn: s.handsOn || "",
      after: afterList(s.after),
      estimate: s.estimate || "",
      state: STATES.includes(String(s.state || "").toLowerCase()) ? String(s.state).toLowerCase() : "waiting",
      spent: s.spent || "",
      task: s.rest,
    };
  });
  return { title, asked: h.asked || "", status: h.status || "waiting for your go", made: h.made || "", go: h.go || "", notes: h.rest || "", steps };
}

export function formatPlan(p) {
  const lines = [`# Plan: ${p.title}`, "", `asked: ${p.asked || ""}`, `status: ${p.status || "waiting for your go"}`, `made: ${p.made || local()}`, `go: ${p.go || ""}`];
  if (p.notes) lines.push("", p.notes);
  for (const s of p.steps) {
    lines.push(
      "",
      `## ${s.n}. ${s.title}`,
      `who: ${s.who}`,
      `model: ${s.model || ""}`,
      `folder: ${s.folder || ""}`,
      `takes in: ${s.takesIn || ""}`,
      `hands on: ${s.handsOn || ""}`,
      `after: ${s.after?.length ? s.after.join(", ") : "start"}`,
      `estimate: ${s.estimate || ""}`,
      `state: ${s.state || "waiting"}`,
      `spent: ${s.spent || ""}`,
    );
    if (s.task) lines.push("", s.task.trim());
  }
  return lines.join("\n") + "\n";
}

export const readPlan = (file) => parsePlan(readFileSync(file, "utf8"));

// Written whole through a temporary file, so a reader (the card, pi) never sees half a plan.
export function writePlan(file, plan) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", formatPlan(plan));
  renameSync(file + ".tmp", file);
}

// One change to the file, read fresh first (two steps ending together each see the other's state).
let chain = Promise.resolve();
export function updatePlan(file, change) {
  const p = readPlan(file);
  change(p);
  writePlan(file, p);
  return p;
}
export const updatePlanSoon = (file, change) => (chain = chain.then(() => updatePlan(file, change)).catch(() => {}));

// The problems with a plan, in words pi can act on: an unknown member, a step that waits for one
// that isn't there, steps that wait for each other.
export function planProblems(plan, team) {
  const out = [];
  const names = new Map(team.map((m) => [m.name.toLowerCase(), m]));
  const ns = new Set(plan.steps.map((s) => s.n));
  if (!plan.steps.length) out.push("a plan needs at least one step");
  if (ns.size !== plan.steps.length) out.push("two steps have the same number");
  for (const s of plan.steps) {
    if (!names.has(String(s.who).toLowerCase())) out.push(`step ${s.n}: "${s.who}" is not on the team (${team.map((m) => m.name).join(", ")})`);
    for (const a of s.after) if (!ns.has(a)) out.push(`step ${s.n} waits for step ${a}, which is not in the plan`);
    if (!s.task?.trim()) out.push(`step ${s.n} has no task`);
  }
  // waits that go round
  const order = waves(plan);
  if (!order.ok) out.push(`steps ${order.stuck.join(", ")} wait for each other`);
  return out;
}

// The order as waves: the steps that can start together, then those that wait for them, and so on.
export function waves(plan) {
  const done = new Set();
  const left = [...plan.steps];
  const out = [];
  while (left.length) {
    const now = left.filter((s) => s.after.every((a) => done.has(a)));
    if (!now.length) return { ok: false, waves: out, stuck: left.map((s) => s.n) };
    out.push(now.map((s) => s.n));
    for (const s of now) {
      done.add(s.n);
      left.splice(left.indexOf(s), 1);
    }
  }
  return { ok: true, waves: out };
}

// "40k tokens", "1.2M tokens", "free": what an estimate says, as a number to set the spend against.
export function estimateOf(s) {
  const t = String(s || "").toLowerCase();
  if (!t.trim()) return null;
  if (/\bfree\b/.test(t) && !/token/.test(t)) return { tokens: 0, free: true };
  const m = t.match(/([\d.]+)\s*([km])?\s*tokens?/);
  if (!m) return null;
  return { tokens: Math.round(parseFloat(m[1]) * (m[2] === "m" ? 1e6 : m[2] === "k" ? 1e3 : 1)) };
}

const readLines = (f) => {
  const out = [];
  try {
    for (const l of readFileSync(f, "utf8").split("\n"))
      if (l.trim())
        try {
          out.push(JSON.parse(l));
        } catch {}
  } catch {}
  return out;
};

// What each step of a plan really spent, from the wallet's lines that name it.
export function spendOf(planRel, wallet) {
  const by = {};
  const add = (n) => (by[n] ??= { runs: 0, tokens: 0, cached: 0, apiCost: 0, plans: new Set(), seconds: 0, made: 0 });
  for (const r of readLines(join(wallet, "specialist-runs.jsonl"))) {
    if (r.teamPlan !== planRel || !r.step) continue;
    const s = add(r.step);
    const u = r.usage || {};
    s.runs++;
    s.tokens += (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
    s.cached += u.cacheRead || 0;
    s.apiCost += u.cost || 0;
    s.plans.add(r.plan);
    s.seconds += Math.round((Date.parse(r.ended) - Date.parse(r.at)) / 1000) || 0;
  }
  for (const r of readLines(join(wallet, "tool-runs.jsonl"))) {
    if (r.teamPlan !== planRel || !r.step) continue;
    const s = add(r.step);
    s.runs++;
    s.plans.add("free");
    s.seconds += r.tookSeconds || 0;
    s.made += r.seconds || 0;
  }
  for (const s of Object.values(by)) s.plans = [...s.plans];
  return by;
}

const k = (n) => (n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(2)}M`);
export function spentWords(s) {
  if (!s || !s.runs) return "";
  const free = s.plans.every((p) => p === "free");
  // read from the cache is most of an agent's tokens and the cheapest on a plan's limits: said apart
  const parts = [free ? "free" : `${k(s.tokens)} tokens${s.cached ? ` (${k(s.cached)} read from cache)` : ""}`];
  if (!free) parts.push(`${s.plans.filter((p) => p !== "free").join(" + ")} plan`);
  if (s.apiCost) parts.push(`$${s.apiCost.toFixed(2)} at API prices, not billed`);
  parts.push(`${s.runs} run${s.runs === 1 ? "" : "s"}`, `${s.seconds} s`);
  return parts.join(", ");
}

// The card's view of a plan: the file, each step with its member, state and spend against its
// estimate, the waves, and the totals per plan (subscription) estimated and spent.
export function planView(file, { work, wallet, team = [] }) {
  const rel = relative(work, file);
  const p = readPlan(file);
  const spend = spendOf(rel, wallet);
  const byName = new Map(team.map((m) => [m.name.toLowerCase(), m]));
  const totals = {};
  const tot = (plan) => (totals[plan] ??= { estimate: 0, spent: 0, cached: 0, runs: 0 });
  const steps = p.steps.map((s) => {
    const m = byName.get(s.who.toLowerCase());
    const est = estimateOf(s.estimate);
    const sp = spend[s.n];
    const plan = m?.plan || "unknown";
    if (est) tot(plan).estimate += est.tokens;
    if (sp) {
      tot(plan).spent += sp.tokens;
      tot(plan).cached += sp.cached || 0;
      tot(plan).runs += sp.runs;
    }
    return { ...s, member: m ? { name: m.name, app: m.app, plan: m.plan, harness: m.harness || null, tool: m.tool || null, model: m.model } : null, estimateTokens: est?.tokens ?? null, spentNow: sp || null, spentLine: spentWords(sp) || s.spent };
  });
  return { file: rel, ...p, steps, waves: waves(p).waves, totals, team: team.map((m) => ({ name: m.name, app: m.app, model: m.model, plan: m.plan })) };
}

// Every plan under Projects/, newest first (the app lists them; a restart finds them).
export function listPlans(projects) {
  if (!existsSync(projects)) return [];
  const out = [];
  for (const d of readdirSync(projects)) {
    const f = join(projects, d, "plan.md");
    if (existsSync(f)) out.push(f);
  }
  return out.sort().reverse();
}

// At the house's start: a step still marked running was cut off (pi and its runs went with the
// house), so the file says so instead of claiming work that no longer goes on.
export function cutOffRunning(projects, why = "the house restarted") {
  const changed = [];
  for (const f of listPlans(projects)) {
    const p = readPlan(f);
    const run = p.steps.filter((s) => s.state === "running");
    if (!run.length) continue;
    for (const s of run) {
      s.state = "cut off";
      s.spent = [s.spent, `(cut off: ${why})`].filter(Boolean).join(" ");
    }
    writePlan(f, p);
    changed.push(f);
  }
  return changed;
}

// A step's state as its work goes (hand_over, make_music, narrate and pi's own plan_step call
// this): running when it starts, done or failed when it ends, with the spend line made again from
// the wallet. A plan whose steps are all done says so; it is pi who calls it delivered.
export function markStep({ work, wallet }, planRel, n, state, note = "") {
  const file = join(work, planRel);
  if (!existsSync(file)) return null;
  return updatePlan(file, (p) => {
    const s = p.steps.find((x) => x.n === Number(n));
    if (!s) return;
    if (state) s.state = state;
    const line = spentWords(spendOf(planRel, wallet)[s.n]);
    s.spent = [line, note].filter(Boolean).join("; ");
    if (state === "running" && /waiting for your go/i.test(p.status)) p.status = "going";
  });
}
