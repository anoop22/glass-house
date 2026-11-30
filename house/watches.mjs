// The watches (Stage 14): one plain file per watched account in Watches/ on its Desktop, Anoop's
// choice on 23 Nov ("one file per watch"). The folder is the list: a new file is a new watch, a
// removed file is a removed watch (a copy goes to Watches/.removed/ so a mistake can be undone).
//
//   site: LinkedIn                              <- a few short settings lines at the top
//   address: https://www.linkedin.com/feed/
//   every: 3 hours
//   between: 9:00-21:00
//   tell me: as it happens, and weekly on Sunday at 9:00
//   use: read only
//   watching: on
//   effort: deep                                <- how deep a look digs (quick to exhaustive)
//                                               <- the first empty line ends the settings
//   What to look for, in his words ...          <- everything below is his notes
//
// The file is the truth. The house's one wake engine (house/wake.mjs) reads the folder at start and
// whenever it changes, works out each watch's next look and each digest's next time from these
// files and the times of the last looks, and sleeps until the nearest. The app reads and writes the
// same files (GET/POST /api/watches), and so can he in its Finder, or pi when he asks.
//
// A file it can't use is said plainly (in the chat and on that watch in the app), and the watch
// keeps its last good setting.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { SITES as KNOWN, inHours } from "./checkins.mjs";
import { sessionRuns } from "./wallet.mjs";
import { subscriptionPlans } from "./cli-providers.mjs";
import { EFFORTS, TARGETS, readEffort } from "./research.mjs";
import { consoleLine } from "./console.mjs";

// Sites offered when he adds an account, with a first draft he can change. Any other site works
// from its address. Hosts: where the act-as-him judge holds actions for that watch.
export const OFFERED = {
  gmail: { site: "Gmail", address: KNOWN.gmail.url, hosts: KNOWN.gmail.hosts, every: 30, from: "8:00", to: "23:00", notes: "Mail from a real person to me (not newsletters, receipts or ads), and anything that needs a reply soon." },
  x: { site: "X", address: KNOWN.x.url, hosts: KNOWN.x.hosts, every: 120, from: "8:00", to: "23:00", notes: "Replies, mentions and messages to me. Skip the rest." },
  reddit: { site: "Reddit", address: KNOWN.reddit.url, hosts: KNOWN.reddit.hosts, every: 120, from: "8:00", to: "23:00", notes: "Replies and messages to me. Skip the rest." },
  linkedin: { site: "LinkedIn", address: "https://www.linkedin.com/feed/", hosts: ["linkedin.com"], every: 180, from: "9:00", to: "21:00", digest: { kind: "weekly", day: 0, at: "9:00" }, notes: "Messages from people, invitations from people I know, and anyone writing to me about work. Skip likes, ads and the feed's suggestions." },
  youtube: { site: "YouTube", address: "https://www.youtube.com/feed/subscriptions", hosts: ["youtube.com"], every: 360, from: "9:00", to: "22:00", now: false, digest: { kind: "weekly", day: 0, at: "9:00" }, notes: "New videos from the channels I subscribe to, in a line each. Skip shorts and suggestions." },
  whatsapp: { site: "WhatsApp", address: "https://web.whatsapp.com/", hosts: ["web.whatsapp.com", "whatsapp.com"], every: 60, from: "8:00", to: "22:00", notes: "Messages to me from a person, said in a line: who and what. Don't open a chat that is unread (that marks it read)." },
  facebook: { site: "Facebook", address: "https://www.facebook.com/", hosts: ["facebook.com", "messenger.com"], every: 360, from: "9:00", to: "21:00", now: false, digest: { kind: "weekly", day: 0, at: "9:00" }, notes: "Messages and notifications from family and friends. Skip the feed, ads and groups." },
  instagram: { site: "Instagram", address: "https://www.instagram.com/", hosts: ["instagram.com"], every: 360, from: "9:00", to: "21:00", now: false, digest: { kind: "weekly", day: 0, at: "9:00" }, notes: "Messages to me and comments on my posts. Skip the feed and reels." },
};

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function clock(s) {
  const m = String(s).trim().match(/^(\d{1,2})(?::(\d\d))?\s*(am|pm)?$/i);
  if (!m) return null;
  let h = Number(m[1]);
  const mi = Number(m[2] || 0);
  const ap = m[3]?.toLowerCase();
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  if (h > 23 || mi > 59) return null;
  return `${h}:${String(mi).padStart(2, "0")}`;
}
function span(s) {
  const m = String(s).trim().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours)$/i);
  if (!m) return null;
  const n = Number(m[1]) * (/^h/i.test(m[2]) ? 60 : 1);
  return n >= 5 ? n : null;
}
export const spanWords = (n) => (n % 60 === 0 ? `${n / 60} hour${n === 60 ? "" : "s"}` : `${n} minutes`);

