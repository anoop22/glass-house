// The live view's facts, read from disk on every request. Nothing here is kept between calls, so
// the view can only show what its files say: the journey in Me/journey.md, the conversation pi is
// writing in Sessions/, the Diary, what changed on its Desktop, its skills, its Downloads and the
// snapshot list the keeper leaves in the house's data folder. `working` (is a run going) is the
// one fact that comes from the house's process rather than a file, and it is the house's own.
import { localDay, readAllowance, readLedger, spentOn } from "./wallet.mjs";
import { readTitle } from "./titles.mjs";
import { HARNESSES } from "./specialists.mjs";
import { listWaiting } from "./waiting.mjs";
import { listMail } from "./mailbox.mjs";
import { readWatches, watchRows } from "./watches.mjs";
import { settle } from "./checkins.mjs";
import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from "node:fs";
import { basename, join, relative } from "node:path";

const TAIL = 512 * 1024; // the end of a session file is enough to know what it is doing now
const HEAD = 64 * 1024; // the start is enough for its first request

const stat = (p) => {
  try {
    return statSync(p);
  } catch {
    return null;
  }
};
const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
const list = (dir) => {
  try {
    return readdirSync(dir).filter((n) => !n.startsWith("."));
  } catch {
    return [];
  }
};
const iso = (ms) => (ms ? new Date(ms).toISOString() : null);

// Part of a file as JSONL records; a line cut at either end is skipped.
function records(file, from, length) {
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(length);
    const n = readSync(fd, buf, 0, length, from);
    const lines = buf.subarray(0, n).toString("utf8").split("\n");
    const out = [];
    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {}
    }
    return out;
  } finally {
    closeSync(fd);
  }
}

// ---------------------------------------------------------------- the journey
// Me/journey.md, kept by pi: a "Goal:" line and its steps as a checklist. A ticked step is done;
// the dot is on the first one not ticked (or on a step marked "(here)" if pi marks one).
export function journey(file) {
  const text = read(file);
  if (text == null) return null;
  const goal = /^goal:\s*(.+)$/im.exec(text)?.[1].trim() || null;
  const steps = [];
  for (const m of text.matchAll(/^\s*[-*]\s*\[( |x|X)\]\s*(.+?)\s*$/gm)) {
    const here = /\(here\)/i.test(m[2]);
    steps.push({ name: m[2].replace(/\s*\(here\)\s*/i, "").trim(), done: m[1] !== " ", here });
  }
  let at = steps.findIndex((s) => s.here);
  if (at < 0) at = steps.findIndex((s) => !s.done);
  steps.forEach((s, i) => (s.here = i === at));
  return { goal, steps, at, changed: iso(stat(file)?.mtimeMs) };
}

// ---------------------------------------------------------------- now
const textOf = (content) =>
  typeof content === "string" ? content : (content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
const oneLine = (s, n = 160) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

// What a step was, in a few words, as the chat shows it.
export function stepLine(name, args = {}) {
  if (name === "bash") return oneLine(args.command, 100);
  if (args.x != null && args.y != null) return `${name} (${Math.round(args.x)}, ${Math.round(args.y)})`;
  if (name === "type") return `type ${oneLine(JSON.stringify(args.text), 60)}`;
  if (name === "key") return `key ${args.keys}`;
  if (name === "press") return `press ${args.name}`;
  if (name === "look" || name === "read_screen") return `${name} ${args.app || ""}`.trim();
  for (const k of ["path", "file_path", "pattern", "query", "url"]) if (args[k]) return `${name} ${oneLine(args[k], 80)}`;
  return name;
}

// The conversation written to last, and in it: the request it is on (the last thing Anoop said),
// when that came, its latest step and the last thing it said.
export function now(sessionsDir, working = false) {
  const files = list(sessionsDir)
    .filter((n) => n.endsWith(".jsonl"))
    .map((n) => ({ file: join(sessionsDir, n), st: stat(join(sessionsDir, n)) }))
    .filter((f) => f.st)
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs);
  if (!files.length) return { working, session: null };
  const { file, st } = files[0];
  const tail = records(file, Math.max(0, st.size - TAIL), Math.min(TAIL, st.size));
  let name = null;
  let request = null;
  let step = null;
  let said = null;
  for (const e of tail) {
    if (e.type === "session_info" && e.name) name = e.name;
    if (e.type !== "message") continue;
    const m = e.message || {};
    if (m.role === "user") {
      // a run it started itself shows why it woke, not the words it gave itself (house/wake.mjs)
      const asked = textOf(m.content);
      const woke = asked.match(/^\[woke:\s*([^\]]*)\]/);
      request = woke ? { text: oneLine(woke[1]), at: e.timestamp, own: true } : { text: oneLine(asked), at: e.timestamp };
      step = null;
      said = null;
    } else if (m.role === "assistant") {
      for (const c of m.content || []) if (c.type === "toolCall") step = { line: stepLine(c.name, c.arguments), at: e.timestamp };
      const t = textOf(m.content).trim();
      if (t) said = { text: oneLine(t, 200), at: e.timestamp };
    }
  }
  let first = null;
  if (!name) {
    for (const e of records(file, 0, Math.min(HEAD, st.size))) {
      if (e.type === "message" && e.message?.role === "user") {
        first = oneLine(textOf(e.message.content).replace(/^\[woke:\s*([^\]]*)\][\s\S]*/, "$1"), 120);
        break;
      }
    }
  }
  return {
    working,
    session: { file: basename(file), title: readTitle(file) || name || first || request?.text || "New conversation", last: iso(st.mtimeMs) },
    request,
    step,
    said,
  };
}

