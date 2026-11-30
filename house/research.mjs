// Deep research (Stage 15). Anoop, 23 Nov: its looking was too shallow ("on Reddit it reads two or
// three posts and stops"); he wants "good updates that cut through the noise", in the chat with a
// time budget and in the watches.
//
// One research run is one folder on its Desktop, Research/<id>/:
//   run.json         what was asked, the effort, the budget, when it started and must end, where it
//                    is now (running, reporting, done, stopped), its conversation and its report
//   evidence.jsonl   the evidence, one plain JSON line per thing pi noted with its evidence tool
//                    (house/pi-ext/research.ts): an angle, a search, a source opened, a claim with
//                    its link and when it was seen, what disagrees, what is still unknown, why it
//                    stopped. Appended, never rewritten.
//   evidence.md      the same, readable, written again from evidence.jsonl after every line
//   report.md        the report, when it is written
// A chat run's report and evidence are copied to Outbox/Research/<id>/ (so they reach the Mac) and
// the report is a message in his mailbox. A watch's look keeps its evidence in Research/looks/.
//
// The time budget is the house's, never the model's: the house steers pi to write the report when
// the wrap-up time comes, cuts a specialist off then, and at the end of the budget stops pi and
// writes the report from the evidence file itself. Everything is on disk, so a restart picks the
// run up again (or reports it, if its time is gone).
import { interestsBrief } from "./interests.mjs";
import { appendFileSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { readEntries } from "./sessions.mjs";
import { load as loadCli, planOf, subscriptionPlans } from "./cli-providers.mjs";
import { consoleLine } from "./console.mjs";

export const EFFORTS = ["quick", "standard", "deep", "exhaustive"];
// Targets that plan the work, not quotas (borrowed from B143KC47/deep-research-skill's hop counts):
// how many angles and full sources a run of that effort should usually reach, and, for a watch's
// look, how long it may take.
export const TARGETS = {
  quick: { angles: "1-2", sources: "3-5", kinds: 1, lookMinutes: 6 },
  standard: { angles: "2-4", sources: "6-12", kinds: 2, lookMinutes: 10 },
  deep: { angles: "4-6", sources: "12-25", kinds: 3, lookMinutes: 20 },
  exhaustive: { angles: "6+", sources: "25+", kinds: 4, lookMinutes: 40 },
};
export const BUDGETS = [15, 30, 60];

export const readEffort = (v) => {
  const s = String(v || "").trim().toLowerCase();
  return EFFORTS.includes(s) ? s : null;
};

// When the house asks for the report: a share of the budget, at least 2 and at most 6 minutes
// before its end, so a 15-minute run is told at 12:45 and has its report by 15.
export function wrapMs(minutes) {
  return Math.round(Math.min(6, Math.max(2, minutes * 0.15)) * 60000);
}
// How long after the budget's end the house waits for pi's own report before writing one itself.
export const GRACE_MS = 30000;

const pad = (n) => String(n).padStart(2, "0");
const slug = (s) =>
  String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .slice(0, 6)
    .join("-")
    .slice(0, 50) || "research";
export function newId(question, d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())} ${slug(question)}`;
}

const writeJson = (f, o) => {
  writeFileSync(f + ".tmp", JSON.stringify(o, null, 2) + "\n");
  renameSync(f + ".tmp", f);
};
export const readRun = (dir) => {
  try {
    return JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
  } catch {
    return null;
  }
};
export const saveRun = (dir, run) => writeJson(join(dir, "run.json"), run);

// A new run's folder and its run.json.
// wants: what he asked of the report (Stage 15 second round): pictures are the default (his word,
// 24 Nov), video: true when he wants it turned into a video after; asked: the answers he gave on a
// question card, and from where.
export function startRun(root, { question, effort, minutes, conversation = null, kind = "chat", watch = null, wants = null, asked = null, by = null, now = new Date() }) {
  const id = newId(question, now);
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  const started = now.getTime();
  const run = {
    id,
    kind,
    ...(watch ? { watch } : {}),
    question: String(question).trim(),
    effort,
    minutes,
    startedAt: new Date(started).toISOString(),
    wrapAt: new Date(started + minutes * 60000 - wrapMs(minutes)).toISOString(),
    endAt: new Date(started + minutes * 60000).toISOString(),
    status: "running",
    conversation,
    ...(kind === "chat" ? { wants: { pictures: wants?.pictures !== false, video: !!wants?.video } } : {}),
    ...(asked ? { asked } : {}),
    ...(by ? { startedBy: by } : {}),
    events: [{ at: new Date(started).toISOString(), what: `started${by ? ` by ${by}` : ""}` }],
  };
  saveRun(dir, run);
  writeFileSync(join(dir, "evidence.jsonl"), "");
  writeFileSync(join(dir, "evidence.md"), evidenceMd(run, []));
  return { dir, run };
}

export function note(dir, run, what, at = new Date()) {
  run.events = [...(run.events || []), { at: at.toISOString(), what }];
  saveRun(dir, run);
}

// ---------------------------------------------------------------- the evidence file
export const KINDS = ["angle", "search", "source", "claim", "disagrees", "unknown", "stop"];

export function readEvidence(dir) {
  let text = "";
  try {
    text = readFileSync(join(dir, "evidence.jsonl"), "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      out.push(JSON.parse(l));
    } catch {}
  }
  return out;
}

// One line in. Ids are given by the house (a1, q1, s1, c1, d1, u1), so pi can point a claim at
// its angle and a disagreement at its claim.
const PREFIX = { angle: "a", search: "q", source: "s", claim: "c", disagrees: "d", unknown: "u", stop: "x" };
export function addEvidence(dir, run, rec, at = new Date()) {
  const kind = String(rec.kind || "");
  if (!KINDS.includes(kind)) throw new Error(`kind is one of: ${KINDS.join(", ")}`);
  const text = String(rec.text || "").trim();
  if (!text) throw new Error("say what it is in text");
  if ((kind === "source" || kind === "claim" || kind === "disagrees") && !rec.link) throw new Error(`a ${kind} needs its link (the address you read it at)`);
  const all = readEvidence(dir);
  const n = all.filter((r) => r.kind === kind).length + 1;
  const line = { id: `${PREFIX[kind]}${n}`, at: at.toISOString(), kind, text: text.slice(0, 2000) };
  for (const k of ["link", "where", "angle", "about", "seen"]) if (rec[k]) line[k] = String(rec[k]).slice(0, 600);
  appendFileSync(join(dir, "evidence.jsonl"), JSON.stringify(line) + "\n");
  consoleLine(`evidence ${line.id} (${kind}): ${line.text.replace(/\s+/g, " ").slice(0, 120)}`);
  all.push(line);
  writeFileSync(join(dir, "evidence.md"), evidenceMd(run, all));
  return line;
}

// What kind of place a line came from: the signed-in site in its Safari (reddit, x, gmail, ...),
// the open web through the research member, or its own shell. Said by pi as `where`; links tell
// the site when it doesn't.
export function placeOf(r) {
  const w = String(r.where || "").toLowerCase();
  let host = "";
  try {
    host = new URL(r.link).hostname.replace(/^(www|old|m|mobile)\./, "");
  } catch {}
  const site = host ? host.replace(/^twitter\.com$/, "x.com") : "";
  if (/codex/.test(w)) return { kind: "open web (Codex)", site };
  if (/claude/.test(w)) return { kind: "open web (Claude Code)", site };
  if (/web|research member/.test(w)) return { kind: "open web (research member)", site };
  if (/safari|signed|reddit|x\.com|^x$|gmail|linkedin|youtube/.test(w)) return { kind: `signed in: ${site || w.replace(/^safari:?\s*/, "")}`, site };
  if (/shell|curl|fetch/.test(w)) return { kind: "open web (its shell)", site };
  return { kind: w ? `${w}` : "open web (how it was read not said)", site };
}

// The counts the progress line and the report give: angles, searches, sources opened, claims,
// disagreements, unknowns, and per kind of place how many sources and claims it gave.
export function tally(evidence) {
  const t = { angles: 0, searches: 0, sources: 0, claims: 0, disagrees: 0, unknowns: 0, places: {}, stop: null, sites: new Set() };
  for (const r of evidence) {
    if (r.kind === "angle") t.angles++;
    if (r.kind === "search") t.searches++;
    if (r.kind === "unknown") t.unknowns++;
    if (r.kind === "stop") t.stop = r.text;
    if (r.kind === "source" || r.kind === "claim" || r.kind === "disagrees") {
      const p = placeOf(r);
      if (p.site) t.sites.add(p.site);
      const c = (t.places[p.kind] ||= { sources: 0, claims: 0, disagrees: 0 });
      if (r.kind === "source") {
        t.sources++;
        c.sources++;
      } else if (r.kind === "claim") {
        t.claims++;
        c.claims++;
      } else {
        t.disagrees++;
        c.disagrees++;
      }
    }
  }
  // a claim or disagreement whose link was never logged as a source still counts as a place read
  const seenLinks = new Set(evidence.filter((r) => r.kind === "source").map((r) => norm(r.link)));
  const extra = new Set(evidence.filter((r) => (r.kind === "claim" || r.kind === "disagrees") && !seenLinks.has(norm(r.link))).map((r) => norm(r.link)));
  t.places_read = seenLinks.size + extra.size;
  t.sites = [...t.sites];
  return t;
}
const norm = (u) => String(u || "").trim().replace(/[#?].*$/, "").replace(/\/+$/, "").toLowerCase();

const hm = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function evidenceMd(run, evidence) {
  const by = (k) => evidence.filter((r) => r.kind === k);
  const lines = [`# Evidence: ${run.question}`, "", `${run.kind === "look" ? `A ${run.effort} look at ${run.watch}` : `Deep research, ${run.effort}`}, ${run.minutes} minutes, started ${new Date(run.startedAt).toLocaleString("en-GB")}. Every line was noted as it was found; links are where it was read.`, ""];
  const t = tally(evidence);
  lines.push(`So far: ${t.angles} angles, ${t.searches} searches, ${t.places_read} places read, ${t.claims} claims, ${t.disagrees} that disagree, ${t.unknowns} still unknown.`, "");
  if (by("angle").length) lines.push("## Angles", "", ...by("angle").map((r) => `- **${r.id}** ${r.text}`), "");
  if (by("search").length) lines.push("## Searches", "", ...by("search").map((r) => `- ${hm(r.at)} ${r.text}${r.where ? ` (${r.where})` : ""}${r.angle ? ` [${r.angle}]` : ""}`), "");
  if (by("source").length) lines.push("## Sources opened", "", ...by("source").map((r) => `- ${hm(r.at)} **${r.id}** [${r.text}](${r.link})${r.where ? ` (${r.where})` : ""}${r.angle ? ` [${r.angle}]` : ""}`), "");
  if (by("claim").length) {
    lines.push("## Claims", "");
    for (const c of by("claim")) {
      lines.push(`- **${c.id}** ${c.text} — [link](${c.link}), seen ${c.seen || hm(c.at)}${c.where ? `, ${c.where}` : ""}${c.angle ? ` [${c.angle}]` : ""}`);
      for (const d of by("disagrees").filter((d) => d.about === c.id)) lines.push(`  - disagrees (**${d.id}**): ${d.text} — [link](${d.link})`);
    }
    lines.push("");
  }
  const loose = by("disagrees").filter((d) => !by("claim").some((c) => c.id === d.about));
  if (loose.length) lines.push("## What disagrees", "", ...loose.map((d) => `- **${d.id}** ${d.text} — [link](${d.link})`), "");
  if (by("unknown").length) lines.push("## Still unknown", "", ...by("unknown").map((r) => `- ${r.text}`), "");
  if (t.stop) lines.push("## Why it stopped", "", t.stop, "");
  return lines.join("\n") + "\n";
}