// "as it happens", "daily at 20:00", "weekly on Sunday at 9:00", or two of them joined by "and".
export function readTellMe(v) {
  const out = { now: false, digest: null };
  const parts = String(v).toLowerCase().split(/\s*(?:,|\band\b|\+)\s*/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return null;
  for (const p of parts) {
    if (/^(as it happens|right away|at once|now)$/.test(p)) out.now = true;
    else if (/^(nothing|never|off|no)$/.test(p)) continue;
    else {
      const d = p.match(/^(?:a\s+)?(?:daily|every day)(?:\s+digest)?\s+(?:at\s+)?(.+)$/);
      const w = p.match(/^(?:a\s+)?(?:weekly|every week)(?:\s+digest)?\s+(?:on\s+)?([a-z]+)\s+(?:at\s+)?(.+)$/);
      if (d && clock(d[1]) && !out.digest) out.digest = { kind: "daily", at: clock(d[1]) };
      else if (w && clock(w[2]) && DAYS.findIndex((x) => x.startsWith(w[1].slice(0, 3))) >= 0 && !out.digest) out.digest = { kind: "weekly", day: DAYS.findIndex((x) => x.startsWith(w[1].slice(0, 3))), at: clock(w[2]) };
      else return null;
    }
  }
  return out;
}
export function tellMeWords({ now, digest }) {
  const parts = [];
  if (now) parts.push("as it happens");
  if (digest?.kind === "daily") parts.push(`daily at ${digest.at}`);
  if (digest?.kind === "weekly") parts.push(`weekly on ${DAYS[digest.day][0].toUpperCase()}${DAYS[digest.day].slice(1)} at ${digest.at}`);
  return parts.length ? parts.join(", and ") : "nothing";
}
export const digestKey = (d) => (d ? (d.kind === "daily" ? `daily ${d.at}` : `weekly ${DAY_SHORT[d.day]} ${d.at}`) : null);
export const digestWords = (d) => (d ? (d.kind === "daily" ? `daily at ${d.at}` : `${DAY_SHORT[d.day]} at ${d.at}`) : "");

const hostOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
};
// every host a watch's address stands for: a known site's whole set (x.com and twitter.com), else its own
export function hostsFor(address) {
  const h = hostOf(address);
  if (!h) return [];
  for (const s of [...Object.values(KNOWN), ...Object.values(OFFERED)]) if (s.hosts.some((x) => h === x || h.endsWith("." + x))) return [...new Set([...s.hosts, h])];
  return [h];
}

export const KEYS = ["site", "address", "every", "between", "tell me", "use", "watching", "effort"];

