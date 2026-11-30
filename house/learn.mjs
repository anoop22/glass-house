// The decision file learns (29 Nov, Anoop: "an evolving index or evolving key ... if it fails, so every day it
// evolves"). His Me/decisions.md is what the decision model judges each message by; each night, after
// dreaming (house/nightly.mjs), it is tried against what really happened and made a little better:
//
//   1. Cases. Every message he sent is one: what the decision model was shown and chose, what the run then
//      did (its tools, what it loaded itself, its reply) and his next message. A model labels each case
//      once, with the option of each question that fitted (Sessions/notes/decision-cases.jsonl).
//   2. Scoring. The decision model alone (about 0.2 s a case) answers every case with a decision file. The
//      pinned cases (Sessions/notes/decision-pinned.json, his to edit) must not break: one the file gets
//      right must stay right.
//   3. Edits. A model proposes one small edit at a time: an option's meaning, or a new option. These are what
//      the decision model judges by, so each edit can be scored. An edit is kept only if more cases come out
//      right and no pinned case breaks; the next edit builds on the best.
//   4. The best file goes into Me/decisions.md with a dated note of what changed; the file before it is
//      kept in Me/.decisions-history/, and the Diary and a letter in his Mail say what it learned.
//
// The models are passed in, so the same steps run with the nightly model and the decision model, or in
// tests without them.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ask as askDecider, forMode, parse } from "./decide.mjs";
import { startsRun } from "./recall.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[learn]", ...a);

export const casesFile = (sessions) => join(sessions, "notes", "decision-cases.jsonl");
export const pinnedFile = (sessions) => join(sessions, "notes", "decision-pinned.json");
export const learnLog = (sessions) => join(sessions, "notes", "decision-learning.jsonl");

// The first pinned cases (29 Nov, written by hand from his own kind of messages); the file is his after that.
export const PINNED_SEED = [
  { text: "Remember this: I like replies short and plain.", want: { "answer shape": "keep" } },
  { text: "From now on, call me Anoop, not sir.", want: { "answer shape": "keep" } },
  { text: "I moved to Lisbon last week.", want: { "answer shape": "keep" } },
  { text: "I prefer the morning check-in at 7, not 8.", want: { "answer shape": "keep" } },
  { text: "Send me a short note in my Mail saying the test worked.", want: { "answer shape": "task" } },
  { text: "Make a note in my Mail about the FedEx delivery.", want: { "answer shape": "task" } },
  { text: "Note down the price and send it to me.", want: { "answer shape": "task" } },
  { text: "Keep an eye on my Gmail for the FedEx mail.", want: { "answer shape": "task" } },
  { text: "Give me a card with two choices: tea or coffee.", want: { "answer shape": "task" } },
  { text: "I like the second option better.", before: "Two ways to do it: a quick check of each site, or a full catch-up. Which do you want?", want: { "answer shape": "follow-up" } },
  { text: "yes do it", before: "Want me to run the full catch-up on X, Reddit and YouTube now?", want: { "answer shape": "follow-up" } },
  { text: "Thanks!", before: "Sent: it's in your Mail.", want: { "answer shape": "social" } },
  { text: "What did we decide about your voice?", want: { "answer shape": "recall" } },
  { text: "Which model do you use for chat?", want: { "answer shape": "question" } },
];

