// Night shift (29 Nov 2026, Anoop: "can we have a new feature called scheduled tasks? ... we can give the
// agent an ability to create scheduled tasks, which I can share in natural language, and then it could
// create them, and then they would fire every day. And those scheduled tasks are nightly tasks ... We can
// call night shift ... when a machine is idle, and then it could do this long horizon tasks").
//
// What a watch is not: a watch looks at an account every few hours and tells him what is new. A night
// shift task is a long job done once a night while the Mac is idle, which he reads in the morning: his
// example, "every day go to my YouTube, find out one deep depth YouTube video, and then go through that
// video, and then create a PDF report ... very readable ... some takeaway".
//
// His file, Me/night-shift.md (Glass House adds and changes tasks in it with the night_shift tool, from
// what he says; he can edit it too). Each task is a deep research run of its own (house/research-run.mjs):
// its own context, the house's clock, sent back to work if it stops early, and a report rich in figures
// delivered to his Mail as a PDF. Each runs in a conversation of its own, so his chat stays as he left it,
// and the push for its report waits until his quiet hours end.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const BUDGETS = [15, 30, 60];
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export const SEED = `# Night shift: long jobs done while the Mac is idle at night, each one a report in your Mail by morning.
# Tell Glass House what you want done ("every night, find one in-depth YouTube video and ...") and it
# writes the task here; you can edit this file too. A watch looks at an account every few hours and tells
# you what is new; a night shift task is a long job, done once a night.
#
#   starts: 1:00      when the night shift begins (this Mac's time); tasks run one after another
#   ends: 7:00        no task starts unless it can finish by then
#
#   ## <name>         one block per task
#   every: night      night, weekdays, weekends, or days ("monday, thursday")
#   minutes: 30       its time: 15, 30 or 60
#   on: yes           no to pause it
#   then, in your words, what to do and what the report should give you
#
# Lines starting with # are notes.

starts: 1:00
ends: 7:00
`;

// ---------------------------------------------------------------- his file
const clock = (s) => {
  const m = String(s || "").trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] || 0);
  if (m[3]) h = (h % 12) + (/pm/i.test(m[3]) ? 12 : 0);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
};
export function everyDays(every) {
  const e = String(every || "night").toLowerCase().trim();
  if (/^(night|every night|nightly|daily|every day|each night)$/.test(e)) return [0, 1, 2, 3, 4, 5, 6];
  if (/^weekdays?$/.test(e)) return [1, 2, 3, 4, 5];
  if (/^weekends?$/.test(e)) return [0, 6];
  const days = e.split(/[,\s]+(?:and\s+)?|\s+and\s+/).filter(Boolean).map((d) => DAYS.findIndex((n) => n.startsWith(d.replace(/s$/, "").slice(0, 3))));
  return days.length && days.every((d) => d >= 0) ? [...new Set(days)].sort() : null;
}