// One file's text -> { settings, notes, problems }. settings has only what read well.
export function parseWatch(text, fileName = "") {
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  const settings = {};
  const problems = [];
  let i = 0;
  for (; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) break;
    const m = raw.match(/^\s*([a-z][a-z ]*?)\s*:\s*(.*)$/i);
    const key = m?.[1].toLowerCase();
    if (!m || !KEYS.includes(key)) {
      problems.push(`I can't read "${raw.trim()}" at the top. The settings lines are: ${KEYS.join(", ")}; leave an empty line before your notes.`);
      continue;
    }
    const v = m[2].trim();
    if (key === "site") v ? (settings.site = v) : problems.push("site: needs a name.");
    else if (key === "address") hostOf(v) && /^https?:\/\//i.test(v) ? (settings.address = v) : problems.push(`"${v}" is not an address (write it like https://www.linkedin.com/).`);
    else if (key === "every") span(v.replace(/^every\s+/i, "")) ? (settings.every = span(v.replace(/^every\s+/i, ""))) : problems.push(`every: "${v}" isn't a time I can use (write it like "30 minutes" or "2 hours"; 5 minutes at least).`);
    else if (key === "between") {
      const h = v.match(/^(?:from\s+)?([\d:apm\s]+?)\s*(?:-|–|to|and)\s*([\d:apm\s]+)$/i);
      if (/^(any time|all day|always)$/i.test(v)) Object.assign(settings, { from: null, to: null });
      else if (h && clock(h[1]) && clock(h[2])) Object.assign(settings, { from: clock(h[1]), to: clock(h[2]) });
      else problems.push(`between: "${v}" isn't two times I can use (write it like "8:00-23:00").`);
    } else if (key === "tell me") {
      const t = readTellMe(v);
      t ? Object.assign(settings, { now: t.now, digest: t.digest }) : problems.push(`tell me: "${v}" — write "as it happens", "daily at 20:00", "weekly on Sunday at 9:00", or two of them with "and".`);
    } else if (key === "use") {
      /^read[ -]?only$/i.test(v) ? (settings.use = "read only") : /^ask me$/i.test(v) ? (settings.use = "ask me") : problems.push(`use: "${v}" — write "read only" or "ask me".`);
    } else if (key === "effort") {
      readEffort(v) ? (settings.effort = readEffort(v)) : problems.push(`effort: "${v}" — write ${EFFORTS.join(", ")}.`);
    } else if (key === "watching") {
      /^(on|yes)$/i.test(v) ? (settings.on = true) : /^(off|no|paused)$/i.test(v) ? (settings.on = false) : problems.push(`watching: "${v}" — write "on" or "off".`);
    }
  }
  const notes = lines.slice(i + 1).join("\n").replace(/^\n+/, "").replace(/\s+$/, "");
  return { settings, notes, problems: problems.map((p) => `${fileName ? `Watches/${fileName}: ` : ""}${p}`) };
}

// A whole watch, with defaults for what the file leaves out, and the last good setting for what it
// gets wrong. Needs a site and an address (a known name gives the address).
export function settleWatch(text, fileName, before = null) {
  const name = basename(fileName, ".md");
  const p = parseWatch(text, fileName);
  const known = OFFERED[name.toLowerCase()];
  const s = { ...p.settings };
  const def = { site: name, address: known?.address, every: known?.every ?? 120, from: known?.from ?? "8:00", to: known?.to ?? "23:00", now: true, digest: null, use: "read only", on: true, effort: "quick" };
  const w = {};
  for (const k of ["site", "address", "every", "from", "to", "now", "digest", "use", "on", "effort"]) w[k] = k in s ? s[k] : before && k in before ? before[k] : def[k];
  if (!w.address) p.problems.push(`Watches/${fileName}: I don't know where ${w.site} is: add a line "address: https://…".`);
  const kept = p.problems.length && before ? " Keeping its last good setting." : "";
  return {
    key: name.toLowerCase(),
    file: fileName,
    name: w.site,
    url: w.address,
    hosts: w.address ? hostsFor(w.address) : [],
    every: w.every,
    from: w.from,
    to: w.to,
    now: w.now,
    digest: w.digest,
    use: w.use,
    effort: w.effort,
    on: w.on && !!w.address,
    notes: p.notes,
    text,
    problems: p.problems.map((x) => x + kept),
  };
}

export function watchText(w) {
  const lines = [
    `site: ${w.name || w.site}`,
    `address: ${w.url || w.address}`,
    `every: ${spanWords(w.every)}`,
    `between: ${w.from && w.to ? `${w.from}-${w.to}` : "any time"}`,
    `tell me: ${tellMeWords(w)}`,
    `use: ${w.use || "read only"}`,
    `watching: ${w.on === false ? "off" : "on"}`,
    `effort: ${w.effort || "quick"}`,
  ];
  return `${lines.join("\n")}\n\n${String(w.notes || "").replace(/\s+$/, "")}\n`;
}

