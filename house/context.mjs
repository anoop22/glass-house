// Every message starts empty (28 Nov, Anoop: "every chat starts empty and we give it tools to add to its
// context 1. soul 2. user.md, 3. summary 4. last 2-3 and whatever else we are seeding ... and decision model
// helps"). Before each run the decision model (house/decide.mjs, his Me/decisions.md) names what this
// message needs; the house loads exactly that in front of it, and Glass House loads more itself if it
// wants (the load_context tool) or searches everything said before (recall_words, recall_meaning).
//
// What can be loaded, by name (his decisions file uses the same names):
//   Me/<file>.md, Watches/<file>.md   one of his files (Me/ files held to their caps, house/memory.mjs)
//   the note                          the house's note of where this conversation stands
//   recent N                          the last N exchanges before this message
//   recall                            the passages from earlier talk that best match this message
//   the library                       what is in his Library (counts, sites, his interests)
//   the models                        which model does which job, and his notes on models
//   the team                          the members it can give work to (Team/ on its Desktop)
//   the skills                        its skills in Me/how-to (those it wrote or he said yes to), to read
//
// The loaded parts go in a fixed order, the ones that change least first (his files, then the note, the
// recent talk, recall), so a model's prefix cache keeps as much as it can from one message to the next.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { capped } from "./memory.mjs";
import { readNote, startsRun } from "./recall.mjs";
import { libraryNote } from "./library-note.mjs";
import { modelsNote } from "./models-file.mjs";
import { teamContext } from "./team.mjs";
import { skillStates } from "./skills-gate.mjs";
import { formatSkillsForPrompt, loadSkillsFromDir } from "@earendil-works/pi-coding-agent";

// who it is first, then what it knows (the order house/pi-ext/me.ts gives the files)
const ME_ORDER = ["soul.md", "about-anoop.md", "what-i-know.md", "things-i-got-wrong.md", "dreams.md"];
const MAX_RECENT = 8;

// A name as written in his file, or null when it names nothing that can be loaded.
export function specOf(raw) {
  const s = String(raw || "").trim();
  if (/^none$/i.test(s)) return { kind: "none", name: "none" };
  if (/^the note$/i.test(s)) return { kind: "note", name: "the note" };
  if (/^recall$/i.test(s)) return { kind: "recall", name: "recall" };
  if (/^the library$/i.test(s)) return { kind: "library", name: "the library" };
  if (/^the models$/i.test(s)) return { kind: "models", name: "the models" };
  if (/^the team$/i.test(s)) return { kind: "team", name: "the team" };
  if (/^the skills$/i.test(s)) return { kind: "skills", name: "the skills" };
  const r = s.match(/^recent\s+(\d+)$/i);
  if (r) {
    const n = Math.max(1, Math.min(MAX_RECENT, Number(r[1])));
    return { kind: "recent", n, name: `recent ${n}` };
  }
  const f = s.match(/^(Me|Watches)\/([^/]+\.md)$/i);
  if (f) {
    const dir = /^me$/i.test(f[1]) ? "Me" : "Watches";
    return { kind: "file", dir, file: f[2], name: `${dir}/${f[2]}` };
  }
  return null;
}

// "a, b, c" in his file: the names, and the ones it could not read.
export function specsOf(line) {
  const parts = String(line || "").split(",").map((s) => s.trim()).filter(Boolean);
  return { specs: parts.map(specOf).filter(Boolean), unknown: parts.filter((p) => !specOf(p)) };
}

const rank = (s) => {
  if (s.kind === "file" && s.dir === "Me") return [0, (ME_ORDER.indexOf(s.file) + 1 || 99), s.file];
  if (s.kind === "file") return [1, 0, s.file];
  return [{ team: 2, skills: 2, models: 2, library: 2, note: 3, recent: 4, recall: 5 }[s.kind] ?? 6, 0, s.name];
};
const byRank = (a, b) => {
  const x = rank(a);
  const y = rank(b);
  return x[0] - y[0] || x[1] - y[1] || String(x[2]).localeCompare(String(y[2]));
};

// The names to load, once each, in their order; of two "recent" the larger wins.
export function ordered(names) {
  const seen = new Map();
  for (const n of names) {
    const s = typeof n === "string" ? specOf(n) : n;
    if (!s || s.kind === "none") continue;
    const key = s.kind === "recent" ? "recent" : s.name;
    if (s.kind === "recent" && seen.has(key) && seen.get(key).n >= s.n) continue;
    seen.set(key, s);
  }
  return [...seen.values()].sort(byRank);
}

