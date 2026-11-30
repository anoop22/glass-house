// Anoop's model choices, in one plain file he edits himself: ~/Glass House/models.txt on the Mac.
// The keeper keeps a copy of it inside its computer in step both ways (vm/keeper.mjs); the house
// reads that copy at the start of every run, checks each line, and writes what each job is to use
// now (models.resolved.json beside it), which every job reads: the chat, the screen work, the
// nightly pass and the specialists. The Settings sheet writes its choice into the same file.
//
//   chat: openrouter/z-ai/glm-5.3-flash, high      <job>: <model>[, <reasoning level>]
//   # anything after a # is a note: what he has learned about models; pi is given the notes
//
// A line it cannot read, or a model its provider does not offer, is said plainly in the chat, and
// that job keeps its last good choice. Nothing here guesses: an unknown job is a problem too.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
// the chat's reasoning picked per run by the decision model (house/decide.mjs, Me/decisions.md)
export const AUTO = "auto";

// The jobs, how each is written in the file, and what kind of model it takes.
export const JOBS = {
  chat: { kind: "pi", words: "the chat (pi itself)" },
  screen: { kind: "pi", words: "pi's screen work (look, click, type)" },
  nightly: { kind: "pi", words: "the nightly pass (roll-ups, dreaming, the memory check)" },
  wake: { kind: "pi", words: "deciding what to do when it wakes by itself (work, speak or rest)" },
  watch: { kind: "pi", words: "the watches' looks at Gmail, X and Reddit" },
  // kept off the chat's model: a local chat model may serve one request at a time (Inkling, 28 Nov)
  chores: { kind: "pi", words: "the small jobs behind the chat: naming conversations, the note of where things stand" },
  "claude-code": { kind: "claude", words: "Claude Code, when pi hands it work" },
  codex: { kind: "codex", words: "Codex, when pi hands it work" },
  agy: { kind: "agy", words: "Antigravity (agy), when pi hands it work" },
};
const ALIASES = { "claude code": "claude-code", claude: "claude-code", antigravity: "agy", gemini: "agy", "nightly pass": "nightly", watches: "watch", waking: "wake", "small jobs": "chores" };
export const jobOf = (word) => {
  const w = String(word).trim().toLowerCase().replace(/\s+/g, " ");
  return JOBS[w] ? w : ALIASES[w] || null;
};
// how a job is written in the file
const LABEL = { "claude-code": "claude code" };
const label = (job) => LABEL[job] || job;

// Read the file's words. Lines are "job: model[, level]"; "#" starts a note (a whole line, or the
// rest of a line). Returns the choices, the notes, and the lines it could not read.
export function parse(text) {
  const choices = {};
  const notes = [];
  const problems = [];
  String(text || "")
    .split("\n")
    .forEach((raw, i) => {
      const hash = raw.indexOf("#");
      const note = hash >= 0 ? raw.slice(hash + 1).trim() : "";
      if (note) notes.push(note);
      const line = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
      if (!line) return;
      const m = line.match(/^([^:]+):\s*(.*)$/);
      if (!m) return problems.push({ line: i + 1, text: raw.trim(), why: `I can't read line ${i + 1} ("${raw.trim()}"). Write it as "job: model", for example "chat: openrouter/z-ai/glm-5.3-flash, high".` });
      // the judge's model is set on the Mac only (vm/keeper.mjs), so pi can't weaken it by editing here
      if (/^judge$/i.test(m[1].trim())) return problems.push({ line: i + 1, text: raw.trim(), why: `Line ${i + 1} (judge): the judge's model is set on your Mac, in ~/Glass House/judge.txt, where its computer can't change it. This line is ignored.` });
      const job = jobOf(m[1]);
      if (!job) return problems.push({ line: i + 1, text: raw.trim(), why: `Line ${i + 1} names a job I don't know, "${m[1].trim()}". The jobs are: ${Object.keys(JOBS).map(label).join(", ")}.` });
      const [model, level, ...extra] = m[2].split(",").map((s) => s.trim());
      if (!model) return problems.push({ line: i + 1, job, text: raw.trim(), why: `Line ${i + 1} (${label(job)}) has no model after the colon.` });
      if (extra.length || /\s/.test(model)) return problems.push({ line: i + 1, job, text: raw.trim(), why: `I can't read line ${i + 1} (${label(job)}): "${m[2]}". Write the model, then optionally a comma and a reasoning level.` });
      if (level && level.toLowerCase() !== AUTO && !LEVELS.includes(level.toLowerCase())) return problems.push({ line: i + 1, job, text: raw.trim(), why: `Line ${i + 1} (${label(job)}): "${level}" is not a reasoning level. The levels are: ${AUTO}, ${LEVELS.join(", ")}.` });
      if (choices[job]) problems.push({ line: i + 1, job, text: raw.trim(), why: `${label(job)} is chosen twice; line ${i + 1} is the one used.` });
      choices[job] = { model, ...(level ? { thinking: level.toLowerCase() } : {}), line: i + 1 };
    });
  return { choices, notes, problems };
}