const isWatchFile = (n) => n.endsWith(".md") && !n.startsWith(".");
export function listWatchFiles(dir) {
  try {
    return readdirSync(dir).filter(isWatchFile).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}
// The folder now, each watch settled against its last good self.
export function readWatches(dir, before = {}) {
  const out = {};
  for (const f of listWatchFiles(dir)) {
    let text = "";
    try {
      text = readFileSync(join(dir, f), "utf8");
    } catch {
      continue;
    }
    const w = settleWatch(text, f, before[basename(f, ".md").toLowerCase()]);
    out[w.key] = w;
  }
  return out;
}
// What changed in the folder, cheaply: names, sizes and times.
export function folderSign(dir) {
  return listWatchFiles(dir)
    .map((f) => {
      try {
        const s = statSync(join(dir, f));
        return `${f}:${s.size}:${s.mtimeMs}`;
      } catch {
        return f;
      }
    })
    .join("|");
}

const safeName = (s) => String(s || "").replace(/[\/\\:*?"<>|\n\r]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
const write = (f, text) => {
  writeFileSync(f + ".tmp", text);
  renameSync(f + ".tmp", f);
};

// The app's change to one watch: the settings it sends over the file's own, his notes as sent.
// Settings that don't read well are refused here, before the file is touched.
export function saveWatch(dir, file, change) {
  const f = join(dir, basename(file));
  if (!existsSync(f)) throw Object.assign(new Error(`No watch file ${file}`), { status: 404 });
  const now = settleWatch(readFileSync(f, "utf8"), basename(file));
  const next = { ...now, ...change };
  const text = watchText(next);
  const check = settleWatch(text, basename(file));
  if (check.problems.length) throw Object.assign(new Error(check.problems.join(" ")), { status: 400 });
  write(f, text);
  return check;
}

// Removing keeps a copy in Watches/.removed/ (named with the time, so two removals don't collide).
export function removeWatch(dir, file) {
  const f = join(dir, basename(file));
  if (!existsSync(f)) throw Object.assign(new Error(`No watch file ${file}`), { status: 404 });
  const bin = join(dir, ".removed");
  mkdirSync(bin, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const to = join(bin, `${basename(file, ".md")} ${stamp}.md`);
  renameSync(f, to);
  return { removed: basename(file), kept: `Watches/.removed/${basename(to)}` };
}

// A new account: one of the offered sites by name, or any site by its address. It starts with a
// first draft he can change; read only from its first look.
export function addWatch(dir, { site, address }) {
  mkdirSync(dir, { recursive: true });
  const key = String(site || "").trim().toLowerCase();
  let w;
  if (OFFERED[key]) w = { ...OFFERED[key], name: OFFERED[key].site, url: OFFERED[key].address };
  else {
    let url = String(address || site || "").trim();
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;
    const host = hostOf(url);
    if (!host || !host.includes(".")) throw Object.assign(new Error("Pick a site from the list, or give an address like news.ycombinator.com"), { status: 400 });
    const name = safeName(site && !/[./]/.test(site) ? site : host.replace(/^(www|m)\./, ""));
    w = { name, url, every: 180, from: "9:00", to: "21:00", digest: { kind: "daily", at: "20:00" }, now: false, notes: `Anything new on ${host} that is about me or for me, in a line each, with its link. Skip ads and suggestions.` };
  }
  w = { now: true, digest: null, use: "read only", on: true, ...w };
  const fileName = `${safeName(w.name)}.md`;
  const f = join(dir, fileName);
  if (existsSync(f)) throw Object.assign(new Error(`There is a watch for ${w.name} already (Watches/${fileName}).`), { status: 409 });
  write(f, watchText(w));
  return settleWatch(readFileSync(f, "utf8"), fileName);
}

// ---------------------------------------------------------------- times
const minsOf = (t) => {
  const [h, m] = t.split(":").map(Number);
  return h * 60 + m;
};
const at = (d, t) => {
  const [h, m] = t.split(":").map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m, 0, 0);
};
// The next look: its last look plus `every`, moved to its hours if that falls outside them.
export function nextLook(w, lastAt, now = new Date()) {
  if (!w?.on) return null;
  let t = lastAt ? new Date(Math.max(now.getTime(), Date.parse(lastAt) + w.every * 60000)) : new Date(now);
  if (inHours(w, t)) return t;
  // the next time its hours open
  let open = at(t, w.from);
  if (open <= t) open = at(new Date(t.getFullYear(), t.getMonth(), t.getDate() + 1), w.from);
  return open;
}
// The most recent time a digest was due, at or before now.
export function lastDigestTime(d, now = new Date()) {
  let t = at(now, d.at);
  if (d.kind === "daily") return t <= now ? t : new Date(t.getTime() - 86400000);
  const back = (now.getDay() - d.day + 7) % 7;
  t = at(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back), d.at);
  return t <= now ? t : at(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 7), d.at);
}
export function nextDigestTime(d, now = new Date()) {
  const last = lastDigestTime(d, now);
  const step = d.kind === "daily" ? 1 : 7;
  return at(new Date(last.getFullYear(), last.getMonth(), last.getDate() + step), d.at);
}
// The digests the watches ask for, grouped by time: one mail per time, covering every watch on it.
export function digestGroups(watches) {
  const g = {};
  for (const w of Object.values(watches)) {
    if (!w.on || !w.digest) continue;
    const k = digestKey(w.digest);
    (g[k] ||= { key: k, digest: w.digest, watches: [] }).watches.push(w.key);
  }
  return g;
}
// Looks a day: how many times it looks in its hours.
export function looksPerDay(w) {
  if (!w?.on) return 0;
  const span = w.from && w.to ? (minsOf(w.to) - minsOf(w.from) + 1440) % 1440 || 1440 : 1440;
  return Math.max(1, Math.ceil(span / w.every));
}

// ---------------------------------------------------------------- looks
// Every look, one JSON line in the house's data folder (looks.jsonl): when, which watch, whether he
// was signed in, what it saw, which of his notes made it worth telling, how he was told, and what
// it cost. The Diary has a line for each too; this file is what the app and the digests read.
export function recordLook(dataDir, look) {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "looks.jsonl"), JSON.stringify(look) + "\n", { flag: "a" });
  consoleLine(`watch look recorded: ${look.watch || look.name || ""} ${look.told ? `(told: ${look.told})` : ""}`);
}
export function readLooks(dataDir, { key = null, since = null } = {}) {
  let text = "";
  try {
    text = readFileSync(join(dataDir, "looks.jsonl"), "utf8");
  } catch {
    return [];
  }
  const t = since ? Date.parse(since) : 0;
  const out = [];
  for (const l of text.split("\n")) {
    if (!l) continue;
    try {
      const r = JSON.parse(l);
      if ((!key || r.watch === key) && Date.parse(r.at) > t) out.push(r);
    } catch {}
  }
  return out;
}

