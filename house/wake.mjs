// It speaks first (Stage 11). The house wakes by itself only for what Anoop's check-ins file lists
// (house/checkins.mjs): he arrives, a file lands in Inbox, a card is waiting, a long run finishes,
// the morning check-in, and each watch at its own rate. There is no heartbeat: the clock below
// only looks whether the morning time or a watch is due; it never wakes a model by itself.
//
// Every wake is decided (SF-6): a cheap model (the "wake" line of his models file) is given the
// reason and where things are, and chooses to work, to speak or to rest; the choice and the reason
// go in the Diary, one line per wake. Work and speak start a run in the chat that is its own: the
// run's first message is "[woke: …]" (the page shows it as a quiet line he can open, never as his
// message). When it speaks and he isn't looking, a notice goes to the keeper for his phone.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, watch as watchFs, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendDiary } from "./memory.mjs";
import { SEED, morningDue, localDay, mtimeOf, quietUntil, readText, settle, writeText } from "./checkins.mjs";
import { appendSeen, digestGroups, digestMail, digestWords, folderSign, lastDigestTime, nextDigestTime, nextLook, readLooks, readSeen, readWatches, recordLook, seenFile, seenForLook, sortLook, waitingFor } from "./watches.mjs";
import { chosen } from "./models-file.mjs";
import { listWaiting } from "./waiting.mjs";
import { oneShot, jsonIn } from "./oneshot.mjs";
import { deliver, listMail } from "./mailbox.mjs";
import { markdownPdf } from "./report-pdf.mjs";

// A digest's PDF: its markdown kept in the data folder's digests/, the PDF beside it.
async function digestPdf(data, mail) {
  const dir = join(data, "digests");
  mkdirSync(dir, { recursive: true });
  const name = `${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")} ${String(mail.subject).replace(/[^\w ,.-]+/g, "").trim().slice(0, 60)}`;
  const md = join(dir, `${name}.md`);
  writeFileSync(md, `# ${mail.subject}\n\n${mail.body}\n`);
  const r = await markdownPdf(md, { title: mail.subject });
  return r.ok ? r.file : null;
}

// what goes in his quiet hours by its own hours: a watch's look, a digest (plan() names them so)
const WATCH_WORK = /^(look|digest):/;

// The subject of a message it sends him, by why it woke.
const SUBJECT = {
  arrive: () => "Welcome back",
  morning: () => "Morning check-in",
  inbox: (d) => `About ${d.names?.join(", ")}`,
  card: (d) => `Waiting for you: ${d.title}`,
  "long run": () => "A long run finished",
  "watch found": (d) => `${d.site} update`,
  digest: (d) => d.subject,
};

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[wake]", ...a);
export const MARK = "[woke:";
export const isWake = (text) => String(text || "").startsWith(MARK);
export const wakeReason = (text) => (isWake(text) ? String(text).slice(MARK.length, String(text).indexOf("]")).trim() : null);

const LOOKING_MS = 75000; // a page that said "looking" this recently, with its stream open
const ago = (ms) => {
  const m = Math.round(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"} ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
};
const when = (iso) => (iso ? `${new Date(iso).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })} (${ago(Date.now() - Date.parse(iso))})` : "never");
const cut = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));

// What each reason asks of the run it starts; the rest is in his check-ins file, which it is given.
const ASK = {
  arrive: () => "Greet him: what you did since you last spoke (from the Diary), what waits for him, and one question about what he wants to do or what he is doing. Two to four short sentences.",
  morning: () => "This is the morning check-in: what you finished overnight, where things are on the journey, and the one thing that needs him. Short.",
  inbox: (d) => `A file landed in your Inbox: ${d.names.join(", ")}. Look at it, then say a word to him about it: what it is and what you could do with it.`,
  card: (d) => `This is waiting for his answer: "${d.title}". Tell him in a line or two why it matters.`,
  "long run": (d) => `A long run just finished (${d.minutes} minutes) while he wasn't looking. Tell him in one or two lines what came of it.`,
  watch: (d) =>
    `Your ${d.site} watch found something:\n${JSON.stringify(d.report, null, 2)}\nTell him only the items above, in their order (most important first), one line each: what it is, with its link, and in a few words why it matters to him by his notes. Nothing else from the look, no headlines that aren't items. ${d.site} is read only (his choice): don't suggest actions or offer replies or drafts; he will say if he wants anything done.`,
};

// A look stopped because a chat run needed the screen (POST /api/screen/claim) looks again once the chat
// is idle, a few times at most (29 Nov: every message stopped looks, and each stopped look was lost).
export const SCREEN_NEEDED = "a chat run needed the screen";
export const LOOK_AGAIN_MS = 2 * 60000;
export const LOOK_TRIES = 3;

