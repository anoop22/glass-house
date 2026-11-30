// The memory check (MM-8), after Sage's: questions from its own past, each answered with the file
// and line where it found the answer, then scored. Runs inside its computer:
//   node house/memory-check.mjs [--n 12] [--seed 23]
//
// 1. Sources are picked by code from its real files: facts in Me/what-i-know.md (current and
//    retired), lines in the Diary (what Anoop asked, what it said, learned or noted), and Anoop's
//    own words in its conversations (Sessions/). Each source is a file and a line: the gold.
// 2. A cheap model turns each source line into a question about its past and a short answer.
// 3. pi answers each question as itself (its Me/ files as context, as in every run), with only
//    read-only tools on its Desktop, and must say which file and line it found the answer in.
// 4. Scored: the answer is judged against the gold by the model; the citation is checked by code
//    (the cited line exists) and by the model (that line holds the answer).
// Writes ~/House/memory-check/<time>.json and .md. Every model call is in the nightly log.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DAY_FILE, day, parseFacts, textOf } from "./memory.mjs";
import { ask, charge, env, log, mayCall, spent } from "./nightly.mjs";
import { parseJson } from "./dream.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DESK = resolve(env.diary, "..");
const opt = (k, d) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : d);

// a small seeded random, so a check can be run again on the same questions
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const pick = (xs, n, r) => {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(r() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a.slice(0, n);
};

// Lines worth asking about, with where they are.
export function sources(desk) {
  const out = { facts: [], diary: [], sessions: [] };
  const facts = join(desk, "Me/what-i-know.md");
  if (existsSync(facts))
    for (const f of parseFacts(readFileSync(facts, "utf8")))
      out.facts.push({ file: "Me/what-i-know.md", line: f.line, text: `${f.from}${f.until ? ` until ${f.until}` : ""}: ${f.text}` });
  const dd = join(desk, "Diary");
  for (const n of existsSync(dd) ? readdirSync(dd).filter((n) => DAY_FILE.test(n)).sort() : []) {
    readFileSync(join(dd, n), "utf8")
      .split("\n")
      .forEach((l, i) => {
        // the lines that carry something to remember; not single steps or test chatter
        if (!/^- \d\d:\d\d (Anoop asked|said|learned|noted|no longer true|got wrong|wrote a skill|dream)/.test(l)) return;
        if (/reply with just|code word|2 plus 3|colour of the sky|padding|builder'?s (test|check)/i.test(l)) return;
        if (l.length < 40) return;
        out.diary.push({ file: `Diary/${n}`, line: i + 1, text: `(${n.slice(0, 10)}) ${l.slice(2).replace(/\s*\[Sessions\/[^\]]+\]$/, "")}` });
      });
  }
  const sd = join(desk, "Sessions");
  for (const n of existsSync(sd) ? readdirSync(sd).filter((n) => n.endsWith(".jsonl")).sort() : []) {
    readFileSync(join(sd, n), "utf8")
      .split("\n")
      .forEach((l, i) => {
        if (!l.includes('"role":"user"')) return;
        try {
          const e = JSON.parse(l);
          const t = textOf(e.message?.content).replace(/\s+/g, " ").trim();
          if (t.length < 25 || /reply with just|2 plus 3|sky|builder'?s (test|check)|padding/i.test(t)) return;
          // its own day (local time, as the Diary), not the UTC date in the timestamp
          out.sessions.push({ file: `Sessions/${n}`, line: i + 1, said: t, text: `(${e.timestamp ? day(new Date(e.timestamp)) : "?"}) Anoop wrote: ${t.slice(0, 400)}` });
        } catch {}
      });
  }
  // a request sent three or more times is a drill (a test run again and again), not something to remember
  const key = (t) => t.replace(/^\(\S+\) /, "").replace(/^\d\d:\d\d /, "").replace(/\s+/g, " ").toLowerCase();
  const count = new Map();
  for (const x of [...out.diary, ...out.sessions]) count.set(key(x.said || x.text), (count.get(key(x.said || x.text)) || 0) + 1);
  const asked = (x) => /Anoop asked: "(.*)"/.exec(x.text)?.[1];
  const drill = new Set([...count].filter(([, c]) => c >= 3).map(([k]) => k));
  const isDrill = (x) => drill.has(key(x.said || x.text)) || (asked(x) && [...drill].some((k) => k.includes(asked(x).toLowerCase().slice(0, 60))));
  out.diary = out.diary.filter((x) => !isDrill(x));
  out.sessions = out.sessions.filter((x) => !isDrill(x)).map(({ said, ...x }) => x);
  return out;
}

const WHO = "You are the agent who lives in this computer, a Mac Anoop gave you to work on; Anoop is the person you work for.";

async function makeQuestions(picked) {
  const list = picked.map((s, i) => `${i + 1}. [${s.file}:${s.line}] ${s.text}`).join("\n");
  const text = await ask(
    `${WHO}\n\nBelow are lines from your own files. For each, write one question someone could ask you about your past ` +
      `(what happened, what Anoop said or wants, what is true now, or when something was), whose answer is in that line, ` +
      `and the short correct answer. Ask it as Anoop would, without quoting the line or naming the file. Answer with JSON ` +
      `only: {"questions":[{"n":1,"question":"...","answer":"..."}]}\n\n${list}`,
    { what: "check: questions", thinking: "low" },
  );
  const qs = parseJson(text).questions || [];
  return picked.map((s, i) => {
    const q = qs.find((x) => Number(x.n) === i + 1) || qs[i] || {};
    return { ...s, question: String(q.question || "").trim(), gold: String(q.answer || "").trim() };
  });
}

// pi as itself: its Me/ files as context (house/pi-ext/me.ts), read-only tools, no session kept.
function answer(question) {
  mayCall();
  return new Promise((done) => {
    const args = [
      env.piCli, "-p", "--mode", "json", "--no-session", "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp",
      "-e", join(ROOT, "house/pi-ext/me.ts"),
      "--tools", "read,bash,ls,find,grep",
      "--model", env.model, "--thinking", "low",
      `This is a memory check: a question about your own past. Find the answer in your own files on this Desktop ` +
        `(Diary/ day by day, with roll-ups beside them; Me/; Sessions/ holds every conversation). Search them (grep is ` +
        `quickest), read what you find, and answer only from them; do not change any file. If they don't hold the answer, ` +
        `say so. End with one line of JSON: {"answer":"...","file":"<path from the Desktop, like Diary/2026-11-22.md>",` +
        `"line":<line number>}\n\nQuestion: ${question}`,
    ];
    const child = spawn(process.execPath, args, {
      cwd: DESK,
      env: { ...process.env, PI_CODING_AGENT_DIR: env.piAgentDir, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0", GLASS_HOUSE_ME: env.me },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", () => {});
    const t = setTimeout(() => child.kill("SIGKILL"), 240000);
    child.on("exit", () => {
      clearTimeout(t);
      let last = null;
      let steps = 0;
      let cost = 0;
      let input = 0;
      let output = 0;
      for (const l of out.split("\n")) {
        try {
          const r = JSON.parse(l);
          if (r.type === "tool_execution_start") steps++;
          if (r.type === "message_end" && r.message?.role === "assistant") {
            last = r.message;
            charge("memory check: answer", r.message);
            cost += r.message.usage?.cost?.total || 0;
            input += r.message.usage?.input || 0;
            output += r.message.usage?.output || 0;
          }
        } catch {}
      }
      spent.calls++;
      spent.cost += cost;
      spent.input += input;
      spent.output += output;
      log({ what: "check: answer", model: env.model, input, output, cost, steps });
      const text = textOf(last?.content).trim();
      let got = {};
      try {
        got = parseJson(text.slice(text.lastIndexOf("{\"answer\"") >= 0 ? text.lastIndexOf("{\"answer\"") : 0));
      } catch {}
      done({ said: text.slice(-600), answer: String(got.answer || ""), cfile: String(got.file || ""), cline: Number(got.line) || null, steps });
    });
  });
}

// The cited line, if it exists (paths are taken from the Desktop; a full path is made relative).
export function citedLine(desk, file, line) {
  if (!file || !line) return null;
  let rel = file.replace(/^~\/Desktop\//, "").replace(/^\/Users\/[^/]+\/Desktop\//, "");
  if (rel.startsWith("/")) rel = relative(desk, rel);
  const p = join(desk, rel);
  if (rel.startsWith("..") || !existsSync(p)) return null;
  const l = readFileSync(p, "utf8").split("\n")[line - 1];
  return l == null ? null : { file: rel, line, text: l.length > 1500 ? l.slice(0, 1500) + "…" : l };
}

async function judge(rows) {
  const list = rows
    .map((r, i) => `${i + 1}. Question: ${r.question}\n   Correct answer: ${r.gold}\n   Given answer: ${r.answer || "(none)"}\n   Cited line: ${r.cited ? `${r.cited.file}:${r.cited.line}: ${r.cited.text}` : "(none, or it does not exist)"}`)
    .join("\n");
  const text = await ask(
    `You are grading a memory check. For each item: "correct" is true if the given answer says the same as the correct ` +
      `answer (wording may differ; missing the key point or adding a wrong one is false). "cited" is true if the cited ` +
      `line itself holds the answer. Answer with JSON only: {"grades":[{"n":1,"correct":true,"cited":true,"note":"..."}]}\n\n${list}`,
    { what: "check: judge", thinking: "low" },
  );
  return parseJson(text).grades || [];
}

async function main() {
  const n = Number(opt("--n", 12));
  const r = rng(Number(opt("--seed", 23)));
  const src = sources(DESK);
  // a third from each kind, as far as each has lines
  const k = Math.ceil(n / 3);
  let picked = [...pick(src.facts, Math.min(k, src.facts.length), r), ...pick(src.sessions, k, r)];
  picked = [...picked, ...pick(src.diary, n - picked.length, r)];
  const qs = (await makeQuestions(picked)).filter((q) => q.question && q.gold);
  const rows = [];
  for (const q of qs) {
    const a = await answer(q.question);
    rows.push({ ...q, ...a, cited: citedLine(DESK, a.cfile, a.cline) });
  }
  const grades = await judge(rows);
  rows.forEach((row, i) => {
    const g = grades.find((x) => Number(x.n) === i + 1) || grades[i] || {};
    row.correct = g.correct === true;
    row.citedOk = !!row.cited && g.cited === true;
    row.note = g.note || "";
  });
  const right = rows.filter((x) => x.correct).length;
  const cited = rows.filter((x) => x.citedOk).length;
  const at = new Date();
  const stamp = at.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = join(homedir(), "House/memory-check");
  mkdirSync(dir, { recursive: true });
  const result = { at: at.toISOString(), model: env.model, seed: Number(opt("--seed", 23)), sources: { facts: src.facts.length, diary: src.diary.length, sessions: src.sessions.length }, right, cited, of: rows.length, spent: { ...spent }, rows };
  writeFileSync(join(dir, `${stamp}.json`), JSON.stringify(result, null, 1));
  const md = [
    `# Memory check, ${at.toISOString().slice(0, 16).replace("T", " ")} UTC`,
    "",
    `**${right} of ${rows.length} answered right; ${cited} of ${rows.length} cited a line that holds the answer.** Model ${env.model}; ` +
      `${spent.calls} model runs, $${spent.cost.toFixed(4)}. Questions made from ${src.facts.length} facts, ${src.diary.length} Diary lines and ` +
      `${src.sessions.length} of Anoop's messages (seed ${result.seed}).`,
    "",
    ...rows.map(
      (x, i) =>
        `${i + 1}. ${x.correct ? "right" : "WRONG"}, ${x.citedOk ? "cited" : "NOT CITED"}. **${x.question}**\n` +
          `   - from ${x.file}:${x.line}; correct answer: ${x.gold}\n` +
          `   - its answer: ${x.answer || "(none)"}; cited ${x.cited ? `${x.cited.file}:${x.cited.line}` : `${x.cfile || "-"}:${x.cline ?? "-"} (no such line)`} (${x.steps} steps)` +
          `${x.note ? `\n   - judge: ${x.note}` : ""}`,
    ),
    "",
  ].join("\n");
  writeFileSync(join(dir, `${stamp}.md`), md);
  console.log(md);
}

if (import.meta.url === `file://${process.argv[1]}`) main();