// What a look costs, from the session files its pi wrote, by the ledger's own rule
// (house/wallet.mjs): a call paid per use (OpenRouter) is money; a call on one of his plans (the
// screen work on his ChatGPT plan) costs nothing, and its catalog price is kept apart.
export function lookCost(files, plans = subscriptionPlans()) {
  let money = 0;
  let onPlan = 0;
  for (const f of files)
    for (const r of sessionRuns(f)) {
      if (plans.has(r.plan)) onPlan += r.totals.cost || 0;
      else money += r.totals.cost || 0;
    }
  return { money, onPlan };
}
// The session files of one look: those its pi started between the look's start and end.
export function lookFiles(sessionsDir, look) {
  const dir = join(sessionsDir, "watches");
  const a = Date.parse(look.started || look.at) - 5000;
  const b = Date.parse(look.at) + 5000;
  return listFiles(dir)
    .filter((n) => {
      const t = Date.parse(n.slice(0, 24).replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z/, "T$1:$2:$3.$4Z"));
      return t >= a && t <= b;
    })
    .map((n) => join(dir, n));
}
const listFiles = (dir) => {
  try {
    return readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
};

// A digest: one short mail covering, for each watch on that time, what its looks found and haven't
// told him yet (the "waiting" things in its seen list, WT-10), with links. Written from those lines
// themselves, no model (so it costs nothing and says only what the looks said).
export function digestMail(group, watches, { waiting = {}, looks = {} } = {}, { since, at = new Date() } = {}) {
  const day = at.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  const subject = `${group.digest.kind === "daily" ? "Daily" : "Weekly"} digest, ${day}`;
  const parts = [];
  const shaped = [];
  let things = 0;
  for (const key of group.watches) {
    const w = watches[key];
    const n = (looks[key] || []).length;
    const all = [...(waiting[key] || [])].sort((a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99) || String(a.at).localeCompare(String(b.at)));
    const items = all.slice(0, TELL_CAP).map((it) => {
      const link = /^https?:\/\//.test(String(it.id || "")) ? it.id : null;
      if (it.shaped_by) shaped.push(it.shaped_by);
      return `- ${link ? `[${it.what}](${link})` : it.what}${it.why ? ` — ${it.why}` : ""}${it.shaped_by ? ` (from what you shared: ${it.shaped_by})` : ""}`;
    });
    things += items.length;
    const signedOut = (looks[key] || []).at(-1)?.signed_in === false;
    const head = `**${w?.name || key}** · ${n} look${n === 1 ? "" : "s"}${signedOut ? " · not signed in at the last look" : ""}`;
    const more = all.length - items.length;
    parts.push(items.length ? `${head}\n\n${items.join("\n")}${more ? `\n\n${more} more of less weight are in Watches/Seen/${basename(w?.file || `${key}.md`, ".md")}.jsonl.` : ""}` : `${head}\n\nNothing new to tell.`);
  }
  const from = since ? new Date(since).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" }) : "the start";
  // SL-5: which of the links he shared shaped what was picked and how it was ranked
  const uniq = [...new Set(shaped)];
  const shapedPart = uniq.length ? `\n\n**Shaped by what you shared** (your interests from your Library, Library/interests.md):\n\n${uniq.map((s) => `- ${s}`).join("\n")}` : "";
  const body = `What your watches found since ${from} and haven't told you yet.\n\n${parts.join("\n\n")}${shapedPart}\n`;
  return { subject, body, things, shaped: uniq };
}

// ---------------------------------------------------------------- the rows the apps show
// One row per watch, from the files, the last looks and the wake engine's last look times: whether
// he is signed in (as its last look saw it, never assumed), how often and when, how it tells him,
// read only, its last look and what it found, its next look, and what it costs a day (its last
// looks' average price times its looks a day).
export function watchRows(watches, { dataDir, sessionsDir = null, watchesDir = null, watchLast = {}, watching = null, now = new Date() } = {}) {
  const all = readLooks(dataDir);
  let plans = null;
  const costOf = (l) => {
    if (!sessionsDir) return typeof l.cost === "number" ? { money: l.cost, onPlan: 0 } : null;
    const files = lookFiles(sessionsDir, l);
    if (!files.length) return null;
    return lookCost(files, (plans ||= subscriptionPlans()));
  };
  return Object.values(watches).map((w) => {
    const looks = all.filter((l) => l.watch === w.key);
    const last = looks.at(-1) || null;
    const seen = [...looks].reverse().find((l) => l.signed_in != null);
    const priced = looks.slice(-10).map(costOf).filter(Boolean);
    const perLook = priced.length ? priced.reduce((a, c) => a + c.money, 0) / priced.length : null;
    const planPerLook = priced.length ? priced.reduce((a, c) => a + c.onPlan, 0) / priced.length : null;
    let next = nextLook(w, watchLast[w.key], now);
    return {
      key: w.key,
      file: w.file,
      name: w.name,
      url: w.url,
      hosts: w.hosts,
      on: w.on,
      every: w.every,
      everyWords: spanWords(w.every),
      from: w.from,
      to: w.to,
      now: w.now,
      digest: w.digest,
      tellMe: tellMeWords(w),
      use: w.use,
      effort: w.effort,
      lookMinutes: TARGETS[w.effort || "quick"].lookMinutes,
      notes: w.notes,
      problems: w.problems,
      signedIn: seen ? { value: seen.signed_in, at: seen.at } : null,
      last: last ? { at: last.at, summary: last.summary, worth: last.worth_telling, told: last.told, note: last.note } : null,
      recent: looks.slice(-6).reverse().map((l) => ({ at: l.at, summary: l.summary, worth: l.worth_telling, told: l.told, note: l.note, signed_in: l.signed_in, effort: l.effort || null, evidence: l.evidence || null })),
      looking: watching === w.key,
      next: next ? next.toISOString() : null,
      perLook,
      looksPerDay: looksPerDay(w),
      costPerDay: perLook == null ? null : perLook * looksPerDay(w),
      seen: watchesDir ? (() => {
        const all = [...readSeen(seenFile(watchesDir, w)).values()];
        return { file: `Watches/Seen/${basename(w.file, ".md")}.jsonl`, things: all.length, told: all.filter((r) => TOLD.has(r.told)).length, waiting: all.filter((r) => r.told === "waiting").length };
      })() : null,
      // what its screen work would cost at catalog prices, on one of his plans (so $0 to him)
      planPerDay: planPerLook ? planPerLook * looksPerDay(w) : 0,
    };
  });
}

// ---------------------------------------------------------------- what it has seen (WT-10)
// Each watch keeps a seen list, Watches/Seen/<Name>.jsonl: one plain JSON line per thing a look saw
// (a post, thread or mail), by its link or ID, appended, never rewritten:
//   {"at":"2026-11-23T22:35:26Z","id":"https://x.com/sam/status/1","what":"@sam replied ...","told":"now"}
// told: "no" (seen, not worth telling), "now" (told as it happened), "waiting" (kept for the digest),
// "digest" (sent in a digest). A thing's state is its last line. An update or a digest never tells a
// thing whose state is already "now" or "digest"; a digest is built only from the "waiting" ones.
export const TOLD = new Set(["now", "digest"]);
export const seenFile = (dir, w) => join(dir, "Seen", `${basename(w.file || `${w.name}.md`, ".md")}.jsonl`);
export const seenKey = (it) => String(it?.link || it?.id || it?.what || "").trim().toLowerCase().replace(/\/+$/, "").replace(/\s+/g, " ");
export function readSeen(file) {
  const now = new Map();
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return now;
  }
  for (const l of text.split("\n")) {
    if (!l.trim()) continue;
    try {
      const r = JSON.parse(l);
      const k = seenKey(r);
      if (k) now.set(k, { ...now.get(k), ...r });
    } catch {}
  }
  return now;
}
export function appendSeen(file, rows) {
  if (!rows.length) return;
  mkdirSync(join(file, ".."), { recursive: true });
  consoleLine(`seen list: ${rows.length} thing${rows.length === 1 ? "" : "s"} added (${file.split("/").pop()})`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", { flag: "a" });
}
// A look's report against the seen list: which worth-telling items are new, and the lines to append
// (every thing it saw, with what became of it). `how` is "now", "waiting" or "no" for new finds.
// Cutting through the noise (DR-6): the new finds are told most important first (the look's rank,
// by his notes) and only the first `cap` of them; the rest go on the list as seen and not told,
// so they don't come back as news later.
export const TELL_CAP = 5;
export function sortLook(seen, report, how, at = new Date().toISOString(), refs = [], cap = TELL_CAP) {
  const byRef = new Map(refs.map((r) => [r.ref, r]));
  // the key of a thing: the entry the look said it is the same as, else its own link or id
  const keyOf = (it) => {
    const same = byRef.get(String(it?.same_as || "").trim());
    return same ? same.key : seenKey(it);
  };
  const idOf = (it) => byRef.get(String(it?.same_as || "").trim())?.id || it.link || it.id || it.what;
  const fresh = [];
  const already = [];
  const rows = [];
  const keysWorth = new Set();
  const ranked = [...(report.items || [])].map((it, i) => ({ it, i })).sort((a, b) => (Number(a.it.rank) || 99) - (Number(b.it.rank) || 99) || a.i - b.i).map((x) => x.it);
  for (const it of ranked) {
    const k = keyOf(it);
    if (!k) continue;
    keysWorth.add(k);
    const before = seen.get(k);
    if (before && (TOLD.has(before.told) || before.told === "waiting")) {
      already.push({ ...it, told: before.told });
      continue;
    }
    const rank = fresh.length + 1;
    if (how !== "no" && fresh.length >= cap) {
      rows.push({ at, id: idOf(it), what: it.what, ...(it.why ? { why: it.why } : {}), told: "no", cut: `below the first ${cap}` });
      continue;
    }
    fresh.push({ ...it, rank });
    rows.push({ at, id: idOf(it), what: it.what, ...(it.why ? { why: it.why } : {}), ...(it.shaped_by ? { shaped_by: it.shaped_by } : {}), rank, told: how });
  }
  for (const it of report.seen || []) {
    const k = keyOf(it);
    if (!k || keysWorth.has(k) || seen.has(k)) continue;
    keysWorth.add(k);
    rows.push({ at, id: idOf(it), what: it.what, told: "no" });
  }
  return { fresh, already, rows };
}
// What a digest sends: every thing still waiting, per watch.
export function waitingFor(file) {
  return [...readSeen(file).values()].filter((r) => r.told === "waiting");
}
// The seen list as the next look is shown it: the newest entries, each with a short ref (s1, s2,
// ...) it gives back as same_as for a thing it recognises, so the same mail or post read a little
// differently off the screen is still the same entry. Told ones first, so they are never cut.
export function seenForLook(file, n = 120) {
  const all = [...readSeen(file).entries()].map(([key, r]) => ({ key, ...r }));
  const told = all.filter((r) => r.told !== "no");
  const rest = all.filter((r) => r.told === "no").slice(-Math.max(0, n - told.length));
  return [...told.slice(-n), ...rest].map((r, i) => ({ ref: `s${i + 1}`, key: r.key, id: r.id, what: r.what, told: r.told }));
}