// ---------------------------------------------------------------- what it spent
// Every model call between the run's start and end: pi's own (its conversation's usage records)
// and the research member's runs (Wallet/specialist-runs.jsonl), and the house's own call for a
// report it had to write (Wallet/other-runs.jsonl). On a plan (claude, chatgpt) it is usage, not
// a bill; pay per use (openrouter) is money.
export function spent({ sessionFiles = [], wallet, from, to, plans = subscriptionPlans() }) {
  const a = Date.parse(from) - 1000;
  const b = Date.parse(to) + 5000;
  const rows = new Map();
  let ents = [];
  try {
    ents = loadCli().entries;
  } catch {}
  const put = (plan, model, u, cost, what) => {
    const k = `${what}\u0000${plan}\u0000${model}`;
    const r = rows.get(k) || { what, plan, model, calls: 0, tokens: 0, cost: 0, onPlan: plans.has(plan) };
    r.calls++;
    r.tokens += u;
    r.cost += cost || 0;
    rows.set(k, r);
  };
  for (const f of sessionFiles) {
    let model = { provider: null, id: null };
    for (const e of readEntries(f)) {
      if (e.type === "model_change") model = { provider: e.provider, id: e.modelId };
      const m = e.type === "message" ? e.message : null;
      if (!m || m.role !== "assistant" || !m.usage) continue;
      const t = Date.parse(e.timestamp);
      if (!(t >= a && t <= b)) continue;
      const u = m.usage;
      const tokens = u.totalTokens ?? (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
      put(planOf(m.provider || model.provider || "unknown", ents), m.model || model.id || "unknown", tokens, u.cost?.total || 0, "pi");
    }
  }
  const jsonl = (name) => {
    try {
      return readFileSync(join(wallet, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  for (const r of jsonl("specialist-runs.jsonl")) {
    const t = Date.parse(r.at);
    if (!(t >= a && t <= b)) continue;
    const u = r.usage || {};
    put(r.plan, r.model || r.harness, (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0), u.cost || 0, `research member (${r.harness})`);
  }
  for (const r of jsonl("other-runs.jsonl")) {
    const t = Date.parse(r.at);
    if (!(t >= a && t <= b) || !/research/.test(r.what || "")) continue;
    const u = r.usage || {};
    put(planOf(r.provider || "unknown", ents), r.model, u.totalTokens ?? (u.input || 0) + (u.output || 0), u.cost?.total || 0, "the house's report");
  }
  const list = [...rows.values()];
  const money = list.filter((r) => !r.onPlan).reduce((s, r) => s + r.cost, 0);
  return { rows: list, money, tokens: list.reduce((s, r) => s + r.tokens, 0) };
}

export function spentMd(s) {
  if (!s.rows.length) return "No model calls were counted.";
  const lines = s.rows.map((r) => `- ${r.what}: ${r.model} on ${r.plan}, ${r.calls} call${r.calls === 1 ? "" : "s"}, ${r.tokens.toLocaleString("en-US")} tokens, ${r.onPlan ? (r.cost ? `on his plan (would be $${r.cost.toFixed(3)} at API prices)` : "on his plan") : `$${r.cost.toFixed(4)}`}`);
  return `${lines.join("\n")}\n\nPaid per use: $${s.money.toFixed(4)}. Everything else ran on his plans.`;
}

// ---------------------------------------------------------------- the report
// pi writes the findings (what it found with links, what disagrees, what is still unknown); the
// house adds what only it can count: how many places, which kinds, the times and what it spent.
export function reportMd(run, { body, evidence, spend, by = "it", endedAt = new Date(), showSpend = true }) {
  const t = tally(evidence);
  const mins = Math.round((endedAt - Date.parse(run.startedAt)) / 6000) / 10;
  const places = Object.entries(t.places)
    .sort((x, y) => y[1].sources + y[1].claims - (x[1].sources + x[1].claims))
    .map(([k, c]) => `- ${k}: ${c.sources} opened, ${c.claims} claims${c.disagrees ? `, ${c.disagrees} disagreeing` : ""}`);
  return [
    `# ${run.question}`,
    "",
    `Deep research, ${run.effort}, ${run.minutes}-minute budget: ${hm(run.startedAt)} to ${hm(endedAt.toISOString())} (${mins} minutes).${by === "house" ? " The house wrote this report from the evidence file, because the time ran out before a report came." : ""}`,
    "",
    String(body || "").trim(),
    "",
    "## How far it looked",
    "",
    `${t.places_read} places read${t.sites.length ? ` on ${t.sites.length} sites` : ""}, from ${t.angles} angles and ${t.searches} searches; ${t.claims} claims noted, ${t.disagrees} that disagree, ${t.unknowns} left unknown.`,
    "",
    ...(places.length ? [...places, ""] : []),
    ...(t.stop ? [`Why it stopped: ${t.stop}`, ""] : []),
    ...(showSpend ? ["## What it spent", "", spentMd(spend), ""] : []),
    "The evidence file beside this report has every claim with its link and when it was seen.",
    "",
  ].join("\n");
}

// The report the house writes when pi gave none in time: the claims as found, what disagrees, what
// is unknown. Plain, from the file, no model.
export function evidenceBody(evidence) {
  const by = (k) => evidence.filter((r) => r.kind === k);
  const out = ["## What it found", ""];
  if (!by("claim").length) out.push("No claims were noted before the time ran out.");
  for (const c of by("claim")) out.push(`- ${c.text} ([source](${c.link}))`);
  out.push("", "## What disagrees", "");
  if (!by("disagrees").length) out.push("Nothing that disagrees was noted.");
  for (const d of by("disagrees")) out.push(`- ${d.text} ([source](${d.link}))${d.about ? ` (against ${d.about})` : ""}`);
  out.push("", "## Still unknown", "");
  if (!by("unknown").length) out.push("Nothing was noted as unknown, which is itself a gap: the run was cut off.");
  for (const u of by("unknown")) out.push(`- ${u.text}`);
  return out.join("\n");
}

// The run's report and evidence copied into Outbox/Research <id>/ (the wall carries them to the
// Mac). One folder per run at the Outbox's top: the wall sends each top-level thing on its own, and
// a second "Research" folder would arrive on the Mac as "Research 2".
export function toOutbox(dir, outbox) {
  if (!outbox) return null;
  const to = join(outbox, `Research ${basename(dir)}`);
  mkdirSync(to, { recursive: true });
  // the PDF (Stage 19) and its figures go too: the Mac copy is the whole report
  for (const f of ["report.pdf", "report.md", "evidence.md"]) if (existsSync(join(dir, f))) copyFileSync(join(dir, f), join(to, f));
  if (existsSync(join(dir, "figures"))) cpSync(join(dir, "figures"), join(to, "figures"), { recursive: true });
  return to;
}

// The chat run still going (or one cut off by a restart): the newest run.json whose status is
// running or reporting.
export function openRun(root) {
  let names = [];
  try {
    names = readdirSync(root).filter((n) => !n.startsWith("."));
  } catch {
    return null;
  }
  for (const n of names.sort().reverse()) {
    const r = readRun(join(root, n));
    if (r && r.kind === "chat" && (r.status === "running" || r.status === "reporting")) return { dir: join(root, n), run: r };
  }
  return null;
}

// The research runs of one conversation that are over, for the line under his question that
// opens the report (or says it was stopped).
export function runsOf(root, conversation) {
  if (!conversation) return [];
  let names = [];
  try {
    names = readdirSync(root).filter((n) => !n.startsWith(".") && n !== "looks");
  } catch {
    return [];
  }
  const out = [];
  for (const n of names.sort()) {
    const r = readRun(join(root, n));
    if (!r || r.conversation !== conversation || (r.status !== "done" && r.status !== "stopped")) continue;
    const t = tally(readEvidence(join(root, n)));
    out.push({ id: r.id, question: r.question, status: r.status, mail: r.report?.mail || null, read: t.places_read, minutes: r.endedAt ? Math.round((Date.parse(r.endedAt) - Date.parse(r.startedAt)) / 6000) / 10 : null, by: r.report?.by || null });
  }
  return out;
}

// What the pages show while it works: the angles, sources read, time left.
export function progress(dir, run, now = Date.now()) {
  const ev = readEvidence(dir);
  const t = tally(ev);
  return {
    id: run.id,
    question: run.question,
    effort: run.effort,
    minutes: run.minutes,
    startedAt: run.startedAt,
    wrapAt: run.wrapAt,
    endAt: run.endAt,
    status: run.status,
    left: Math.max(0, Date.parse(run.endAt) - now),
    angles: ev.filter((r) => r.kind === "angle").map((r) => ({ id: r.id, text: r.text })),
    sources: t.places_read,
    claims: t.claims,
    disagrees: t.disagrees,
    searches: t.searches,
    recent: ev.filter((r) => r.kind === "source" || r.kind === "search").slice(-4).map((r) => ({ kind: r.kind, text: r.text, link: r.link || null, where: r.where || null })),
  };
}

// The words the house puts before his question when a research run starts or resumes. pi sees
// them; the page shows only his question with a quiet mark (page/conversation.js).
export function promptFor(run, dir, { resumed = false, now = Date.now() } = {}) {
  const left = Math.max(0, Math.round((Date.parse(run.wrapAt) - now) / 60000));
  const rel = `Research/${basename(dir)}`;
  const head = `[deep research: ${run.effort}, ${run.minutes} minutes${resumed ? ", resumed" : ""}]`;
  const body = resumed
    ? `The house restarted in the middle of this research. Your evidence so far is in ${rel}/evidence.md: read it, then carry on from where it stops. About ${left} minutes are left before the report is due.`
    : `Research this with your deep-research skill at ${run.effort} effort. Note everything with the evidence tool as you go (it keeps ${rel}/evidence.md). The house keeps the time: you have about ${left} minutes before it asks for the report, and the evidence tool says how much is left each time. When you are done, or when it says the time is up, write the report with research_report.`;
  const wants = run.wants
    ? [
        run.wants.pictures !== false
          ? "He wants a report rich in pictures: draw real figures with the figure tool as the findings settle (a chart of the numbers, a diagram of how the pieces connect, a timeline, a comparison), and put each where it belongs in the report with the markdown it gives back. A picture of a page you read (screencapture) can go in too. It becomes a PDF."
          : "",
        run.wants.video ? "He wants this turned into a video afterwards: write it so it could be narrated." : "",
      ]
        .filter(Boolean)
        .join(" ")
    : "";
  const limits = run.limits?.length ? `\n\nHis plans' limits, as each app last reported: ${run.limits.join("; ")}.` : "";
  const asked = run.asked ? `\n\nHis answers on the question card: ${Object.entries(run.asked.answers || {}).map(([k, v]) => `${k}: ${v}`).join("; ")}.` : "";
  // SL-5: what he shares shapes where to look and how to rank it
  const lib = !resumed && process.env.GLASS_HOUSE_LIBRARY ? interestsBrief(process.env.GLASS_HOUSE_LIBRARY, { max: 10 }) : "";
  const library = lib
    ? `\n\n${lib}\nSearch his Library first with the library tool for what he already saved on this question (each is a source you may read and cite), use these interests to choose angles and searches on Google, X, Reddit and YouTube, and end the report with a short "Shaped by what you shared" list naming the shared links (their Library/Links files) that steered it.`
    : "";
  return `${head} ${run.question}\n\n${body}${wants && !resumed ? ` ${wants}` : ""}${asked && !resumed ? asked : ""}${library}${limits}`;
}
export const RESEARCH_MARK = /^\[deep research:\s*([^\]]*)\]\s*/;
