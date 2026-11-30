// Its memory as plain files on its Desktop (DREAM 12), the parts code keeps exact:
//   - the Diary: Diary/YYYY-MM-DD.md, one file a day, lines only ever appended, each with a time;
//   - dated facts: Me/what-i-know.md, one fact a line with the day it became true, and "until
//     <day>" once it stopped; an old fact is never deleted;
//   - the caps on what goes into every conversation (soul.md, about-anoop.md);
//   - which roll-ups are due (day, ISO week, month), so a night missed is caught up later.
// Everything here works on local time: the Diary is its day, in its computer's time zone.
import { recordMine } from "./skills-gate.mjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { consoleLine } from "./console.mjs";

const pad = (n) => String(n).padStart(2, "0");
export const day = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const clock = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const parseDay = (s) => {
  const [y, m, dd] = s.split("-").map(Number);
  return new Date(y, m - 1, dd);
};
const oneLine = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

// ---------------------------------------------------------------- the diary
export const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.md$/;
const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export function diaryFile(dir, d = new Date()) {
  return join(dir, `${day(d)}.md`);
}

// One line, appended. The file is made with its heading the first time that day; nothing earlier is
// ever read back or written over, so the Diary can only grow.
export function appendDiary(dir, text, d = new Date()) {
  if (!dir) return null;
  mkdirSync(dir, { recursive: true });
  const file = diaryFile(dir, d);
  const line = `- ${clock(d)} ${oneLine(text, 400)}\n`;
  consoleLine(`Diary: ${oneLine(text, 160)}`);
  if (!existsSync(file)) {
    // "wx" fails if another writer made it a moment ago; then just append
    try {
      writeFileSync(file, `# Diary, ${LONG.format(d)}\n\n${line}`, { flag: "wx" });
      return file;
    } catch {}
  }
  appendFileSync(file, line);
  return file;
}

// What a step was, in a few words (the live view's own wording, so both read alike).
export function stepWords(name, args = {}) {
  if (name === "bash") return oneLine(args.command, 120);
  if (args.x != null && args.y != null) return `${name} at (${Math.round(args.x)}, ${Math.round(args.y)})`;
  if (name === "type") return `type ${oneLine(JSON.stringify(args.text ?? ""), 60)}`;
  if (name === "key") return `key ${args.keys}`;
  if (name === "press") return `press ${args.name}${args.app ? ` in ${args.app}` : ""}`;
  if (name === "look" || name === "read_screen") return `${name} ${args.app || ""}`.trim();
  for (const k of ["path", "file_path", "pattern", "query", "url"]) if (args[k]) return `${name} ${oneLine(args[k], 100)}`;
  return name;
}

export const textOf = (content) =>
  typeof content === "string" ? content : (content || []).filter((c) => c?.type === "text").map((c) => c.text).join("");

// ---------------------------------------------------------------- dated facts
// "- 2026-11-22: fact" or "- 2026-11-22 until 2026-11-23: fact" (one fact a line).
const FACT = /^- (\d{4}-\d{2}-\d{2})(?: until (\d{4}-\d{2}-\d{2}))?: (.+)$/;
export const FACTS_HEAD = `# What I know

Durable facts and decisions, one per line: "- <day it became true>: <fact>". When a fact stops being
true it keeps its line and gets "until <day>" ("- 2026-11-22 until 2026-12-01: <fact>"), and the new
fact gets a line of its own. Nothing here is deleted. Use the remember tool to add or retire a fact.
`;

export function parseFacts(text) {
  return String(text)
    .split("\n")
    .map((line, i) => {
      const m = FACT.exec(line.trim());
      return m ? { line: i + 1, from: m[1], until: m[2] || null, text: m[3] } : null;
    })
    .filter(Boolean);
}

const norm = (s) => s.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();

// Add a fact, retire one, or both (a fact that changed). `retire` is a few words from the old
// fact's line; it must match exactly one fact that is still true, or nothing is changed and the
// candidates come back so the caller can be more precise.
export function updateFacts(file, { fact, retire, on = new Date() } = {}) {
  const today = typeof on === "string" ? on : day(on);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return { ok: false, error: `"${on}" is not a day like 2026-11-23`, candidates: [] };
  let text = existsSync(file) ? readFileSync(file, "utf8") : FACTS_HEAD;
  const lines = text.split("\n");
  const done = {};
  if (retire) {
    const want = norm(retire);
    const current = parseFacts(text).filter((f) => !f.until && norm(f.text).includes(want));
    if (current.length !== 1)
      return { ok: false, error: current.length ? "matches more than one fact" : "matches no fact that is still true", candidates: current };
    const f = current[0];
    lines[f.line - 1] = `- ${f.from} until ${today}: ${f.text}`;
    done.retired = { line: f.line, text: f.text, from: f.from, until: today };
  }
  if (fact) {
    // the date is the code's to write; a model often puts it in the fact too
    const clean = oneLine(fact, 500).replace(/^-?\s*\d{4}-\d{2}-\d{2}(?: until \d{4}-\d{2}-\d{2})?:\s*/, "");
    // the fact being retired, passed back as the new one (a slip seen on a cheap model), is not added
    if (done.retired && norm(done.retired.text) === norm(clean)) done.same = clean;
    else if (parseFacts(text).some((f) => !f.until && norm(f.text) === norm(clean))) {
      done.already = clean;
    } else {
      while (lines.length && lines[lines.length - 1] === "") lines.pop();
      lines.push(`- ${today}: ${clean}`);
      lines.push("");
      done.added = { line: lines.length - 1, text: clean, from: today };
    }
  }
  if (done.retired || done.added) writeFileSync(file, lines.join("\n"));
  return { ok: true, ...done };
}

