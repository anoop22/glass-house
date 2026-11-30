// Anoop's check-ins file (SF-1): Me/check-ins.md on its Desktop, inside its computer, one plain file
// that lists every reason the house wakes by itself. He edits it there (on its screen) or asks it to,
// and being in Me/ it is one of pi's context files, so it knows the file and his notes. (Until 23 Nov
// the main copy was ~/Glass House/check-ins.txt on the Mac; he wanted it to live inside.) The house
// reads it whenever it changes.
//
//   when I arrive: after 30 minutes away          <trigger>: <setting>
//   morning check-in: 8:00
//   # anything after a # is a note: pi is given the whole file on every wake
//
// The watches were lines here until Stage 14; each is now its own file in Watches/ on its Desktop
// (house/watches.mjs), read by the same wake engine.
//
// There is no heartbeat: it wakes on events (he arrives, a file lands in Inbox, a card is waiting,
// a long run finishes), at the morning time, and when a watch is due (each at its own rate, within
// its hours). A line that can't be used is said in the chat once; that trigger keeps its last good
// setting.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Sites the house knows by name; any other watch names its address on its line.
export const SITES = {
  gmail: { url: "https://mail.google.com/mail/u/0/#inbox", hosts: ["mail.google.com"], name: "Gmail" },
  x: { url: "https://x.com/home", hosts: ["x.com", "twitter.com"], name: "X" },
  reddit: { url: "https://www.reddit.com/", hosts: ["reddit.com"], name: "Reddit" },
};
const SITE_ALIASES = { "x.com": "x", twitter: "x", "reddit.com": "reddit", mail: "gmail", "google mail": "gmail" };

export const SEED = `# Check-ins: what wakes me by myself. Anoop's file and mine: he edits it here, or asks me to.
# One line per trigger, "trigger: setting". Save, and it holds from the next minute. A line it can't use is said in the chat, and that trigger keeps its last
# good setting. Put "off" after a trigger to stop it. Lines starting with # are notes: it reads
# all of them every time it wakes or watches, so write here what you want it to care about.
#
# There is no timer heartbeat. It wakes only when one of these happens.

when I arrive: after 30 minutes away
# Greet me with what you did since we last spoke, what waits for me, and a question. Keep it short.
# Say nothing if you spoke to me in the last 30 minutes.

when a file lands in Inbox: on
when a card is waiting: on
when a long run finishes: longer than 10 minutes

quiet hours: 21:00-9:00
# No pushes to my phone in these hours, and nothing by itself but the watches: each watch still looks
# in its own hours and a digest goes at its time, with what they tell me in Mail and the push when these
# hours end. The morning check-in and wakes for Inbox and cards wait until they end too. When I open
# the app or ask, it still answers.

morning check-in: 8:00
# What you finished overnight, where things are, and the one thing that needs me.

# The watches (Gmail, X, Reddit and any other account) are in Watches/ on the Desktop, one file
# per account: how often it looks, between which hours, when it tells me, read only, and my notes
# on what to look for. Add a file to add a watch; delete one to remove it.
`;

const MIN = /^(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/i;
function clock(s) {
  const m = String(s).trim().match(MIN);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] || 0);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return { h, m: mi, text: `${h}:${String(mi).padStart(2, "0")}` };
}
// "30 minutes", "2 hours", "90 min", "1h"
function span(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i);
  if (!m) return null;
  const n = Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1);
  return n > 0 ? n : null;
}
const OFF = /^(off|no|never|none)$/i;
const ON = /^(on|yes|always)$/i;

const TRIGGERS = [
  { key: "arrive", match: /^when i arrive$/, read: (v) => (OFF.test(v) ? { on: false } : (() => { const m = v.match(/^(?:after\s+)?(.+?)\s+away$/i); const n = m ? span(m[1]) : ON.test(v) ? 30 : null; return n ? { on: true, awayMinutes: n } : null; })()), how: 'like "after 30 minutes away", or "off"' },
  { key: "inbox", match: /^when a file lands in (the )?inbox$/, read: (v) => (OFF.test(v) ? { on: false } : ON.test(v) ? { on: true } : null), how: '"on" or "off"' },
  { key: "card", match: /^when a card is waiting$/, read: (v) => (OFF.test(v) ? { on: false } : ON.test(v) ? { on: true } : null), how: '"on" or "off"' },
  { key: "longRun", match: /^when a long run finishes$/, read: (v) => (OFF.test(v) ? { on: false } : (() => { const n = span(v.replace(/^(longer than|over|after)\s+/i, "")); return n ? { on: true, minutes: n } : null; })()), how: 'like "longer than 10 minutes", or "off"' },
  { key: "quiet", match: /^quiet hours$/, read: (v) => (OFF.test(v) ? { on: false } : (() => { const m = v.match(/^(?:from\s+)?([\d:apm\s]+?)\s*(?:-|–|to)\s*([\d:apm\s]+)$/i); const a = m && clock(m[1]); const b = m && clock(m[2]); return a && b ? { on: true, from: a.text, to: b.text } : null; })()), how: 'two times like "21:00-9:00", or "off"' },
  { key: "morning", match: /^morning check-?in$/, read: (v) => (OFF.test(v) ? { on: false } : (() => { const c = clock(v); return c ? { on: true, at: c.text } : null; })()), how: 'a time like "8:00", or "off"' },
];