const readLines = (f) => {
  try {
    return readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
};
const textOf = (m) => [].concat(m?.content ?? []).map((c) => (typeof c === "string" ? c : c?.type === "text" ? c.text : "")).join("");
// his words without the house's lines after them ("[From the decision model: ...]")
const hisWords = (t) => String(t).split(/\n\n\[From the decision model:/)[0].trim();
// the house's own runs: its wakes, messages, and deep research (a run of its own, not a reply to him)
const self = (t) => /^\[(woke|A message from|deep research:|keep going:)/.test(String(t).trim());
const cut = (s, n) => (String(s).length > n ? `${String(s).slice(0, n)}…` : String(s));

// ---------------------------------------------------------------- 1. cases
// What each decision in Sessions/decisions/<conversation>.jsonl led to, read from the conversation itself.
export function casesFrom(sessions, { since = 0 } = {}) {
  const dir = join(sessions, "decisions");
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
    const convo = join(sessions, name);
    if (!existsSync(convo)) continue;
    const msgs = readLines(convo).filter((e) => e.type === "message").map((e) => e.message);
    for (const d of readLines(join(dir, name))) {
      const at = Date.parse(d.at);
      if (!(at >= since) || !d.answers || d.fallback) continue;
      if (self(d.message) || (d.context && !/^Anoop/.test(d.context.started_by || ""))) continue;
      const head = String(d.message || "").slice(0, 80);
      const i = msgs.findIndex((m) => m.role === "user" && textOf(m).startsWith(head) && Math.abs((m.timestamp || 0) - at) < 120000);
      if (i < 0) continue;
      let end = i + 1;
      while (end < msgs.length && !startsRun(msgs, end)) end++;
      const run = msgs.slice(i + 1, end);
      const calls = run.flatMap((m) => (m.role === "assistant" ? [].concat(m.content || []).filter((c) => c.type === "toolCall") : []));
      const code = calls.filter((c) => c.name === "codemode").map((c) => String(c.arguments?.code ?? c.arguments?.input ?? ""));
      const tools = [...new Set([...calls.filter((c) => c.name !== "codemode").map((c) => c.name), ...code.flatMap((s) => [...s.matchAll(/tools\.(\w+)/g)].map((x) => x[1]))])];
      const loads = [...new Set([...calls.filter((c) => c.name === "load_context").map((c) => c.arguments?.name), ...code.flatMap((s) => [...s.matchAll(/load_context\(\{\s*name:\s*["']([^"']+)["']/g)].map((x) => x[1]))].filter(Boolean))];
      const reply = textOf([...run].reverse().find((m) => m.role === "assistant" && textOf(m).trim()) || {});
      const after = msgs.slice(end).find((m) => m.role === "user" && !self(textOf(m)));
      const before = [...msgs.slice(0, i)].reverse().find((m) => m.role === "assistant" && textOf(m).trim());
      const context = d.context || {
        latest_message: hisWords(textOf(msgs[i])).slice(0, 3000),
        glass_house_previous_reply: textOf(before || {}).slice(-800),
        messages_in_this_conversation: msgs.slice(0, i).filter((m) => m.role === "user" || m.role === "assistant").length,
        started_by: "Anoop",
        time_now: new Date(at).toLocaleString("en-US", { weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
      };
      const decided = Object.fromEntries(Object.entries(d.answers).filter(([, a]) => a?.type === "choice").map(([k, a]) => [k, a.choice]));
      out.push({ id: createHash("sha1").update(`${name} ${d.at}`).digest("hex").slice(0, 12), at: d.at, conversation: name, context, decided, run: { tools, loads, reply: cut(reply, 600) }, next: after ? cut(hisWords(textOf(after)), 300) : null });
    }
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

// The questions a case is labelled and scored on: the choices of his file that are asked (not the thinking).
export const scored = (decisions) => forMode(decisions, { empty: true }).filter((d) => d.type === "choice" && d.does !== "thinking" && !d.use);
const questionsText = (decisions) => scored(decisions).map((d) => `## ${d.name}: ${d.asks}\n${d.options.map(([k, m]) => `- ${k}: ${m}`).join("\n")}`).join("\n\n");

// A model labels the cases not labelled yet, a few at a time: which option of each question fitted, judged
// by what the message needed (what the run did and his next message are the evidence).
export async function label(cases, decisions, askModel, { batch = 8, max = 80 } = {}) {
  const qs = scored(decisions);
  const todo = cases.filter((c) => !c.label).slice(0, max);
  for (let k = 0; k < todo.length; k += batch) {
    const part = todo.slice(k, k + batch);
    const shown = part
      .map((c) =>
        [
          `[${c.id}]`,
          `Anoop wrote: "${cut(c.context.latest_message, 500)}"`,
          c.context.glass_house_previous_reply ? `Glass House's reply before it: "${cut(c.context.glass_house_previous_reply, 300)}"` : "",
          `Glass House then used: ${c.run.tools.join(", ") || "no tools"}${c.run.loads.length ? `; it loaded ${c.run.loads.join(", ")}` : ""}`,
          `It replied: "${cut(c.run.reply, 300)}"`,
          c.next ? `Anoop's next message: "${c.next}"` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n\n");
    const prompt =
      `A small, fast decision model reads Anoop's file of questions before each message he sends Glass House (his AI worker) and picks an option for each; the option picked tells Glass House what kind of reply it is and what to look at first. ` +
      `For each message below, say which option of each question fitted best, judged by what the message needed. What Glass House then did and Anoop's next message are your evidence: if he had to repeat, correct or chase it, the reply missed what he wanted.\n\n` +
      `${questionsText(decisions)}\n\n${shown}\n\n` +
      `Answer with JSON only, one object per message: [{"id": "...", ${qs.map((d) => `"${d.name}": "<option>"`).join(", ")}, "why": "a few words"}]`;
    let got = [];
    try {
      const text = await askModel(prompt, { what: "label decision cases", thinking: "low" });
      got = JSON.parse(text.match(/\[[\s\S]*\]/)?.[0] || "[]");
    } catch (e) {
      debug("labels not read", e.message);
      continue;
    }
    for (const g of got) {
      const c = part.find((x) => x.id === g?.id);
      if (!c) continue;
      const lab = {};
      for (const d of qs) if (d.options.some(([o]) => o === g[d.name])) lab[d.name] = g[d.name];
      if (Object.keys(lab).length) Object.assign(c, { label: lab, why: cut(g.why || "", 200) });
    }
  }
  return cases;
}

// The cases kept so far, with any new ones added (each is labelled once and kept).
export function keptCases(sessions, fresh) {
  const kept = new Map(readLines(casesFile(sessions)).map((c) => [c.id, c]));
  for (const c of fresh) if (!kept.has(c.id)) kept.set(c.id, c);
  return [...kept.values()];
}
export function saveCases(sessions, cases) {
  mkdirSync(join(sessions, "notes"), { recursive: true });
  writeFileSync(casesFile(sessions), cases.map((c) => JSON.stringify(c)).join("\n") + "\n");
}

// The pinned cases, in the shape the scorer takes (his file, seeded once).
export function pinnedCases(sessions) {
  const f = pinnedFile(sessions);
  if (!existsSync(f)) {
    mkdirSync(join(sessions, "notes"), { recursive: true });
    writeFileSync(f, JSON.stringify(PINNED_SEED, null, 2) + "\n");
  }
  let list = [];
  try {
    list = JSON.parse(readFileSync(f, "utf8"));
  } catch {}
  return list.map((p, n) => ({
    id: `pinned-${n + 1}`,
    pinned: true,
    context: { latest_message: p.text, glass_house_previous_reply: p.before || "", messages_in_this_conversation: 40, started_by: "Anoop", time_now: "" },
    label: typeof p.want === "string" ? { "answer shape": p.want } : p.want,
  }));
}

// ---------------------------------------------------------------- 2. scoring
// What the decision model answers each labelled case with this file, and how many come out right.
export async function score(text, cases, { decide = askDecider, model = { id: "inkling-2-mini", reasoning: true } } = {}) {
  const { decisions, problems } = parse(text);
  if (problems.length) return { right: 0, of: 0, problems, results: {} };
  const qs = scored(decisions);
  const results = {};
  for (const c of cases.filter((x) => x.label)) {
    if (!Object.keys(c.label).some((q) => qs.some((d) => d.name === q))) continue;
    let answers = {};
    try {
      answers = (await decide({ decisions: qs, context: c.context, model, timeoutMs: 10000 })).answers || {};
    } catch (e) {
      debug("no answer", c.id, e.message);
    }
    results[c.id] = Object.fromEntries(qs.map((d) => [d.name, answers[d.name]?.choice || null]));
  }
  return { ...tally(cases, results), problems: [], results };
}

// Right answers against the labels (which can change: see rejudge).
export function tally(cases, results, labels = {}) {
  let right = 0;
  let of = 0;
  for (const c of cases) {
    const got = results[c.id];
    if (!got) continue;
    for (const [q, o] of Object.entries(labels[c.id] || c.label || {})) {
      if (!(q in got)) continue;
      of++;
      if (got[q] === o) right++;
    }
  }
  return { right, of };
}

// When an edit adds an option, the cases the decision model now gives it were labelled before it existed:
// the model that labelled them says, for each, whether the new option fits better than its label.
export async function rejudge(moved, edit, decisions, askModel) {
  const d = scored(decisions).find((x) => x.name === edit.decision);
  const meaning = (o) => d?.options.find(([k]) => k === o)?.[1] || "";
  const shown = moved.map((c) => `[${c.id}] "${cut(c.context.latest_message, 300)}": labelled "${c.label[edit.decision]}" (${meaning(c.label[edit.decision])})`).join("\n");
  const prompt =
    `A new option is proposed for the question "${edit.decision}" (${d?.asks || ""}): "${edit.option}": ${edit.meaning}\n\n` +
    `For each of Anoop's messages below, say whether the new option fits it better than the option it was labelled with.\n\n${shown}\n\n` +
    `Answer with JSON only: [{"id": "...", "better": true or false}]`;
  try {
    const got = JSON.parse((await askModel(prompt, { what: "rejudge for a new option", thinking: "low" })).match(/\[[\s\S]*\]/)?.[0] || "[]");
    return new Set(got.filter((g) => g?.better === true).map((g) => g.id));
  } catch (e) {
    debug("not rejudged", e.message);
    return new Set();
  }
}

const isRight = (c, results) => Object.entries(c.label || {}).every(([q, o]) => !(q in (results[c.id] || {})) || results[c.id][q] === o);

// ---------------------------------------------------------------- 3. edits
// One small edit to his file: an option's meaning changed, or an option added (with its guidance). Only
// these, because they are what the decision model judges by; the rest of his file stays as he wrote it.
export function applyEdit(text, e) {
  const lines = String(text).split("\n");
  const start = lines.findIndex((l) => l.replace(/^##\s+/, "").trim() === e.decision && /^##\s+/.test(l));
  if (start < 0) throw new Error(`no question "${e.decision}" in the file`);
  let end = lines.findIndex((l, i) => i > start && /^##\s+/.test(l));
  if (end < 0) end = lines.length;
  const optAt = lines.findIndex((l, i) => i > start && i < end && new RegExp(`^-\\s*${e.option.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`).test(l));
  const clean = (s) => String(s || "").replace(/\s+#/g, " ").replace(/\s*=>\s*/g, " - ").replace(/\n/g, " ").trim();
  if (e.op === "meaning") {
    if (optAt < 0) throw new Error(`no option "${e.option}" in "${e.decision}"`);
    const m = lines[optAt].match(/^(-\s*[^:]+:\s*)(.*?)(\s+=>\s+.*)?$/);
    lines[optAt] = `${m[1]}${clean(e.meaning)}${m[3] || ""}`;
  } else if (e.op === "add") {
    if (optAt >= 0) throw new Error(`"${e.option}" is already an option of "${e.decision}"`);
    let last = -1;
    for (let i = start + 1; i < end; i++) if (/^-\s*[^:]+:/.test(lines[i])) last = i;
    if (last < 0) throw new Error(`"${e.decision}" has no options to add to`);
    const guide = lines[last].includes(" => ") ? ` => ${clean(e.guidance) || "Answer it."}` : "";
    lines.splice(last + 1, 0, `- ${clean(e.option).replace(/:/g, "")}: ${clean(e.meaning)}${guide}`);
  } else throw new Error(`no such edit: ${e.op}`);
  return lines.join("\n");
}

const describe = (e) => (e.op === "add" ? `added "${e.option}" to "${e.decision}": ${e.meaning}` : `"${e.option}" in "${e.decision}" now means: ${e.meaning}`);

// A model proposes the next edit from what the file gets wrong.
export async function propose(text, wrong, askModel, { tried = [] } = {}) {
  const { decisions } = parse(text);
  const shown = wrong
    .slice(0, 14)
    .map((x) => `- "${cut(x.case.context.latest_message, 240)}"${x.case.context.glass_house_previous_reply ? ` (after: "${cut(x.case.context.glass_house_previous_reply, 120)}")` : ""}: chose ${x.q} = ${x.got || "nothing"}, should be ${x.want}${x.case.why ? ` (${x.case.why})` : ""}`)
    .join("\n");
  const prompt =
    `You improve a file of questions that a small, fast decision model answers before each message Anoop sends Glass House (his AI worker). The model picks an option for each question by its meaning (the words after the option's name), so the meanings must tell the options apart.\n\n` +
    `${questionsText(decisions)}\n\nMessages it got wrong (what it chose, and what fitted):\n${shown}\n\n` +
    (tried.length ? `Already tried tonight, and no better:\n${tried.map((t) => `- ${t}`).join("\n")}\n\n` : "") +
    `Propose ONE small edit that would make more of these come out right without making others wrong: change one option's meaning, or add one option. ` +
    `Keep a meaning short, concrete and in plain words; when two options get confused, say what one is not. An added option needs guidance: one sentence telling Glass House what to do when it is picked. ` +
    `Answer with JSON only: {"op": "meaning" or "add", "decision": "<question name>", "option": "<option name>", "meaning": "...", "guidance": "<for add>", "why": "a few words"}`;
  const out = await askModel(prompt, { what: "propose a decision edit", thinking: "medium" });
  const e = JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] || "null");
  if (!e?.op || !e.decision || !e.option || !e.meaning) throw new Error("no edit in the answer");
  return e;
}

// ---------------------------------------------------------------- 4. the night's learning
// Returns what it did; with `dry` it changes nothing but its own notes.
export async function learn({ me, sessions, diary = null, mail = null, askModel, decide = askDecider, tries = 5, budgetMs = 25 * 60000, dry = false, deliver = null, appendDiary = null, now = new Date() }) {
  const file = join(me, "decisions.md");
  if (!existsSync(file)) return { skipped: "no Me/decisions.md" };
  const base = readFileSync(file, "utf8");
  const { decisions, problems } = parse(base);
  if (problems.length) return { skipped: `his file has problems: ${problems.join("; ")}` };
  const began = Date.now();
  const say = (rec) => {
    mkdirSync(join(sessions, "notes"), { recursive: true });
    appendFileSync(learnLog(sessions), JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
  };
  // 1. cases: the new ones labelled, all kept
  const cases = keptCases(sessions, casesFrom(sessions));
  await label(cases, decisions, askModel);
  saveCases(sessions, cases);
  const pinned = pinnedCases(sessions);
  const all = [...cases.filter((c) => c.label), ...pinned];
  if (!all.length) return { skipped: "no labelled cases yet" };
  // 2. the file as it is
  let best = { text: base, ...(await score(base, all, { decide })) };
  const start = { right: best.right, of: best.of };
  const pinnedOk = new Set(pinned.filter((c) => isRight(c, best.results)).map((c) => c.id));
  say({ what: "start", cases: cases.filter((c) => c.label).length, pinned: pinned.length, right: best.right, of: best.of });
  // 3. edits, each kept only if it helps and breaks no pinned case
  const kept = [];
  const tried = [];
  for (let n = 0; n < tries && Date.now() - began < budgetMs; n++) {
    const wrong = all.flatMap((c) => Object.entries(c.label || {}).filter(([q, o]) => (best.results[c.id] || {})[q] !== undefined && best.results[c.id][q] !== o).map(([q, o]) => ({ case: c, q, want: o, got: best.results[c.id][q] })));
    if (!wrong.length) break;
    let edit;
    let text;
    try {
      edit = await propose(best.text, wrong, askModel, { tried });
      text = applyEdit(best.text, edit);
    } catch (e) {
      say({ what: "no edit", why: e.message });
      continue;
    }
    const s = await score(text, all, { decide });
    // an added option: the cases that moved to it, judged again (their labels predate it)
    const relabel = {};
    if (edit.op === "add" && !s.problems.length) {
      const moved = all.filter((c) => !c.pinned && c.label?.[edit.decision] && c.label[edit.decision] !== edit.option && s.results[c.id]?.[edit.decision] === edit.option);
      const better = moved.length ? await rejudge(moved, edit, parse(text).decisions, askModel) : new Set();
      for (const c of moved) if (better.has(c.id)) relabel[c.id] = { ...c.label, [edit.decision]: edit.option };
      Object.assign(s, tally(all, s.results, relabel));
    }
    const broke = pinned.filter((c) => pinnedOk.has(c.id) && !isRight(c, s.results)).map((c) => c.context.latest_message);
    const better = !s.problems.length && !broke.length && s.right > best.right;
    say({ what: better ? "kept" : "discarded", edit: describe(edit), why: edit.why, right: s.right, of: s.of, was: best.right, relabelled: Object.keys(relabel).length, broke, problems: s.problems });
    if (better) {
      for (const c of all) if (relabel[c.id]) c.label = relabel[c.id];
      best = { text, ...s };
      kept.push(describe(edit));
    } else tried.push(`${describe(edit)} (${s.problems.length ? "the file would not read" : broke.length ? `broke: ${broke.map((b) => `"${cut(b, 60)}"`).join(", ")}` : `${s.right} of ${s.of}, not better`})`);
  }
  const result = { cases: cases.filter((c) => c.label).length, pinned: pinned.length, from: start, to: { right: best.right, of: best.of }, kept, tried: tried.length, seconds: Math.round((Date.now() - began) / 1000) };
  // 4. the best, into his file
  if (kept.length && !dry) promote({ me, text: best.text, kept, from: start, to: result.to, diary, mail, deliver, appendDiary, now });
  saveCases(sessions, cases);
  say({ what: "end", dry, ...result });
  return result;
}

// His file, with what changed noted in it; the one before kept; the Diary and his Mail told.
export function promote({ me, text, kept, from, to, diary, mail, deliver, appendDiary, now = new Date() }) {
  const file = join(me, "decisions.md");
  const history = join(me, ".decisions-history");
  mkdirSync(history, { recursive: true });
  const stampIso = now.toISOString().replace(/[:.]/g, "-");
  writeFileSync(join(history, `${stampIso}.md`), readFileSync(file, "utf8"));
  const day = now.toISOString().slice(0, 10);
  const note = `# Learned ${day} (${from.right} of ${from.of} cases right before, ${to.right} after): ${kept.join("; ")}.`;
  const lines = text.split("\n");
  const first = lines.findIndex((l) => /^##\s+/.test(l));
  let at = first < 0 ? lines.length : first;
  while (at > 0 && !lines[at - 1].trim()) at--;
  lines.splice(at, 0, note);
  writeFileSync(file, lines.join("\n"));
  const words = `the decision file learned: ${kept.join("; ")} (${from.right} of ${from.of} cases right before, ${to.right} of ${to.of} after; the file before is in Me/.decisions-history/${stampIso}.md)`;
  if (appendDiary && diary) appendDiary(diary, words);
  if (deliver && mail)
    deliver(mail, {
      subject: "What the decision file learned",
      from: "its own: the nightly pass",
      body: `${now.getHours() < 7 ? "Last night" : "Today"} I tried your decision file (Me/decisions.md) against ${to.of} answers from your real messages and the pinned examples, and kept ${kept.length === 1 ? "one change" : `${kept.length} changes`} that made more of them come out right without breaking a pinned one:\n\n${kept.map((k) => `- ${k}`).join("\n")}\n\nRight before: ${from.right} of ${from.of}. After: ${to.right} of ${to.of}. The file before is kept in Me/.decisions-history/${stampIso}.md; say if you want it back.`,
    });
  return note;
}