// ---------------------------------------------------------------- caps
// What goes into every conversation is held to a size by code. soul.md keeps Sage's 3,000
// characters. about-anoop.md gets 4,000 (Sage's profile card, about 1,000 tokens): it holds how he
// works and what he wants, which grows with every project, while the soul should stay short. The
// log-like files are capped too, so the context cannot grow without end; for them the newest part
// is what matters. A file over its cap is never cut silently: the part shown ends (or starts) with
// a note saying so, which the model and "what it was told" both see.
export const CAPS = {
  // the soul is not its own to shorten: it changes only with Anoop's yes
  "soul.md": { max: 3000, keep: "start", fix: "Tell Anoop; it changes only with his yes." },
  "about-anoop.md": { max: 4000, keep: "start" },
  "what-i-know.md": { max: 8000, keep: "start" },
  "things-i-got-wrong.md": { max: 4000, keep: "end" },
  "dreams.md": { max: 3000, keep: "end" },
  "journey.md": { max: 3000, keep: "start" },
};
export const DEFAULT_CAP = { max: 4000, keep: "start" };
const fmt = (n) => n.toLocaleString("en-US");

export function capped(name, content, cap = CAPS[name] || DEFAULT_CAP) {
  if (content.length <= cap.max) return { content, over: false };
  const note = (shown) =>
    `[Glass House: ${name} is ${fmt(content.length)} characters, over its cap of ${fmt(cap.max)}. ` +
    `Only the ${cap.keep === "start" ? "first" : "newest"} ${fmt(shown)} are shown here; the whole file is on the Desktop. ` +
    (cap.fix || (cap.keep === "start" ? "Shorten it to fit." : "Older entries are in the file.")) +
    "]";
  const room = cap.max - note(cap.max).length - 2;
  let part;
  if (cap.keep === "start") {
    part = content.slice(0, room);
    const nl = part.lastIndexOf("\n");
    if (nl > room / 2) part = part.slice(0, nl);
    return { content: `${part}\n\n${note(part.length)}`, over: true, size: content.length, shown: part.length };
  }
  part = content.slice(content.length - room);
  const nl = part.indexOf("\n");
  if (nl >= 0 && nl < room / 2) part = part.slice(nl + 1);
  // keep the heading, so the file still says what it is
  const head = /^# .*$/m.exec(content)?.[0];
  return { content: `${head ? head + "\n\n" : ""}${note(part.length)}\n\n${part}`, over: true, size: content.length, shown: part.length };
}

// ---------------------------------------------------------------- roll-ups
// ISO 8601 week: weeks start on Monday; week 1 holds the year's first Thursday.
export function isoWeek(d) {
  const t = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dow = (t.getDay() + 6) % 7; // Monday 0
  t.setDate(t.getDate() - dow + 3); // the Thursday of this week
  const year = t.getFullYear();
  const first = new Date(year, 0, 4);
  const week = 1 + Math.round(((t - first) / 86400000 - 3 + ((first.getDay() + 6) % 7)) / 7);
  return `${year}-W${pad(week)}`;
}
export const monthOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;

const mtime = (p) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

// Which roll-ups to (re)write now. A day is rolled up once it is over (any day before today that
// has a Diary file); it is written again only if its Diary changed after its roll-up. The week and
// the month a changed day belongs to are rewritten too, so the current week's and month's files
// exist from their first night and are complete after their last. Being off for a night or a week
// changes nothing: whatever is missing is due the next time this runs.
export function dueRollups(dir, now = new Date()) {
  const today = day(now);
  const days = [];
  for (const n of existsSync(dir) ? readdirSync(dir) : []) {
    const m = DAY_FILE.exec(n);
    if (!m || m[1] >= today) continue;
    const src = join(dir, n);
    const out = join(dir, `${m[1]}-day.md`);
    if (mtime(out) < mtime(src)) days.push({ day: m[1], src, out });
  }
  days.sort((a, b) => a.day.localeCompare(b.day));
  const weeks = new Set();
  const months = new Set();
  for (const d of days) {
    weeks.add(isoWeek(parseDay(d.day)));
    months.add(monthOf(parseDay(d.day)));
  }
  // a week or month file that is missing although its days are rolled up (say, deleted) is due too
  for (const n of existsSync(dir) ? readdirSync(dir) : []) {
    const m = /^(\d{4}-\d{2}-\d{2})-day\.md$/.exec(n);
    if (!m) continue;
    const w = isoWeek(parseDay(m[1]));
    const mo = monthOf(parseDay(m[1]));
    if (!existsSync(join(dir, `${w}.md`))) weeks.add(w);
    if (!existsSync(join(dir, `${mo}.md`))) months.add(mo);
  }
  return { days, weeks: [...weeks].sort(), months: [...months].sort() };
}