export function parse(text) {
  const problems = [];
  const parts = String(text || "").split(/^##\s+/m);
  const head = {};
  for (const raw of parts[0].split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    const kv = line.match(/^(starts|ends):\s*(.+)$/i);
    if (kv) head[kv[1].toLowerCase()] = kv[2].trim();
  }
  const starts = clock(head.starts ?? "1:00");
  const ends = clock(head.ends ?? "7:00");
  if (starts == null) problems.push(`starts should be a time like 1:00, not "${head.starts}".`);
  if (ends == null) problems.push(`ends should be a time like 7:00, not "${head.ends}".`);
  const tasks = [];
  for (const block of parts.slice(1)) {
    const lines = block.split("\n");
    const name = lines.shift().trim();
    if (!name) continue;
    const t = { name, every: "night", minutes: 30, on: true, task: "" };
    const words = [];
    for (const raw of lines) {
      if (/^\s*#/.test(raw)) continue;
      const kv = raw.trim().match(/^(every|minutes|on):\s*(.*)$/i);
      if (kv) {
        const k = kv[1].toLowerCase();
        const v = kv[2].replace(/\s+#.*$/, "").trim();
        if (k === "every") t.every = v;
        if (k === "minutes") t.minutes = Number(v);
        if (k === "on") t.on = !/^(no|off|false|paused?)$/i.test(v);
      } else words.push(raw);
    }
    t.task = words.join("\n").trim();
    t.days = everyDays(t.every);
    const say = (why) => problems.push(`task "${name}": ${why}`);
    if (!t.days) say(`every should be night, weekdays, weekends or days of the week, not "${t.every}".`);
    if (!BUDGETS.includes(t.minutes)) say(`minutes should be 15, 30 or 60, not "${t.minutes}".`);
    if (!t.task) say("it says nothing about what to do.");
    tasks.push({ ...t, ok: !!t.days && BUDGETS.includes(t.minutes) && !!t.task });
  }
  const names = tasks.map((t) => t.name.toLowerCase());
  for (const n of new Set(names.filter((n, i) => names.indexOf(n) !== i))) problems.push(`two tasks are called "${n}": only the first runs.`);
  return { starts: starts ?? 60, ends: ends ?? 420, tasks, problems };
}

// A task as its block, the way the tool writes it.
export const block = (t) => `## ${t.name}\nevery: ${t.every || "night"}\nminutes: ${t.minutes || 30}\n${t.on === false ? "on: no\n" : ""}${String(t.task).trim()}\n`;

const blockRange = (text, name) => {
  const re = /^##\s+(.+)$/gm;
  let m;
  const heads = [];
  while ((m = re.exec(text))) heads.push({ at: m.index, name: m[1].trim() });
  const i = heads.findIndex((h) => h.name.toLowerCase() === String(name).trim().toLowerCase());
  return i < 0 ? null : [heads[i].at, heads[i + 1]?.at ?? text.length];
};

// The tool's edits: his notes and the other tasks stay as he wrote them.
export function edit(text, { action, name, task, every, minutes, on }) {
  const src = String(text || SEED);
  const n = String(name || "").trim().replace(/\n/g, " ");
  if (action === "list") return src;
  if (!n) throw Object.assign(new Error("Give the task a short name."), { status: 400 });
  const at = blockRange(src, n);
  if (action === "add") {
    if (at) throw Object.assign(new Error(`There is a task called "${n}" already: change it, or use another name.`), { status: 409 });
    if (!String(task || "").trim()) throw Object.assign(new Error("Say what the task is, in his words."), { status: 400 });
    return `${src.replace(/\s*$/, "\n\n")}${block({ name: n, task, every, minutes: Number(minutes) || 30, on })}`;
  }
  if (!at) throw Object.assign(new Error(`No task called "${n}". The tasks: ${parse(src).tasks.map((t) => t.name).join(", ") || "none yet"}.`), { status: 404 });
  if (action === "remove") return (src.slice(0, at[0]) + src.slice(at[1])).replace(/\n{3,}/g, "\n\n");
  if (action === "change") {
    const old = parse(src.slice(at[0], at[1])).tasks[0];
    const next = { ...old, ...(task != null ? { task } : {}), ...(every != null ? { every } : {}), ...(minutes != null ? { minutes: Number(minutes) } : {}), ...(on != null ? { on: !!on } : {}) };
    return `${src.slice(0, at[0])}${block(next)}${at[1] < src.length ? "\n" : ""}${src.slice(at[1])}`.replace(/\n{3,}/g, "\n\n");
  }
  throw Object.assign(new Error(`The action is add, change, remove or list, not "${action}".`), { status: 400 });
}

// ---------------------------------------------------------------- tonight
// A night is named by the evening it began (a run at 1:00 on Tuesday is Monday night).
export const nightOf = (now) => {
  const d = new Date(now.getTime() - 12 * 3600000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const minuteOf = (now) => now.getHours() * 60 + now.getMinutes();
// Inside the night shift's hours (they may cross midnight), with room for `minutes` before it ends.
export function inShift({ starts, ends }, now, minutes = 0) {
  const m = minuteOf(now);
  const span = (ends - starts + 1440) % 1440 || 1440;
  const since = (m - starts + 1440) % 1440;
  return since < span && since + minutes <= span;
}

// The tasks to run tonight, in his file's order: on, valid, meant for this night, not done tonight, and
// with time for them before the shift ends.
export function dueTasks(parsed, done, now) {
  const night = nightOf(now);
  const evening = new Date(now.getTime() - 12 * 3600000).getDay();
  const seen = new Set();
  return parsed.tasks.filter((t) => {
    const k = t.name.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return t.ok && t.on && t.days.includes(evening) && done[k] !== night && inShift(parsed, now, t.minutes);
  });
}

// What the research run is asked: the task in his words, and that he reads it in the morning.
export const briefFor = (t) =>
  `Night shift: "${t.name}", a task Anoop set to be done ${t.every === "night" ? "every night" : `on ${t.every}`} while the Mac is idle. He reads the report in the morning, so make it very readable, and end it with what he can take into his day. His words for the task:\n\n${t.task}`;

// ---------------------------------------------------------------- the shift
// h: { file, stateFile, idle() -> true when nothing runs and he is away, start(task) -> starts its run,
//      back() -> returns his chat to the conversation it was on, log(text), now() }
export class NightShift {
  constructor(h) {
    this.h = { now: () => new Date(), log: () => {}, ...h };
    this.state = this.read();
  }
  read() {
    try {
      return { done: {}, runs: [], ...JSON.parse(readFileSync(this.h.stateFile, "utf8")) };
    } catch {
      return { done: {}, runs: [] };
    }
  }
  save() {
    mkdirSync(dirname(this.h.stateFile), { recursive: true });
    writeFileSync(this.h.stateFile + ".tmp", JSON.stringify(this.state, null, 1) + "\n");
    renameSync(this.h.stateFile + ".tmp", this.h.stateFile);
  }
  text() {
    return existsSync(this.h.file) ? readFileSync(this.h.file, "utf8") : SEED;
  }
  parsed() {
    return parse(this.text());
  }

  // the night_shift tool and the app: his file changed through here, and what it says now
  change(o) {
    const before = this.text();
    const after = edit(before, o);
    if (after !== before) {
      mkdirSync(dirname(this.h.file), { recursive: true });
      writeFileSync(this.h.file + ".tmp", after);
      renameSync(this.h.file + ".tmp", this.h.file);
    }
    return this.summary();
  }
  summary() {
    const p = this.parsed();
    const clockOf = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
    const lines = p.tasks.map((t) => `- ${t.name}: ${t.on ? "" : "(paused) "}every ${t.every}, ${t.minutes} minutes. ${t.task.replace(/\s+/g, " ").slice(0, 200)}${this.state.done[t.name.toLowerCase()] ? ` (last run: the night of ${this.state.done[t.name.toLowerCase()]})` : ""}`);
    return [`Night shift (Me/night-shift.md): from ${clockOf(p.starts)} to ${clockOf(p.ends)}, this Mac's time, one task after another, each a report in his Mail by morning.`, lines.length ? lines.join("\n") : "No tasks yet.", ...(p.problems.length ? [`Problems: ${p.problems.join(" ")}`] : [])].join("\n");
  }

  // Once a minute: when the house is idle, the next task due tonight starts; with none left, his chat
  // goes back to the conversation it was on.
  async tick() {
    if (this.busy) return null;
    const now = this.h.now();
    if (!this.h.idle()) return null;
    const p = this.parsed();
    const next = dueTasks(p, this.state.done, now)[0];
    if (!next) {
      if (this.state.back) {
        const back = this.state.back;
        this.state.back = null;
        this.save();
        await Promise.resolve(this.h.back(back)).catch((e) => this.h.log(`night shift: chat not put back: ${e.message}`));
      }
      return null;
    }
    this.busy = true;
    try {
      // done for tonight once started: a run that fails is not tried again until tomorrow night
      this.state.done[next.name.toLowerCase()] = nightOf(now);
      const r = await this.h.start(next, briefFor(next), this.state);
      this.state.runs = [...(this.state.runs || []), { name: next.name, night: nightOf(now), at: now.toISOString(), research: r?.research || null, ...(r?.refused ? { refused: r.why } : {}) }].slice(-40);
      this.save();
      this.h.log(`night shift: ${next.name}${r?.refused ? ` refused: ${r.why}` : ` started (${r?.research || "?"})`}`);
      return { ...r, task: next.name };
    } catch (e) {
      this.save();
      this.h.log(`night shift: ${next.name} not started: ${e.message}`);
      return { failed: next.name, why: e.message };
    } finally {
      this.busy = false;
    }
  }
}