export class Wake {
  constructor({ cfg, isBusy, startRun, houseSays, freshConversation, wallet, runWatch, abortWatch }) {
    Object.assign(this, { cfg, isBusy, startRun, houseSays, freshConversation, wallet, runWatch, abortWatch });
    this.file = cfg.checkinsFile;
    this.watchesDir = cfg.watchesDir || join(cfg.data, "Watches");
    this.watchSet = {};
    this.stateFile = join(cfg.data, "wake.json");
    this.noticesFile = join(cfg.data, "notices.jsonl");
    this.presenceFile = join(cfg.data, "presence.jsonl");
    this.state = { morningDone: null, watchLast: {}, digestLast: {}, lastSpokeAt: null, lastHere: null, quietSpent: null, notices: 0, ...this.read() };
    this.state.digestLast ||= {};
    this.devices = new Map(); // device -> { looking, at }
    this.queue = [];
    this.working = false;
    this.selfRun = null;
    this.said = new Set();
    this.settled = null;
    // the mailbox's messages already there are not news
    this.mailSeen = new Set(cfg.mail ? listMail(cfg.mail).map((m) => m.id) : []);
    if (!existsSync(this.file)) writeText(this.file, SEED);
    mkdirSync(this.watchesDir, { recursive: true });
    this.load();
  }

  read() {
    try {
      return JSON.parse(readFileSync(this.stateFile, "utf8"));
    } catch {
      return {};
    }
  }
  save() {
    writeFileSync(this.stateFile + ".tmp", JSON.stringify(this.state, null, 2) + "\n");
    renameSync(this.stateFile + ".tmp", this.stateFile);
  }
  log(m) {
    console.log(`[${new Date().toISOString()}] ${m}`);
  }
  diary(line) {
    try {
      appendDiary(this.cfg.diary, line);
    } catch (e) {
      debug("diary", e.message);
    }
  }

  // ------------------------------------------------------------ his files
  // Read his check-ins file and the watch files now (at start, and whenever one changes). A problem
  // is said once while it stands; the trigger or watch keeps its last good setting.
  load() {
    const text = readText(this.file) ?? "";
    this.settled = settle(text, this.settled);
    this.watchSet = readWatches(this.watchesDir, this.watchSet);
    const problems = [...this.settled.problems.map((p) => `Your check-ins file (Me/check-ins.md in its computer): ${p}`), ...Object.values(this.watchSet).flatMap((w) => w.problems)];
    const now = new Set(problems);
    for (const p of problems) if (!this.said.has(p)) this.houseSays(p);
    this.said = now;
    // a seen list that doesn't exist yet starts from the looks already made (WT-10 came after the
    // first looks): what they told is told
    for (const w of Object.values(this.watchSet)) {
      const f = seenFile(this.watchesDir, w);
      if (existsSync(f)) continue;
      const past = readLooks(this.cfg.data, { key: w.key }).filter((l) => l.worth_telling);
      appendSeen(f, past.flatMap((l) => (l.items || []).map((it) => ({ at: l.at, id: it.link || it.id || it.what, what: it.what, told: l.told === "now" ? "now" : "digest", from: "looks before the seen list" }))));
    }
    // a digest seen for the first time starts counting now (it doesn't send the past at once)
    for (const k of Object.keys(digestGroups(this.watchSet))) this.state.digestLast[k] ||= new Date().toISOString();
    this.save();
    this.signs = { checkins: mtimeOf(this.file), watches: folderSign(this.watchesDir) };
    this.onChange?.();
    return this.settled;
  }
  get triggers() {
    return this.settled.triggers;
  }
  get watches() {
    return this.watchSet;
  }