// The day roll-ups that belong to a week or a month, oldest first.
export function dayRollupsIn(dir, pick) {
  return (existsSync(dir) ? readdirSync(dir) : [])
    .map((n) => /^(\d{4}-\d{2}-\d{2})-day\.md$/.exec(n)?.[1])
    .filter((d) => d && pick(parseDay(d)))
    .sort()
    .map((d) => ({ day: d, file: join(dir, `${d}-day.md`) }));
}

// ---------------------------------------------------------------- things it got wrong, skills
export const WRONG_HEAD = "# Things I got wrong\n\nWhat went wrong, why, and what I do differently now. Dated.\n";

// A dated line in things-i-got-wrong.md ("send-back": Anoop said so; "failed check": a check
// found it), and the Diary's note of it.
export function noteWrong(file, diaryDir, line, kind, d = new Date()) {
  if (!existsSync(file)) writeFileSync(file, WRONG_HEAD);
  const body = readFileSync(file, "utf8");
  const clean = oneLine(line, 600);
  appendFileSync(file, `${body.endsWith("\n") ? "" : "\n"}- ${day(d)} ${clock(d)} (${kind}): ${clean}\n`);
  appendDiary(diaryDir, `got wrong (${kind}): ${clean}`, d);
}

// A skill it wrote itself, Me/how-to/<name>/SKILL.md, with where it came from in its front matter
// (the live view shows that). Its own skills need no approval; an existing one is never replaced.
export function writeSkill(dir, diaryDir, s, why, d = new Date()) {
  const name = String(s?.name || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
  if (!name) throw new Error("the skill needs a name (lowercase words joined by hyphens)");
  const file = join(dir, name, "SKILL.md");
  if (existsSync(file)) throw new Error(`Me/how-to/${name} already exists; choose another name or edit that skill`);
  mkdirSync(join(dir, name), { recursive: true });
  const desc = oneLine(s.description, 1000).replace(/:/g, " -");
  writeFileSync(
    file,
    `---\nname: ${name}\ndescription: ${desc}\nsource: me, ${day(d)}, from things-i-got-wrong.md\n---\n\n` +
      `${String(s.body || "").trim()}\n\nWhy this exists: ${oneLine(why, 400)}\n`,
  );
  recordMine(dir, name); // its own, so it is only logged, never held (skills-gate.mjs)
  appendDiary(diaryDir, `wrote a skill: Me/how-to/${name} (${oneLine(why, 200)})`, d);
  return `Me/how-to/${name}/SKILL.md`;
}

// Mark the fact on `line` (1-based) no longer true from `until`. Only a fact still true can be.
export function retireLine(file, line, until) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(until))) return { ok: false, error: `"${until}" is not a day like 2026-11-23` };
  const lines = readFileSync(file, "utf8").split("\n");
  const m = FACT.exec((lines[line - 1] || "").trim());
  if (!m) return { ok: false, error: `line ${line} is not a fact` };
  if (m[2]) return { ok: false, error: `line ${line} is already marked until ${m[2]}` };
  if (until < m[1]) return { ok: false, error: `until ${until} is before the fact began (${m[1]})` };
  lines[line - 1] = `- ${m[1]} until ${until}: ${m[3]}`;
  writeFileSync(file, lines.join("\n"));
  return { ok: true, retired: { line, from: m[1], until, text: m[3] } };
}

// One of the house's own skills, shipped with its code (house/skills/<name>/SKILL.md), put in
// Me/how-to/ once as its own: recorded in .mine.json, so it is only logged, never held, and the
// Diary says so, the way a skill it writes itself is (writeSkill). Once there it is its own to
// improve; a later seed never writes over it.
export function ownSkill(dir, diaryDir, seedFile, why, d = new Date()) {
  const name = seedFile.split("/").at(-2);
  const file = join(dir, name, "SKILL.md");
  if (existsSync(file) || !existsSync(seedFile)) return null;
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(file, readFileSync(seedFile, "utf8"));
  recordMine(dir, name);
  appendDiary(diaryDir, `wrote a skill: Me/how-to/${name} (${oneLine(why, 200)})`, d);
  return `Me/how-to/${name}/SKILL.md`;
}