// ---------------------------------------------------------------- the diary
// Diary/: the newest day's file (Diary/YYYY-MM-DD.md, not the roll-ups beside it) and its lines.
export function diary(dir) {
  const files = list(dir)
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
    .map((n) => ({ name: n, st: stat(join(dir, n)) }))
    .filter((f) => f.st?.isFile())
    .sort((a, b) => b.name.localeCompare(a.name));
  if (!files.length) return null;
  const f = files[0];
  const lines = (read(join(dir, f.name)) || "")
    .split("\n")
    .filter((l) => /^\s*[-*]\s/.test(l))
    .map((l) => l.replace(/^\s*[-*]\s*/, "").replace(/\s*\[Sessions\/[^\]]+\]$/, "").trim())
    .filter(Boolean);
  return { file: f.name, changed: iso(f.st.mtimeMs), entries: lines.slice(-6) };
}

// ---------------------------------------------------------------- what changed
// The files on its Desktop changed most recently (not its conversations, which "now" covers).
export function changed(root, { skip = ["Sessions"], limit = 6, depth = 5 } = {}) {
  const found = [];
  const walk = (dir, d) => {
    if (d > depth) return;
    for (const n of list(dir)) {
      if (d === 0 && skip.includes(n)) continue;
      const p = join(dir, n);
      const st = stat(p);
      if (!st) continue;
      if (st.isDirectory()) {
        if (!n.endsWith(".app")) walk(p, d + 1);
      } else found.push({ path: relative(root, p), at: st.mtimeMs });
    }
  };
  walk(root, 0);
  return found
    .sort((a, b) => b.at - a.at)
    .slice(0, limit)
    .map((f) => ({ path: f.path, at: iso(f.at) }));
}