export function parse(text) {
  const triggers = {};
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
      const n = i + 1;
      if (!m) return problems.push({ line: n, why: `I can't read line ${n} ("${raw.trim()}"). Write it as "trigger: setting", like "morning check-in: 8:00".` });
      const word = m[1].trim().toLowerCase().replace(/\s+/g, " ");
      const value = m[2].trim();
      // a site's mode: "x: read only" (the default for every held site), or "x: ask me"
      const site = SITE_ALIASES[word] || word;
      if ((SITES[site] || /^(read[ -]?only|ask me)$/i.test(value)) && !/^watch\s/.test(word) && !TRIGGERS.some((t) => t.match.test(word)))
        return problems.push({ line: n, key: `mode:${site}`, why: `Line ${n} ("${raw.trim()}") isn't read any more: whether a site is read only is the "use:" line of its file in Watches/.` });
      // Since 23 Nov (Stage 14) each watch is its own file in Watches/ (house/watches.mjs): a
      // watch line here is not read, and saying so is better than two places that disagree.
      const w = word.match(/^watch\s+(.+)$/);
      if (w) return problems.push({ line: n, key: `watch:${w[1]}`, why: `Line ${n} ("${raw.trim()}") isn't read any more: each watch is its own file in Watches/ on the Desktop now (for example Watches/${w[1][0].toUpperCase()}${w[1].slice(1)}.md).` });
      const t = TRIGGERS.find((t) => t.match.test(word));
      if (!t) return problems.push({ line: n, why: `Line ${n} names a trigger I don't know, "${m[1].trim()}". The triggers are: when I arrive, when a file lands in Inbox, when a card is waiting, when a long run finishes, morning check-in and quiet hours.` });
      const r = t.read(value);
      if (!r) return problems.push({ line: n, key: t.key, why: `Line ${n} (${m[1].trim()}): I can't read "${value}". Write it ${t.how}.` });
      triggers[t.key] = { ...r, line: n };
    });
  return { triggers, notes, problems };
}

// What holds now: each line that reads well, else the trigger's last good setting.
export function settle(text, before = null) {
  const p = parse(text);
  const triggers = {};
  for (const t of TRIGGERS) {
    if (p.triggers[t.key]) triggers[t.key] = p.triggers[t.key];
    else if (before?.triggers?.[t.key]) {
      triggers[t.key] = before.triggers[t.key];
      const bad = p.problems.find((x) => x.key === t.key);
      if (bad) bad.why += " Keeping the last setting.";
    } else triggers[t.key] = { on: false };
  }
  return { triggers, notes: p.notes, problems: p.problems.map((x) => x.why), text };
}

// Every host the act-as-him check holds actions on: the three he named on 23 Nov (he is signed in
// there, watched or not) and every site that has a watch file, on or off (`watches` from
// house/watches.mjs readWatches).
export function gatedHosts(watches = {}) {
  const hosts = new Set(Object.values(SITES).flatMap((s) => s.hosts));
  for (const w of Object.values(watches || {})) for (const h of w.hosts || []) hosts.add(h);
  return [...hosts];
}
// How a held site may be used: "read only" (the default: anything that would act as him is refused,
// no card) or "ask me" (held as a card for his yes), from the "use:" line of its watch file.
export function modeFor(watches, host) {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  for (const w of Object.values(watches || {})) if ((w.hosts || []).some((x) => h === x || h.endsWith("." + x))) return w.use || "read only";
  return "read only";
}
export const onHost = (host, hosts) => {
  const h = String(host || "").toLowerCase().replace(/^www\./, "");
  return hosts.some((x) => h === x || h.endsWith("." + x));
};

// Is a watch due now? Within its hours, and its last look at least `every` minutes ago.
const mins = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
export function inHours(w, now = new Date()) {
  if (!w.from || !w.to) return true;
  const n = now.getHours() * 60 + now.getMinutes();
  const a = mins(w.from);
  const b = mins(w.to);
  return a <= b ? n >= a && n < b : n >= a || n < b;
}
export function due(w, lastAt, now = new Date()) {
  if (!w?.on || !inHours(w, now)) return false;
  return !lastAt || now - new Date(lastAt) >= w.every * 60000;
}
// Quiet hours (his "DND", 23 Nov): when they end, if `now` is inside them, else null.
export function quietUntil(q, now = new Date()) {
  if (!q?.on) return null;
  const w = { from: q.from, to: q.to };
  if (!inHours(w, now)) return null;
  const [h, m] = q.to.split(":").map(Number);
  let end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m);
  if (end <= now) end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, m);
  return end;
}
// Has today's morning time come, and not yet been done today?
export function morningDue(m, doneDay, now = new Date()) {
  if (!m?.on) return false;
  const today = localDay(now);
  if (doneDay === today) return false;
  const n = now.getHours() * 60 + now.getMinutes();
  // only within two hours of the time: a computer that was off all morning doesn't greet at 4 pm
  return n >= mins(m.at) && n < mins(m.at) + 120;
}
export const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function readText(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}
export function writeText(file, text) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", text);
  renameSync(file + ".tmp", file);
}
export const exists = existsSync;
export const mtimeOf = (file) => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return 0;
  }
};