// Everything that can be loaded now, for the tool's description and the house's API.
export function available({ me, watches }) {
  const md = (dir) => (dir && existsSync(dir) ? readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith(".")) : []);
  const mine = md(me).sort((a, b) => (ME_ORDER.indexOf(a) + 1 || 99) - (ME_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  return [...mine.map((n) => `Me/${n}`), ...md(watches).sort().map((n) => `Watches/${n}`), "the library", "the models", "the team", "the skills", "the note", "recent N (1 to 8)", "recall"];
}

// The skills it may use, as pi lists them (the same gate as house/pi-ext/skills.ts: its own, or his yes for
// what they say now); read through codemode, so the text names no tool.
function skillsText(dir) {
  if (!dir || !existsSync(dir)) return null;
  const allowed = new Set(skillStates(dir).filter((s) => s.status !== "held").map((s) => s.dir));
  const skills = loadSkillsFromDir({ dir, source: "path" }).skills.filter((k) => allowed.has(k.baseDir));
  return formatSkillsForPrompt(skills, "indirect").trim() || null;
}

// The runs of a conversation's saved entries, oldest first, each as the recent exchanges show it.
export function runsOf(entries) {
  const msgs = entries.filter((e) => e?.type === "message").map((e) => e.message);
  const starts = [];
  msgs.forEach((m, i) => startsRun(msgs, i) && starts.push(i));
  return starts.map((s, k) => exchangeText(msgs.slice(s, starts[k + 1] ?? msgs.length)));
}

// One exchange as the recent exchanges show it, in the order it happened: who started it, what it thought
// as it worked, what it used, what he added meanwhile, and its reply (29 Nov, Anoop: "send last 2-3
// messages as well as thinking traces"). He reads its thinking as it works and answers it: his "its 1." was
// "possibility 1" of a list in its thinking, which a reply alone does not show. Its latest thinking counts
// most, so a long run keeps the end of it. A deep research run is its own work: only its question, his
// words to it and its last reply are shown, not its thinking or its steps.
const HINT = /\n\n\[From the decision model:[\s\S]*\]\s*$/;
const RESEARCH = /^\[deep research:/;
const THINKING_KEPT = 3000;
const textIn = (content) => (typeof content === "string" ? content : (content || []).filter((c) => c?.type === "text").map((c) => c.text).join("\n")).trim();
const opener = (t) => (RESEARCH.test(t) ? "The house (deep research)" : /^\[woke:/.test(t) ? "The house (you woke)" : /^\[keep going:/.test(t) ? "The house (carrying on)" : "Anoop");
export function exchangeText(msgs) {
  const first = textIn(msgs[0]?.content).replace(HINT, "");
  const research = RESEARCH.test(first);
  const steps = [];
  let reply = "";
  for (const m of msgs.slice(1)) {
    if (m?.role === "user") {
      const t = textIn(m.content).replace(HINT, "");
      if (t && !RESEARCH.test(t)) steps.push({ kind: "him", text: t.slice(0, 1000) });
    } else if (m?.role === "assistant") {
      for (const c of m.content || []) {
        if (research) continue;
        if (c.type === "thinking" && c.thinking?.trim()) steps.push({ kind: "thought", text: c.thinking.trim() });
        if (c.type === "toolCall") steps.push({ kind: "tool", text: `${c.name} ${JSON.stringify(c.arguments || {}).slice(0, 120)}` });
      }
      const t = textIn(m.content);
      if (t) reply = t;
    }
  }
  // the thinking kept from the end back, the last thought cut at its start if it is longer than all of it
  let room = THINKING_KEPT;
  let dropped = false;
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    if (s.kind !== "thought") continue;
    if (room <= 0) {
      s.drop = dropped = true;
    } else if (s.text.length > room) {
      s.text = `…${s.text.slice(-room)}`;
      room = 0;
    } else room -= s.text.length;
  }
  const lines = [`${opener(first)}: ${research ? first.split("\n")[0].slice(0, 300) : first.slice(0, 2500)}`];
  if (dropped) lines.push("(your earlier thinking in this exchange left out)");
  for (const s of steps) {
    if (s.drop) continue;
    if (s.kind === "him") lines.push(`Anoop, while you worked: ${s.text}`);
    if (s.kind === "thought") lines.push(`You thought: ${s.text}`);
    if (s.kind === "tool") lines.push(`You used: ${s.text}`);
  }
  if (reply) lines.push(`You replied: ${reply.slice(0, 3000)}`);
  return lines.join("\n");
}

const when = (at) => (at ? new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const piece = (r) => `${when(r.at)}, ${r.who} (${String(r.file).slice(0, 10)} conversation): ${String(r.text).slice(0, 700)}`;

// One part's text. `entries` are the conversation's saved entries (the message now is not among them yet);
// `recall` is the house's index; `message` is what this run is about (for recall).
export async function loadOne(spec, { me, watches, sessions, file, entries = [], message = "", recall = null, library = "", models = "", team = "", skills = "" }) {
  if (spec.kind === "team") {
    const text = team ? teamContext(team) : null;
    return text ? { name: spec.name, title: "Your team", text: text.replace(/^# Your team\n+/, "").trim() } : null;
  }
  if (spec.kind === "skills") {
    const text = skillsText(skills);
    return text ? { name: spec.name, title: "Your skills", text } : null;
  }
  if (spec.kind === "library") {
    const text = library ? libraryNote(library) : null;
    return text ? { name: spec.name, title: "His Library", text: text.replace(/^# His Library\n+/, "") } : null;
  }
  if (spec.kind === "models") {
    const text = models ? modelsNote(models) : null;
    return text ? { name: spec.name, title: "His model choices", text: text.replace(/^# Anoop's model choices\n+/, "").trim() } : null;
  }
  if (spec.kind === "file") {
    const dir = spec.dir === "Me" ? me : watches;
    const path = dir ? join(dir, spec.file) : "";
    if (!path || !existsSync(path)) return null;
    const text = readFileSync(path, "utf8");
    return { name: spec.name, title: spec.name, text: (spec.dir === "Me" ? capped(spec.file, text).content : text.slice(0, 4000)).trim() };
  }
  if (spec.kind === "note") {
    const text = file ? readNote(sessions, file) : "";
    return text ? { name: spec.name, title: "Where this conversation stands (the house's note, written after the last reply)", text } : null;
  }
  if (spec.kind === "recent") {
    const runs = runsOf(entries).slice(-spec.n);
    if (!runs.length) return null;
    let text = runs.map((r) => (r.length > 9000 ? `${r.slice(0, 2500)}\n…\n${r.slice(-6500)}` : r)).join("\n\n");
    if (text.length > 16000) text = "(the earliest part cut)\n" + text.slice(-16000);
    const title = runs.length === 1 ? "The last exchange" : `The last ${runs.length} exchanges`;
    return { name: spec.name, title: `${title}, with what you thought as you worked (Anoop sees your thinking as you work, so his words may answer it)`, text };
  }
  if (spec.kind === "recall") {
    if (!recall || !message.trim()) return null;
    const [byMeaning, byWords] = await Promise.all([recall.meaning(message, 5).catch(() => []), Promise.resolve(recall.words(message, 3)).catch(() => [])]);
    const seen = new Set();
    const found = [...byMeaning, ...byWords].filter((r) => !seen.has(r.id) && seen.add(r.id));
    return found.length ? { name: spec.name, title: "Earlier talk that matches this message (recall)", text: found.map((r, i) => `${i + 1}. ${piece(r)}`).join("\n") } : null;
  }
  return null;
}

// What this message starts with: the parts the decision named, in order, under a line saying how it works.
export async function loadAll(names, where) {
  const parts = [];
  for (const s of ordered(names)) {
    const p = await loadOne(s, where).catch(() => null);
    if (p) parts.push(p);
  }
  return parts;
}

// What each message starts with: how it wakes first (his Me/how-i-wake.md, the same every message, so the
// cache keeps it), then a line on what is out of view, then what was loaded.
export function blockText(parts, older, wake = "", { onDemand = false } = {}) {
  const head = `[${older ? `The ${older} earlier messages of this conversation are not shown here, only` : "This conversation has no earlier messages. Only"} what was loaded for this message, below. load_context loads more (any file in Me/ or Watches/, the library, the models, the note, more of the recent exchanges); recall_words and recall_meaning search everything said before, in this conversation and earlier ones.]`;
  const out = onDemand === "files" ? ON_DEMAND_FILES : onDemand ? ON_DEMAND : null;
  return [wake.trim(), head, out, ...parts.map((p) => `## ${p.title}\n${p.text}`)].filter(Boolean).join("\n\n");
}

// With the fresh start's "on_demand" (29 Nov, Anoop) the prompt holds no files, tools, team or skills; this
// line, the same every message, says where they are. Who it is and who he is come first (his "load them itself").
// "files": its tools are declared as before, so only his files, the team and the skills are out of view
export const ON_DEMAND_FILES = `[Out of view too, until you bring them in with load_context: who you are (Me/soul.md) and who Anoop is (Me/about-anoop.md), so load those in your first codemode step, with whatever else this message needs; your team ("the team") and your skills ("the skills").]`;
export const ON_DEMAND = `[Out of view too, until you bring them in with codemode: who you are (Me/soul.md) and who Anoop is (Me/about-anoop.md), so load those in your first step, with whatever else this message needs; your team ("the team") and your skills ("the skills"), with load_context, and load_context() with no name lists everything there is to load (his other files in Me/ among them). Before you use a tool, describeTool(name) shows how to call it; searchTools("what for") finds the ones that fit.]`;

// A deep research run is its own work (29 Nov, Anoop: "if its a deep research its its own thing, no need to
// send all the context just share it the tools and the research question that its sending anyway"). Sent
// in with the chat's last exchanges, the note and the decision model's "It's a task: load the note and his
// files" hint, its 30 minutes went on loading his files and wondering whether the house or it was meant
// to research. So it starts with this alone: the line below, the method its brief names (its
// deep-research skill, as it reads now, since a fresh start keeps skills out of the prompt) and, when the
// message is the house sending it back to work, the brief itself. Its tools are in the prompt as always.
export const RESEARCH_LEAD = `[A deep research run of your own. It starts with only this, not the chat: the brief (the question, your time and how the house keeps it), your method, and your tools. Anoop can see your thinking as you work, so words from him while you research may answer it.]`;
export function researchSkill(dir) {
  const file = dir ? join(dir, "deep-research", "SKILL.md") : "";
  if (!file || !existsSync(file)) return "";
  if (skillStates(dir).some((s) => s.status === "held" && s.dir === join(dir, "deep-research"))) return "";
  return readFileSync(file, "utf8").replace(/^---\n[\s\S]*?\n---\n/, "").trim();
}
export function researchBlock({ brief = "", skill = "" } = {}) {
  return [RESEARCH_LEAD, skill ? `## Your method: the deep-research skill (Me/how-to/deep-research)\n${skill}` : "", brief ? `## The research you are doing, as the house first gave it\n${brief}` : ""].filter(Boolean).join("\n\n");
}

export function wakeText(me) {
  try {
    return me ? readFileSync(join(me, "how-i-wake.md"), "utf8") : "";
  } catch {
    return "";
  }
}

// ---------------------------------------------------------------- the small fixed part
// When every message starts empty, these of his files stay in the prompt (fixed, small, so the cache
// keeps them); the rest are loaded when a message needs them. Sessions/notes/fresh.json "keep" changes it.
// How it wakes is not in the prompt: it is read first in each message (blockText).
export const KEEP = ["soul.md", "about-anoop.md"];

// Me/how-i-wake.md as first written (28 Nov, Anoop: tell it why it wakes with no memory, and to answer
// as one continuous self). After that the file is his.
export const HOW_I_WAKE = `# How I wake

Every message, I wake with no memory of this conversation. What I see is my instructions, my tools, and
what was loaded for the message, starting with this. That is by design: I run on a Mac Studio (M1 Ultra), whose chip reads a long
prompt far more slowly than the NVIDIA GPUs big services run on (about 700 tokens a second), so
re-reading a whole day's conversation before every reply took minutes. Each message starts small, and I
bring in what I need.

How I build my context: before I answer, I load what the message needs in one codemode step, where every
tool is called as tools.<name>: the recent exchanges (tools.load_context({name: "recent 2"})), the note of
where we are (tools.load_context({name: "the note"})), Anoop's files (Me/...), and searches of everything
said before (tools.recall_meaning and tools.recall_words). The script returns what it loaded, so I can
read it. A line from the decision model may
say what kind of reply this is and what to look at first. A greeting or thanks may need only the last
exchange or two; a question about something earlier needs a search.

How I answer: as one continuous self. I never say I just woke up, that I have no memory, or that I loaded
or searched anything to know it. I carry on the conversation as if it had always been in front of me. If I
can't find something, I say plainly that I don't have it.
`;