// ---------------------------------------------------------------- skills, downloads
// Its skills in Me/how-to: each folder with a SKILL.md. Where one came from is shown only if the
// skill says so (a "source:" line in its front matter).
export function skills(dir) {
  return list(dir)
    .map((n) => {
      const file = join(dir, n, "SKILL.md");
      const text = read(file);
      if (text == null) return null;
      const field = (k) => new RegExp(`^${k}:\\s*(.+)$`, "m").exec(text.split(/^---\s*$/m)[1] || "")?.[1].trim().replace(/^["']|["']$/g, "");
      const st = stat(join(dir, n));
      return { name: field("name") || n, description: field("description") || null, source: field("source") || null, added: iso(st?.birthtimeMs || st?.mtimeMs) };
    })
    .filter(Boolean)
    .sort((a, b) => String(b.added).localeCompare(String(a.added)));
}

export function downloads(dir, limit = 3) {
  return list(dir)
    .map((n) => ({ name: n, st: stat(join(dir, n)) }))
    .filter((f) => f.st)
    .sort((a, b) => b.st.mtimeMs - a.st.mtimeMs)
    .slice(0, limit)
    .map((f) => ({ name: f.name, at: iso(f.st.mtimeMs) }));
}

// ---------------------------------------------------------------- snapshots
// The list lives on the Mac; the keeper writes it here (POST /api/snapshots) whenever it changes.
export function snapshots(file) {
  const text = read(file);
  if (text == null) return null;
  try {
    const s = JSON.parse(text);
    return { listed: s.listed || null, latest: s.snapshots?.[0] || null, count: s.snapshots?.length || 0 };
  } catch {
    return null;
  }
}

// The wallet, as the ledger file and the allowance file say (WL-3): today's spend per plan
// against its allowance, and every plan that has run today or has an allowance.
function wallet(dir) {
  if (!dir) return null;
  const today = localDay(new Date());
  // the specialists' runs spend his subscriptions, not money: they have their own card below
  const spent = spentOn(readLedger(dir).filter((r) => !String(r.source).startsWith("specialist:")), today);
  const allowance = readAllowance(dir);
  const plans = [...new Set([...Object.keys(allowance), ...Object.keys(spent)])].sort().map((plan) => {
    const s = spent[plan] || { cost: 0, runs: 0, calls: 0 };
    const limit = allowance[plan] ?? null;
    return { plan, spent: s.cost, runs: s.runs, calls: s.calls, limit, left: limit == null ? null : Math.max(0, limit - s.cost) };
  });
  return { today, plans, spent: plans.reduce((a, p) => a + p.spent, 0) };
}

// The specialists (SP-8), as the ledger says: for each app installed, how many runs and when it
// was last used, so one that is never used shows as such. Removing one stays Anoop's judgment.
function specialists(dir) {
  if (!dir) return null;
  const today = localDay(new Date());
  const rows = readLedger(dir).filter((r) => String(r.source).startsWith("specialist:"));
  return Object.entries(HARNESSES).map(([harness, h]) => {
    const mine = rows.filter((r) => r.source === `specialist:${harness}`);
    const last = mine.at(-1);
    return {
      harness,
      label: h.label,
      plan: h.plan,
      runs: mine.length,
      today: mine.filter((r) => r.day === today).length,
      tokensToday: mine.filter((r) => r.day === today).reduce((a, r) => a + (r.total || 0), 0),
      lastUsed: last?.started || null,
      note: last?.note || "",
    };
  });
}

// What waits for Anoop, from the files in Waiting/ (LV-5).
function waitingFor(dir) {
  if (!dir) return null;
  const open = listWaiting(dir, { open: true });
  return { count: open.length, items: open.map((w) => ({ id: w.id, kind: w.kind, title: w.title, made: w.made })) };
}

// The watches (WT-8): each watch file in Watches/, whether it is on, and when it looks next (from
// the file and the last look time the wake engine keeps in wake.json), read from disk now.
function watchesNow(cfg) {
  if (!cfg.watchesDir) return null;
  let state = {};
  try {
    state = JSON.parse(readFileSync(join(cfg.data, "wake.json"), "utf8"));
  } catch {}
  const quiet = cfg.checkinsFile ? settle(read(cfg.checkinsFile) || "").triggers.quiet : null;
  return watchRows(readWatches(cfg.watchesDir), { dataDir: cfg.data, watchLast: state.watchLast || {}, quiet }).map((r) => ({ name: r.name, file: r.file, on: r.on, next: r.next, every: r.everyWords, tellMe: r.tellMe, signedIn: r.signedIn, last: r.last ? { at: r.last.at, worth: r.last.worth } : null }));
}

export function liveView(cfg, { working = false } = {}) {
  return {
    at: new Date().toISOString(),
    journey: cfg.me ? journey(join(cfg.me, "journey.md")) : null,
    now: now(cfg.sessions, working),
    diary: diary(cfg.diary),
    changed: changed(cfg.work),
    skills: skills(cfg.skills),
    downloads: downloads(cfg.downloads),
    snapshots: snapshots(cfg.snapshotsFile),
    wallet: wallet(cfg.wallet),
    specialists: specialists(cfg.wallet),
    waiting: waitingFor(cfg.waiting),
    watches: watchesNow(cfg),
    // its mailbox to him (house/mailbox.mjs): how many he hasn't opened
    mail: cfg.mail ? (() => {
      const all = listMail(cfg.mail);
      return { total: all.length, unread: all.filter((m) => !m.read).length };
    })() : null,
  };
}