// Set one job's line in the file's words, keeping every other line and note as it is (the
// Settings sheet does this). The line is replaced where it is, or added after the last choice.
export function setLine(text, job, { model, thinking }) {
  const lines = String(text || "").split("\n");
  const value = `${label(job)}: ${model}${thinking ? `, ${thinking}` : ""}`;
  let at = -1;
  let lastChoice = -1;
  lines.forEach((raw, i) => {
    const line = raw.split("#")[0].trim();
    const m = line.match(/^([^:]+):/);
    if (!m || !jobOf(m[1])) return;
    lastChoice = i;
    if (jobOf(m[1]) === job) at = i;
  });
  if (at >= 0) {
    const hash = lines[at].indexOf("#");
    lines[at] = value + (hash >= 0 ? "  " + lines[at].slice(hash) : "");
  } else lines.splice(lastChoice + 1, 0, value);
  return lines.join("\n");
}

// The file as first written, from what is in use today (and the newest models for the specialists).
export function seedText({ chat, chatThinking, screen, nightly }) {
  return `# Which model does which job: Anoop's file and mine. He edits it here (Me/models.txt), or asks me to.
# One line per job: "job: model" (and for pi's own jobs, a comma and a reasoning level). Save, and it holds from the next run. A line that can't be used is said
# in the chat, and that job keeps its last good choice. Lines starting with # are notes: pi reads
# them when it picks a specialist or a model.

chat: ${chat}${chatThinking ? `, ${chatThinking}` : ""}
screen: ${screen}
nightly: ${nightly}
wake: ${nightly}
watch: ${screen}
chores: ${nightly}
claude code: claude-sonnet-5-5
codex: gpt-6.2-sol
agy: gemini-4-neon-medium

# Claude Code: claude-sonnet-5-5 by default; claude-haiku-5-5 for small quick tasks; claude-opus-5-5 for the hardest work.
# Codex: gpt-6.2-sol is the newest go-to; gpt-6.2-astra for complex work.
# agy: Gemini 4 Neon is Google's newest and agy's own default; -low / -medium / -high / -xhigh set its thinking.
`;
}

// ---------------------------------------------------------------- what each provider offers
// pi's own models come from pi (the house asks it); the specialists' from each CLI.
const HOME = homedir();
export function codexModels(file = join(HOME, ".codex/models_cache.json")) {
  try {
    const d = JSON.parse(readFileSync(file, "utf8"));
    const list = Array.isArray(d) ? d : d.models || [];
    return list.map((m) => m.slug || m.id).filter(Boolean);
  } catch {
    return null;
  }
}
let agyCache = { at: 0, list: null };
export function agyModels(bin = join(HOME, ".local/bin/agy"), maxAgeMs = 3600_000) {
  if (agyCache.list && Date.now() - agyCache.at < maxAgeMs) return Promise.resolve(agyCache.list);
  return new Promise((ok) =>
    execFile(bin, ["models"], { timeout: 30000 }, (e, out) => {
      const list = String(out || "")
        .split("\n")
        .map((l) => l.split(/\s/)[0])
        .filter((w) => /^[a-z0-9][a-z0-9.-]+$/.test(w));
      if (list.length) agyCache = { at: Date.now(), list };
      ok(list.length ? list : agyCache.list);
    }),
  );
}

// Is this model offered for this job? Returns null when it is, or why not, in words. `offers`
// holds what each provider says it has; a list that could not be had is not guessed at.
export function check(job, choice, offers) {
  const kind = JOBS[job].kind;
  const m = choice.model;
  if (kind === "pi") {
    const slash = m.indexOf("/");
    if (slash < 1) return `${label(job)}: "${m}" should be provider/model, like openrouter/z-ai/glm-5.3-flash.`;
    const found = offers.pi?.find((x) => `${x.provider}/${x.id}` === m);
    if (offers.pi && !found) return `${label(job)}: ${m.slice(0, slash)} doesn't offer "${m.slice(slash + 1)}" (not in pi's model list).`;
    if (choice.thinking === AUTO) {
      if (job !== "chat") return `${label(job)}: auto is for the chat, where the decision model picks each run's level; give ${label(job)} a level of its own.`;
      if (found?.levels && found.levels.length < 2) return `${label(job)}: ${m.slice(slash + 1)} doesn't reason, so there is no level for auto to pick.`;
      return null;
    }
    // pi would quietly use another level; say so instead
    if (choice.thinking && found?.levels && !found.levels.includes(choice.thinking)) return `${label(job)}: ${m.slice(slash + 1)} doesn't take the reasoning level "${choice.thinking}"; it takes ${found.levels.join(", ")}.`;
    return null;
  }
  if (choice.thinking) return `${label(job)}: a reasoning level goes in the model's name for this app, not after a comma.`;
  if (kind === "codex" && offers.codex && !offers.codex.includes(m)) return `codex: Codex doesn't offer "${m}". It offers: ${offers.codex.join(", ")}.`;
  if (kind === "agy" && offers.agy && !offers.agy.includes(m)) return `agy: Antigravity doesn't offer "${m}". It offers: ${offers.agy.join(", ")}.`;
  // Claude Code's models as it last named them (house/cli/claude-models.sh); its short names always work
  const short = /^(opus|sonnet|haiku|fable)(\[1m\])?$/.test(m);
  if (kind === "claude" && offers.claude?.length && !short && !offers.claude.includes(m.replace(/\[1m\]$/, ""))) return `claude code: Claude Code doesn't offer "${m}". It offers: ${offers.claude.join(", ")} (or opus, sonnet, haiku, fable).`;
  if (kind === "claude" && !/^(claude-[a-z0-9.-]+|opus|sonnet|haiku|fable)(\[1m\])?$/.test(m)) return `claude code: "${m}" is not a Claude model name (like claude-sonnet-5-5).`;
  return null;
}