  // The one scheduler: it works out the nearest thing that is due (the morning time, each watch's
  // next look, each digest) from the files and sleeps until then; when it wakes it does what is
  // due and works out the next. His files are watched, so a change is read at once (and, should
  // the folder watch miss one, a cheap look at the files' times every 30 s catches it; that reads
  // no model and wakes nothing).
  start() {
    const changed = () => {
      clearTimeout(this.changeTimer);
      this.changeTimer = setTimeout(() => this.reread(), 400);
    };
    for (const dir of [this.watchesDir, this.cfg.me].filter(Boolean)) {
      try {
        watchFs(dir, changed);
      } catch (e) {
        debug("not watched", dir, e.message);
      }
    }
    this.backstop = setInterval(() => this.reread(), 30000);
    this.backstop.unref?.();
    this.tick();
  }
  reread() {
    if (mtimeOf(this.file) === this.signs?.checkins && folderSign(this.watchesDir) === this.signs?.watches) return;
    this.load();
    this.log(`read his files again: ${Object.keys(this.watchSet).length} watches (${Object.values(this.watchSet).map((w) => `${w.name}${w.on ? "" : " off"}`).join(", ")})`);
    this.tick();
  }
  // When each thing is next due, from the files and the last looks.
  plan(now = new Date()) {
    const out = [];
    const m = this.triggers.morning;
    if (m?.on) {
      const [h, mi] = m.at.split(":").map(Number);
      let t = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, mi);
      if (t <= now || this.state.morningDone === localDay(now)) t = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, h, mi);
      out.push({ what: "morning", at: t });
    }
    for (const w of Object.values(this.watchSet)) {
      // one waiting in the queue or looking now is planned again when it starts (its clock moves then)
      if (this.queue.some((q) => q.reason === "watch" && q.detail.name === w.key) || this.watching === w.key) continue;
      const t = nextLook(w, this.state.watchLast[w.key], now);
      if (t) out.push({ what: `look:${w.key}`, at: t });
    }
    for (const g of Object.values(digestGroups(this.watchSet))) out.push({ what: `digest:${g.key}`, at: nextDigestTime(g.digest, now) });
    // In his quiet hours a watch still looks in its own hours, and a digest goes at its time (Anoop, 29 Nov:
    // "Watch hours win"); the rest waits until they end, and so do the pushes (held pushes go then).
    for (const p of out) {
      const end = WATCH_WORK.test(p.what) ? null : this.quiet(p.at);
      if (end) p.at = end;
    }
    const held = this.state.heldNotices?.length ? this.quiet(now) : null;
    if (held) out.push({ what: "held pushes", at: held });
    return out.sort((a, b) => a.at - b.at);
  }
  schedule(now = new Date()) {
    clearTimeout(this.timer);
    const next = this.plan(now)[0];
    this.next = next || null;
    if (!next) return;
    // never more than an hour (a computer that slept, or a clock change, is set right on waking)
    const ms = Math.min(Math.max(1000, next.at - Date.now() + 500), 3600000);
    this.timer = setTimeout(() => this.tick(), ms);
    this.timer.unref?.();
  }

  // ------------------------------------------------------------ is he here?
  looking() {
    const now = Date.now();
    for (const d of this.devices.values()) if (d.looking && now - d.at < LOOKING_MS) return true;
    return false;
  }
  lastLooked() {
    let t = this.state.lastHere ? Date.parse(this.state.lastHere) : 0;
    for (const d of this.devices.values()) if (d.looking) t = Math.max(t, d.at);
    return t;
  }

  // A page says whether it is open and in front (SF-2). Coming to the front after being away is
  // an arrival: written to the house log and presence.jsonl with when he was last here.
  here({ device, looking }) {
    const dev = device === "phone" ? "phone" : "mac";
    const now = Date.now();
    const before = this.lastLooked();
    const wasLooking = this.looking();
    const prev = this.devices.get(dev);
    this.devices.set(dev, { looking: !!looking, at: now });
    if (looking) {
      this.state.lastHere = new Date(now).toISOString();
      this.save();
    }
    if (!looking || prev?.looking) return { arrived: false };
    const awayMs = before ? now - before : null;
    // a page reloading, or the other device opened while he is already looking, is not an arrival
    if (wasLooking || (awayMs != null && awayMs < 60000)) return { arrived: false };
    const rec = { at: new Date(now).toISOString(), device: dev, lastHere: before ? new Date(before).toISOString() : null, awayMinutes: awayMs == null ? null : Math.round(awayMs / 60000) };
    try {
      appendFileSync(this.presenceFile, JSON.stringify(rec) + "\n");
    } catch {}
    this.log(`arrived: Anoop opened the ${dev === "phone" ? "phone app" : "Mac app"}; last here ${rec.lastHere || "never"}${rec.awayMinutes != null ? ` (${rec.awayMinutes} min away)` : ""}`);
    this.arrived(rec);
    return { arrived: true, ...rec };
  }

  arrived(rec) {
    // what it couldn't do while he was away is said first, by the house itself
    if (this.state.quietSpent) {
      this.houseSays(`While you were away I stayed quiet: ${this.state.quietSpent.why}`);
      this.state.quietSpent = null;
      this.save();
    }
    const t = this.triggers.arrive;
    if (!t?.on) return;
    if (rec.awayMinutes != null && rec.awayMinutes < t.awayMinutes) return;
    this.event("arrive", { device: rec.device, lastHere: rec.lastHere, awayMinutes: rec.awayMinutes });
  }

  // ------------------------------------------------------------ events and the clock
  event(reason, detail = {}) {
    const on = { inbox: "inbox", card: "card", "long run": "longRun", arrive: "arrive", morning: "morning" }[reason];
    if (on && !this.triggers[on]?.on) return;
    // the same reason twice before it is handled is one wake (two files in a row: one word)
    const same = this.queue.find((q) => q.reason === reason && q.detail.site === detail.site);
    if (same) {
      if (reason === "inbox") same.detail.names.push(...detail.names);
      return;
    }
    this.queue.push({ reason, detail, at: new Date().toISOString() });
    this.log(`wake queued: ${reason}${detail.site ? ` (${detail.site})` : ""}`);
    this.pump();
  }

  // Quiet hours: nothing else it starts by itself, and no push for his phone; a wake he caused (he
  // arrived, he asked) still goes. A watch's look and digest go in its own hours (Anoop, 29 Nov: "Watch
  // hours win"): until then his 21:00-9:00 held them too, so X, Reddit and Gmail, set to 8:00-23:00, never
  // looked before 9:00 or after 21:00. What they tell him in these hours is in Mail; the push waits.
  quiet(now = new Date()) {
    return quietUntil(this.triggers.quiet, now);
  }
  his(w) {
    return w.reason === "arrive" || !!w.detail?.asked;
  }
  goesInQuiet(w) {
    return this.his(w) || w.reason === "watch" || w.reason === "digest";
  }

  tick(now = new Date()) {
    const quiet = this.quiet(now);
    if (!quiet) {
      // what was told while he slept (a look, a digest, the night shift): its pushes go now
      if (this.state.heldNotices?.length) {
        const held = this.state.heldNotices;
        this.state.heldNotices = [];
        this.save();
        for (const n of held) this.notice(n);
      }
      if (morningDue(this.triggers.morning, this.state.morningDone, now)) {
        this.state.morningDone = localDay(now);
        this.save();
        this.event("morning", { at: this.triggers.morning.at });
      }
    }
    for (const w of Object.values(this.watchSet)) {
      const t = nextLook(w, this.state.watchLast[w.key], now);
      if (!t || t > now) continue;
      if (this.queue.some((q) => q.reason === "watch" && q.detail.name === w.key) || this.watching === w.key) continue;
      // Its clock moves when the look starts, counted from when it was due (watch()). Moved here, when it
      // was queued, a look still waiting (behind a 13-minute Reddit look) was lost to a restart, 29 Nov.
      this.event("watch", { name: w.key, site: w.name, url: w.url, due: now.toISOString() });
    }
    // a digest whose time has come since the last one was sent (a computer that was off at its
    // time sends it at the next start, like the nightly roll-ups)
    for (const g of Object.values(digestGroups(this.watchSet))) {
      const due = lastDigestTime(g.digest, now);
      const last = this.state.digestLast[g.key];
      if (last && Date.parse(last) >= due.getTime()) continue;
      if (this.queue.some((q) => q.reason === "digest" && q.detail.key === g.key)) continue;
      this.event("digest", { key: g.key, due: due.toISOString() });
    }
    this.pump();
    this.schedule(now);
  }

  // ------------------------------------------------------------ handling one wake at a time
  async pump() {
    if (this.working || !this.queue.length) return;
    // in quiet hours only a wake he caused, a look or a digest goes; the rest wait in the queue until they end
    const q = this.quiet();
    if (q && !this.queue.some((w) => this.goesInQuiet(w))) {
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.pump(), Math.min(q - Date.now() + 1000, 3600000));
      this.retry.unref?.();
      return;
    }
    if (q) this.queue.sort((a, b) => this.goesInQuiet(b) - this.goesInQuiet(a));
    // busy (a run of his, or pi still starting): try again shortly, so a queued wake never waits
    // for the next scheduled time
    if (this.isBusy()) {
      clearTimeout(this.retry);
      this.retry = setTimeout(() => this.pump(), 5000);
      this.retry.unref?.();
      return;
    }
    this.working = true;
    const w = this.queue.shift();
    try {
      await this.handle(w);
    } catch (e) {
      this.log(`wake failed: ${w.reason}: ${e.message}`);
      this.diary(`woke (${this.words(w)}) but couldn't go on: ${cut(e.message, 200)}`);
    } finally {
      this.working = false;
      setTimeout(() => this.pump(), 500);
    }
  }

  words(w) {
    const d = w.detail;
    return {
      arrive: `Anoop arrived on the ${d.device === "phone" ? "phone" : "Mac"}${d.awayMinutes != null ? ` after ${d.awayMinutes} minutes away` : ""}`,
      morning: `the morning check-in, ${d.at}`,
      inbox: `${d.names?.join(", ")} landed in my Inbox`,
      card: `a card is waiting: "${d.title}"`,
      "long run": `a long run finished (${d.minutes} min)`,
      watch: d.asked ? `Anoop asked for a look at ${d.site}` : `time to look at ${d.site}`,
      digest: `the ${d.key} digest is due`,
      "watch found": `my ${d.site} watch found something`,
    }[w.reason];
  }

  async handle(w) {
    // a look's clock moves as it is taken from the queue, whatever comes of it (counted from when it was due)
    if (w.reason === "watch" && w.detail.due) {
      this.state.watchLast[w.detail.name] = w.detail.due;
      this.save();
    }
    const reason = this.words(w);
    // the allowance first: a spent day means rest, and he hears why when he is next here
    const money = this.wallet();
    if (!money.ok) {
      this.diary(`woke (${reason}): rest — ${money.why}`);
      if (!this.state.quietSpent) this.state.quietSpent = { at: new Date().toISOString(), why: money.why };
      this.save();
      return;
    }
    // his own rule from the file: nothing if it spoke to him a moment ago
    if (w.reason === "arrive" && this.state.lastSpokeAt) {
      const m = (Date.now() - Date.parse(this.state.lastSpokeAt)) / 60000;
      if (m < this.triggers.arrive.awayMinutes) {
        this.diary(`woke (${reason}): rest — I spoke to him ${Math.round(m)} minutes ago`);
        return;
      }
    }
    // a digest is his own schedule, not a choice: it goes at its time (and costs no model)
    if (w.reason === "digest") return this.digest(w);
    // a look he asked for in the app (Look now) is his choice, not the decider's
    const d = w.reason === "watch" && w.detail.asked ? { choice: "work", why: "Anoop asked for a look now, in the app", what: "" } : await this.decide(w, reason);
    this.diary(`woke (${reason}): ${d.choice} — ${d.why}`);
    this.log(`wake decided: ${w.reason}: ${d.choice}: ${d.why}`);
    if (d.choice === "rest") return;
    if (w.reason === "watch") return this.watch(w, d);
    return this.speak(w, d);
  }

  // The choice (SF-6), by a cheap model that sees why it woke and where things are.
  decidePrompt(w, reason) {
    const watch = w.reason === "watch";
    return [
      "You are the part of Glass House (an AI agent with its own computer, working for Anoop) that decides what to do when it wakes by itself.",
      `It woke because: ${reason}.`,
      watch
        ? "Choices: work (look at it now) or rest (skip this look; say why, e.g. he is busy with it himself or the money is short)."
        : "Choices: work (do something useful about it now, then tell him), speak (tell Anoop something now, without other work), or rest (nothing worth his attention or the money).",
      // His check-ins note says so too, but the decider read "quiet hours" as "skip" and rested every look
      // on the evening he chose this (29 Nov, 21:09). A look in his quiet hours is his choice, said plainly.
      watch && this.quiet()
        ? `His quiet hours are on now. He chose (29 Nov, "Watch hours win") that a watch still looks in its own hours during them: what it finds goes to his Mail now, and the push to his phone waits until they end. So his quiet hours are no reason to skip this look.`
        : "",
      "Where things are:",
      this.context(w),
      'Answer with JSON only: {"choice": "work" | "speak" | "rest", "why": "one plain sentence", "what": "for work or speak: what to do or say, in a few words"}',
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  async decide(w, reason) {
    const watch = w.reason === "watch";
    const prompt = this.decidePrompt(w, reason);
    const model = chosen(this.cfg.modelsResolved, "wake")?.model || "openrouter/z-ai/glm-5.3-flash";
    try {
      const r = await oneShot({ prompt, model, what: `wake: decide (${w.reason})`, wallet: this.cfg.wallet, piCli: this.cfg.piCli, piAgentDir: this.cfg.piAgentDir, node: this.cfg.node });
      const j = jsonIn(r.text);
      const choice = String(j?.choice || "").toLowerCase();
      if (["work", "speak", "rest"].includes(choice) && !(watch && choice === "speak")) return { choice, why: String(j.why || "").trim() || "no reason given", what: String(j.what || "").trim() };
      throw new Error(`no choice in its answer: ${cut(r.text, 120)}`);
    } catch (e) {
      // the decider failing must not silence it: go by what the wake is for, and say so
      const choice = watch ? "work" : "speak";
      return { choice, why: `the decider failed (${cut(e.message, 120)}), so I went by what the wake is for`, what: "" };
    }
  }

  // Where things are, for the decider and the run it starts: plain facts read now.
  context(w) {
    const cfg = this.cfg;
    const lines = [];
    const looking = this.looking();
    lines.push(`Now: ${new Date().toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })}.`);
    lines.push(`Anoop ${looking ? "has the chat open and in front right now" : "is not looking at the chat (what you say reaches his phone as a notice)"}. Last here: ${when(this.state.lastHere)}. You last spoke to him first: ${when(this.state.lastSpokeAt)}.`);
    try {
      const j = readFileSync(join(cfg.me, "journey.md"), "utf8");
      const goal = j.match(/^Goal:.*$/m)?.[0];
      const next = j.split("\n").find((l) => /^\s*[-*] \[ \]/.test(l));
      lines.push(`Journey: ${goal || "(no goal line)"}; next step: ${next ? next.replace(/^\s*[-*] \[ \]\s*/, "") : "none open"}.`);
    } catch {}
    const since = this.state.lastSpokeAt && w.reason === "arrive" ? Date.parse(this.state.lastSpokeAt) : Date.now() - 18 * 3600000;
    lines.push(`Diary since ${new Date(since).toLocaleString("en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}:\n${this.diarySince(since) || "(nothing)"}`);
    const open = listWaiting(cfg.waiting, { open: true });
    lines.push(`Waiting for his answer: ${open.length ? open.map((i) => `"${i.title}" (since ${when(i.made)})`).join("; ") : "nothing"}.`);
    try {
      const names = readdirSync(cfg.inbox).filter((n) => !n.startsWith("."));
      lines.push(`Inbox: ${names.length ? names.slice(0, 20).join(", ") : "empty"}.`);
    } catch {}
    const money = this.wallet();
    if (money.limit != null) lines.push(`Today's allowance: $${(money.spent || 0).toFixed(3)} spent of $${money.limit.toFixed(2)}.`);
    lines.push(`His check-ins file (his notes say what he wants from you):\n${cut(this.settled.text, 4000)}`);
    const ws = Object.values(this.watchSet);
    if (ws.length) lines.push(`His watches (Watches/ on the Desktop, one file each; his notes are below each file's settings):\n${ws.map((x) => `--- Watches/${x.file}\n${cut(x.text, 1500)}`).join("\n")}`);
    return lines.join("\n");
  }

  diarySince(t, max = 60) {
    const out = [];
    for (let d = new Date(t); d <= new Date(); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) {
      const day = localDay(d);
      let text = "";
      try {
        text = readFileSync(join(this.cfg.diary, `${day}.md`), "utf8");
      } catch {
        continue;
      }
      for (const l of text.split("\n")) {
        const m = l.match(/^- (\d\d):(\d\d) (.*)$/);
        if (!m) continue;
        const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[1], +m[2]).getTime();
        if (at >= t - 60000) out.push(`${day.slice(5)} ${m[1]}:${m[2]} ${cut(m[3], 240)}`);
      }
    }
    return (out.length > max ? [`(${out.length - max} earlier lines left out)`, ...out.slice(-max)] : out).join("\n");
  }

  // A run of its own in the chat: work then speak, or only speak.
  async speak(w, d, extra = "") {
    await this.freshConversation();
    const text = [
      `${MARK} ${this.words(w)}]`,
      "You started this run yourself; Anoop did not type it. He sees only what you say, with a quiet line telling why you woke.",
      `You chose to ${d.choice}: ${d.why}${d.what ? ` (${d.what})` : ""}.`,
      d.choice === "work" ? "Do that work first, then tell him what came of it." : "",
      ASK[w.reason === "watch found" ? "watch" : w.reason]?.(w.detail) || "",
      extra,
      "Where things are:",
      this.context(w),
      "Speak to him as yourself, plainly and briefly. Don't mention this message.",
    ]
      .filter(Boolean)
      .join("\n\n");
    // what a look tells him in his quiet hours: in Mail now, the push when they end (unless he asked for the look)
    this.selfRun = { reason: w.reason, words: this.words(w), subject: SUBJECT[w.reason]?.(w.detail) || this.words(w), at: Date.now(), hold: w.reason === "watch found" && !this.his(w) };
    const r = await this.startRun(text);
    if (r?.refused) {
      this.selfRun = null;
      this.diary(`could not speak (${this.words(w)}): ${r.why}`);
    }
  }

  async watch(w, d) {
    const name = w.detail.name;
    const settings = this.watchSet[name];
    if (!settings) return;
    this.watching = name;
    this.onChange?.();
    let report;
    let refs = [];
    const started = new Date().toISOString();
    try {
      refs = seenForLook(seenFile(this.watchesDir, settings));
      report = await this.runWatch({ name, settings, last: this.state.watchReports?.[name] || null, seen: refs });
    } finally {
      this.watching = null;
    }
    this.state.watchReports = { ...(this.state.watchReports || {}), [name]: { at: new Date().toISOString(), summary: report?.summary || "" } };
    this.save();
    if (!report) return this.onChange?.();
    if (report.stopped) {
      const tries = (w.detail.tries || 1) + 1;
      const again = report.stopped === SCREEN_NEEDED && tries <= LOOK_TRIES;
      this.diary(`looked at ${settings.name}: stopped (${report.stopped})${again ? "; it looks again when the screen is free" : ""}`);
      if (again) {
        const t = setTimeout(() => {
          if (!this.queue.some((q) => q.reason === "watch" && q.detail.name === name) && this.watching !== name) this.event("watch", { ...w.detail, tries });
        }, LOOK_AGAIN_MS);
        t.unref?.();
      }
      return this.onChange?.();
    }
    // Only what's new (WT-10): the look's finds against the watch's seen list. A thing already told
    // (or already waiting for the digest) is not told again; a sign-in page is told once, until he
    // is seen signed in again.
    const file = seenFile(this.watchesDir, settings);
    const how = settings.now ? "now" : settings.digest ? "waiting" : "no";
    const items = report.items?.length || report.signed_in === false ? report.items || [] : report.worth_telling ? [{ what: report.summary }] : [];
    const sorted = sortLook(readSeen(file), { ...report, items: report.worth_telling ? items : [] }, how, undefined, refs);
    appendSeen(file, sorted.rows);
    const wasOut = this.state.signedOut?.[name] === true;
    this.state.signedOut = { ...(this.state.signedOut || {}), [name]: report.signed_in === false };
    this.save();
    const signOut = report.signed_in === false && !wasOut;
    const worth = !!report.worth_telling && (sorted.fresh.length > 0 || signOut);
    const told = !worth ? "no" : how;
    const dg = settings.digest ? digestWords(settings.digest) : null;
    recordLook(this.cfg.data, {
      at: new Date().toISOString(),
      started,
      watch: name,
      site: settings.name,
      signed_in: report.signed_in ?? null,
      worth_telling: worth,
      summary: report.summary || "",
      items: sorted.fresh,
      already: sorted.already.length,
      seen: sorted.rows.length,
      note: report.note || null,
      told: told === "waiting" ? "digest" : told,
      digest: told === "waiting" ? dg : null,
      cost: report.cost ?? null,
      effort: settings.effort || "quick",
      evidence: report.evidence || null,
      seconds: report.seconds ?? null,
    });
    const again = sorted.already.length ? ` (${sorted.already.length} already told)` : "";
    const how2 = !worth
      ? report.signed_in === false
        ? `not signed in${wasOut ? " (said before)" : ""}`
        : report.worth_telling
          ? `nothing new to tell${again}`
          : "nothing to tell"
      : told === "now"
        ? `telling you now${again}`
        : told === "waiting"
          ? `kept for the ${dg} digest${again}`
          : "worth telling, but its file says to tell nothing";
    // his words, without the quote marks a model tends to put round them
    const quoted = String(report.note || "").trim().replace(/^["“”']+|["“”']+$/g, "");
    const note = worth && quoted ? ` (your note: "${cut(quoted, 160)}")` : "";
    const depth = report.evidence && settings.effort && settings.effort !== "quick" ? ` (${settings.effort}: ${report.evidence.searches} searches, ${report.evidence.read} read)` : "";
    this.diary(`looked at ${settings.name}${depth}: ${how2} — ${cut(report.summary || "", 300)}${note}`);
    this.onChange?.();
    if (told !== "now") return;
    report = { ...report, items: sorted.fresh };
    await this.speak({ reason: "watch found", detail: { site: settings.name, report, asked: !!w.detail.asked } }, { choice: "speak", why: `my ${settings.name} watch found something worth telling`, what: "" });
  }

  // A digest at its time: one short mail in the mailbox (with a push when he isn't looking),
  // covering what each watch on that time found since the last one.
  async digest(w) {
    const g = digestGroups(this.watchSet)[w.detail.key];
    if (!g) return;
    const since = this.state.digestLast[g.key] || null;
    const looks = {};
    const waiting = {};
    for (const k of g.watches) {
      looks[k] = readLooks(this.cfg.data, { key: k, since });
      waiting[k] = waitingFor(seenFile(this.watchesDir, this.watchSet[k]));
    }
    const mail = digestMail(g, this.watchSet, { waiting, looks }, { since });
    this.state.digestLast[g.key] = new Date().toISOString();
    this.save();
    if (!this.cfg.mail) return this.diary(`the ${g.key} digest is due, but there is no mailbox`);
    // the digest also as a PDF (Stage 19), kept with the house's data; the message keeps its words
    const pdf = await digestPdf(this.cfg.data, mail).catch(() => null);
    const m = deliver(this.cfg.mail, { subject: mail.subject, body: mail.body, from: `its own: the ${g.key} digest`, files: pdf ? [pdf] : [] });
    const n = Object.values(looks).reduce((a, l) => a + l.length, 0);
    this.diary(`sent the ${digestWords(g.digest)} digest to Mail: ${n} look${n === 1 ? "" : "s"} at ${g.watches.map((k) => this.watchSet[k]?.name || k).join(", ")}, ${mail.things} thing${mail.things === 1 ? "" : "s"} worth telling`);
    // what it sent is told: the seen lists say so, so nothing in it is told again
    const at = new Date().toISOString();
    for (const k of g.watches) appendSeen(seenFile(this.watchesDir, this.watchSet[k]), waiting[k].map((r) => ({ at, id: r.id, what: r.what, told: "digest" })));
    // at its time in his quiet hours its push waits; a digest he asked for (Digest now) buzzes now
    this.mailArrived({ ...m, first: mail.body, hold: !w.detail.asked });
  }

  // ------------------------------------------------------------ the run's end
  // Called by the house when a run settles. A run of its own that said something counts as
  // speaking first: what it said is also a message in its mailbox to him (SF-16), and if he isn't
  // looking, a notice goes out for his phone (the keeper sends it) that opens that message.
  runEnded(run) {
    const self = this.selfRun;
    this.selfRun = null;
    if (self && run.reply) {
      this.state.lastSpokeAt = new Date().toISOString();
      this.save();
      if (this.cfg.mail) {
        const m = deliver(this.cfg.mail, { subject: self.subject, body: run.reply, from: `its own: ${self.words}`, conversation: run.file });
        this.mailArrived({ ...m, first: run.reply, hold: self.hold });
      } else if (!this.looking()) this.push({ title: "Glass House", body: cut(run.reply.replace(/\s+/g, " ").trim(), 180), session: run.file, why: self.words }, self.hold);
    }
    if (!self && run.reply && this.triggers.longRun?.on) {
      const minutes = (Date.now() - run.startedAt) / 60000;
      if (minutes >= this.triggers.longRun.minutes && !this.looking()) this.event("long run", { minutes: Math.round(minutes), reply: cut(run.reply, 600) });
    }
    setTimeout(() => this.pump(), 1000);
  }

  // A new message in the mailbox (from its own run, or sent by pi with send_to_anoop): a notice for
  // his phone if he isn't looking. Each message once.
  mailArrived(m) {
    if (!m?.id || this.mailSeen.has(m.id)) return;
    this.mailSeen.add(m.id);
    if (this.looking()) return;
    const n = { title: m.subject, body: cut(String(m.first || m.body || "").replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim(), 180), mail: m.id, session: m.conversation || null, why: m.from };
    // a night shift report (house/night-shift.mjs), a look's telling or a digest, done in his quiet hours:
    // its push waits until they end
    this.push(n, m.night || m.hold);
  }
  push(n, hold = false) {
    if (hold && this.quiet()) {
      this.state.heldNotices = [...(this.state.heldNotices || []), n];
      this.save();
      this.schedule();
      return;
    }
    this.notice(n);
  }

  // Notices for the keeper (vm/keeper.mjs reads them and sends the push): one JSON line each.
  notice(n) {
    this.state.notices = (this.state.notices || 0) + 1;
    this.save();
    const rec = { n: this.state.notices, at: new Date().toISOString(), ...n };
    appendFileSync(this.noticesFile, JSON.stringify(rec) + "\n");
    this.log(`notice ${rec.n} for his phone: ${rec.body.slice(0, 80)}`);
  }
  notices(after = 0) {
    try {
      return readFileSync(this.noticesFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l))
        .filter((r) => r.n > after)
        .slice(-20);
    } catch {
      return [];
    }
  }

  // Cards: one made while nothing runs (the nightly pass, a held skill) is a reason to wake.
  cards(open, streaming) {
    const ids = new Set(open.map((i) => i.id));
    if (!this.cardsSeen) {
      this.cardsSeen = ids;
      return;
    }
    for (const i of open) if (!this.cardsSeen.has(i.id) && !streaming && !this.selfRun) this.event("card", { title: i.title, id: i.id });
    this.cardsSeen = ids;
  }
}