// ---------------------------------------------------------------- resolving
// Read the file, check every line, and settle what each job uses: its line when the line is good,
// else its last good choice. Writes the result (and the last good choices) beside the file.
export function resolve({ file, resolvedFile, offers, fallback = {} }) {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {}
  const { choices, notes, problems } = parse(text);
  let before = {};
  try {
    before = JSON.parse(readFileSync(resolvedFile, "utf8")).jobs || {};
  } catch {}
  const jobs = {};
  for (const job of Object.keys(JOBS)) {
    const c = choices[job];
    const why = c ? check(job, c, offers) : null;
    if (c && !why) jobs[job] = { model: c.model, ...(c.thinking ? { thinking: c.thinking } : {}) };
    else {
      if (why) problems.push({ line: c.line, job, why });
      const keep = before[job] || fallback[job];
      if (keep) jobs[job] = keep;
      if (why && keep) problems.at(-1).why += ` Keeping ${keep.model} for ${label(job)}.`;
      if (!c && !why && keep) problems.push({ job, why: `There is no line for ${label(job)}; keeping ${keep.model}.` });
    }
  }
  // a job on a model pi prices at nothing (one served on his own Mac) is marked free, so the passes that read
  // this file (the nightly one) count it without holding it to a dollar allowance, as the chat does (29 Nov:
  // the nightly pass on Inkling was refused two nights running for want of a "mac-studio" allowance)
  for (const j of Object.values(jobs)) {
    delete j.free;
    const c = offers.pi?.find((m) => `${m.provider}/${m.id}` === j.model)?.cost;
    if (c && !c.input && !c.output) j.free = true;
  }
  const out = { at: new Date().toISOString(), file, jobs, notes, problems: problems.map((p) => p.why) };
  mkdirSync(dirname(resolvedFile), { recursive: true });
  writeFileSync(resolvedFile + ".tmp", JSON.stringify(out, null, 2) + "\n");
  renameSync(resolvedFile + ".tmp", resolvedFile);
  return out;
}

// What a job uses now, as last settled (the screen work, the specialists and the nightly pass read
// this; the house settles it at the start of every run).
export function chosen(resolvedFile, job) {
  try {
    return JSON.parse(readFileSync(resolvedFile, "utf8")).jobs?.[job] || null;
  } catch {
    return null;
  }
}
export function notesOf(resolvedFile) {
  try {
    const r = JSON.parse(readFileSync(resolvedFile, "utf8"));
    return { notes: r.notes || [], jobs: r.jobs || {} };
  } catch {
    return { notes: [], jobs: {} };
  }
}

// Write the file whole (a reader never sees half of it).
export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", text);
  renameSync(file + ".tmp", file);
}
export const mtimeOf = (file) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};
export const exists = existsSync;

// His model choices and notes as pi is told them before every run (house/pi-ext/specialists.ts), or loaded
// on demand when every message starts empty (load_context "the models"): a Settings change would
// otherwise change the prompt.
export function modelsNote(resolvedFile) {
  const { notes, jobs } = notesOf(resolvedFile);
  if (!Object.keys(jobs).length && !notes.length) return null;
  const lines = Object.entries(jobs).map(([job, c]) => `- ${job}: ${c.model}${c.thinking ? `, ${c.thinking}` : ""}`);
  return `# Anoop's model choices\n\nWhich model does which job, from his own file (Me/models.txt on your Desktop; he edits it, or asks you to). hand_over uses his choice for each app unless you name another; go by his notes.\n\n${lines.join("\n")}${notes.length ? `\n\nHis notes:\n${notes.map((n) => `- ${n}`).join("\n")}` : ""}\n`;
}
