// Stage 14: one file per watch in Watches/, read by the one wake engine. No model, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addWatch, appendSeen, digestMail, readSeen, seenFile, seenForLook, sortLook, lastDigestTime, nextDigestTime, nextLook, parseWatch, readLooks, readTellMe, readWatches, recordLook, removeWatch, saveWatch, settleWatch, watchRows, watchText } from "../house/watches.mjs";
import { heldHosts, onHeldSite } from "../house/actgate.mjs";
import { modeFor } from "../house/checkins.mjs";
import { Wake } from "../house/wake.mjs";
import { listMail } from "../house/mailbox.mjs";

const X = `site: X
address: https://x.com/home
every: 2 hours
between: 8:00-23:00
tell me: as it happens, and daily at 20:00
use: read only
watching: on
effort: quick

X and Reddit: tell me about replies, mentions and messages to me.
Skip the rest.
`;
const tmp = () => mkdtempSync(join(tmpdir(), "gh-watches-"));

test("a watch file: settings at the top, his notes below, word for word", () => {
  const w = settleWatch(X, "X.md");
  assert.deepEqual(w.problems, []);
  assert.equal(w.key, "x");
  assert.equal(w.name, "X");
  assert.equal(w.every, 120);
  assert.equal(w.from, "8:00");
  assert.equal(w.to, "23:00");
  assert.equal(w.now, true);
  assert.deepEqual(w.digest, { kind: "daily", at: "20:00" });
  assert.equal(w.use, "read only");
  assert.ok(w.hosts.includes("x.com") && w.hosts.includes("twitter.com"));
  assert.equal(w.notes, "X and Reddit: tell me about replies, mentions and messages to me.\nSkip the rest.");
  // written back the same
  assert.equal(watchText(w), X);
});

test("tell me: as it happens, daily, weekly, or both", () => {
  assert.deepEqual(readTellMe("as it happens"), { now: true, digest: null });
  assert.deepEqual(readTellMe("weekly on Sunday at 9:00"), { now: false, digest: { kind: "weekly", day: 0, at: "9:00" } });
  assert.deepEqual(readTellMe("daily at 8pm"), { now: false, digest: { kind: "daily", at: "20:00" } });
  assert.equal(readTellMe("when the moon is full"), null);
});

test("a setting it can't use is said plainly, and the watch keeps its last good setting", () => {
  const good = settleWatch(X, "X.md");
  const bad = settleWatch(X.replace("every: 2 hours", "every: so often").replace("tell me: as it happens, and daily at 20:00", "tell me: whenever"), "X.md", good);
  assert.equal(bad.every, 120);
  assert.deepEqual(bad.digest, { kind: "daily", at: "20:00" });
  assert.equal(bad.problems.length, 2);
  assert.match(bad.problems[0], /^Watches\/X\.md: every: "so often" isn't a time I can use/);
  assert.match(bad.problems[0], /Keeping its last good setting/);
  // a site it doesn't know needs its address
  const hn = settleWatch("site: Hacker News\n\nfront page posts about AI agents\n", "Hacker News.md");
  assert.match(hn.problems[0], /add a line "address: https:/);
  assert.equal(hn.on, false);
});

test("the next look: last look plus its rate, within its hours", () => {
  const w = settleWatch(X, "X.md");
  const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
  assert.equal(nextLook(w, null, at(23, 9)).getTime(), at(23, 9).getTime(), "never looked: now");
  assert.equal(nextLook(w, at(23, 9).toISOString(), at(23, 9, 30)).getTime(), at(23, 11).getTime());
  assert.equal(nextLook(w, at(23, 22).toISOString(), at(23, 22, 30)).getTime(), at(24, 8).getTime(), "after hours: next morning");
  assert.equal(nextLook(w, null, at(24, 6)).getTime(), at(24, 8).getTime());
  assert.equal(nextLook({ ...w, on: false }, null, at(23, 9)), null, "off: no look");
});

test("digest times: daily and weekly, the last due and the next", () => {
  const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
  const daily = { kind: "daily", at: "20:00" };
  assert.equal(lastDigestTime(daily, at(23, 21)).getTime(), at(23, 20).getTime());
  assert.equal(lastDigestTime(daily, at(23, 19)).getTime(), at(22, 20).getTime());
  assert.equal(nextDigestTime(daily, at(23, 19)).getTime(), at(23, 20).getTime());
  const weekly = { kind: "weekly", day: 0, at: "9:00" }; // 22 Nov 2026 is a Sunday
  assert.equal(lastDigestTime(weekly, at(23, 12)).getTime(), at(22, 9).getTime());
  assert.equal(nextDigestTime(weekly, at(23, 12)).getTime(), at(29, 9).getTime());
});

test("the folder is the list: add from the app, change, remove (a copy kept), and a file dropped in by hand", () => {
  const dir = tmp();
  const li = addWatch(dir, { site: "LinkedIn" });
  assert.equal(li.file, "LinkedIn.md");
  assert.equal(li.use, "read only", "read only from the start");
  assert.ok(li.notes.length > 20, "a first draft of what to look for");
  assert.throws(() => addWatch(dir, { site: "LinkedIn" }), /already/);
  const hn = addWatch(dir, { address: "news.ycombinator.com" });
  assert.equal(hn.url, "https://news.ycombinator.com");
  // a change from the app is written into the file; his notes as sent
  saveWatch(dir, "LinkedIn.md", { every: 60, notes: "Recruiters only." });
  assert.match(readFileSync(join(dir, "LinkedIn.md"), "utf8"), /every: 1 hour\n[\s\S]*\n\nRecruiters only\.\n$/);
  assert.throws(() => saveWatch(dir, "LinkedIn.md", { every: 1 }), /isn't a time I can use/);
  assert.match(readFileSync(join(dir, "LinkedIn.md"), "utf8"), /every: 1 hour/, "a refused change leaves the file");
  // turned off
  saveWatch(dir, "LinkedIn.md", { on: false });
  assert.equal(readWatches(dir).linkedin.on, false);
  // removed: gone from the list, kept in .removed
  const r = removeWatch(dir, "LinkedIn.md");
  assert.ok(!existsSync(join(dir, "LinkedIn.md")));
  assert.match(r.kept, /^Watches\/\.removed\/LinkedIn .*\.md$/);
  assert.equal(readdirSync(join(dir, ".removed")).length, 1);
  // by hand
  writeFileSync(join(dir, "YouTube.md"), "site: YouTube\n\nNew videos from channels I follow.\n");
  const all = readWatches(dir);
  assert.deepEqual(Object.keys(all).sort(), ["news.ycombinator.com", "youtube"]);
  assert.equal(all.youtube.url, "https://www.youtube.com/feed/subscriptions", "a known site's name gives its address");
});

test("read only on every watched site: a new watch's site is held from the moment its file exists", () => {
  const dir = tmp();
  const safari = { bundleId: "com.apple.Safari", app: "Safari" };
  assert.equal(onHeldSite({ front: safari, url: "https://www.linkedin.com/feed/" }, heldHosts(dir)), null, "no watch: not held");
  addWatch(dir, { site: "LinkedIn" });
  assert.deepEqual(onHeldSite({ front: safari, url: "https://www.linkedin.com/feed/" }, heldHosts(dir)), { host: "linkedin.com", url: "https://www.linkedin.com/feed/" });
  assert.ok(onHeldSite({ front: safari, url: "https://x.com/home" }, heldHosts(dir)), "the three he named are always held");
  assert.equal(modeFor(readWatches(dir), "linkedin.com"), "read only");
  saveWatch(dir, "LinkedIn.md", { on: false });
  assert.ok(onHeldSite({ front: safari, url: "https://www.linkedin.com/in/x" }, heldHosts(dir)), "a watch turned off still holds: he is signed in there");
});

test("a digest mail covers what each watch found and hasn't told yet, with links", () => {
  const ws = { x: settleWatch(X, "X.md") };
  const waiting = { x: [{ id: "https://x.com/sam/status/1", what: "@sam replied", why: "a reply to you", told: "waiting" }] };
  const looks = { x: [{ summary: "quiet" }, { summary: "a reply" }] };
  const m = digestMail({ key: "daily 20:00", digest: { kind: "daily", at: "20:00" }, watches: ["x"] }, ws, { waiting, looks }, { since: "2026-11-22T20:00:00Z", at: new Date(2026, 10, 23, 20) });
  assert.match(m.subject, /^Daily digest, Mon 23 Nov/);
  assert.match(m.body, /\*\*X\*\* · 2 looks/);
  assert.match(m.body, /\[@sam replied\]\(https:\/\/x\.com\/sam\/status\/1\) — a reply to you/);
  assert.equal(m.things, 1);
});

test("the seen list: a thing told is never told again; things seen but not worth telling are kept too", () => {
  const dir = tmp();
  const f = seenFile(dir, { file: "X.md" });
  const report = { worth_telling: true, items: [{ what: "@sam replied", link: "https://x.com/sam/status/1/" }], seen: [{ what: "an ad", id: "ad 1" }, { what: "@sam replied", link: "https://x.com/sam/status/1" }] };
  const one = sortLook(readSeen(f), report, "now", "2026-11-23T20:00:00Z");
  assert.equal(one.fresh.length, 1);
  appendSeen(f, one.rows);
  const two = sortLook(readSeen(f), report, "now", "2026-11-23T22:00:00Z");
  assert.equal(two.fresh.length, 0, "the same reply (trailing slash or not) is not new");
  assert.equal(two.already.length, 1);
  assert.equal(two.rows.length, 0);
  const lines = readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(lines.map((l) => l.told), ["now", "no"]);
  assert.equal(f, join(dir, "Seen", "X.jsonl"));
});

test("the same mail read differently off the screen is the same entry when the look says so (same_as)", () => {
  const dir = tmp();
  const f = seenFile(dir, { file: "Gmail.md" });
  appendSeen(f, [
    { at: "2026-11-23T20:22:00Z", id: "Salesforce Develope. — Speed up agent development", what: "Salesforce newsletter", told: "no" },
    { at: "2026-11-23T20:22:00Z", id: "neftinfo — NEFT Transaction", what: "a bank alert", told: "now" },
  ]);
  const refs = seenForLook(f);
  assert.deepEqual(refs.map((r) => [r.ref, r.told]), [["s1", "now"], ["s2", "no"]], "told ones first");
  const report = { worth_telling: true, items: [{ what: "Bank alert (NEFT)", id: "neftinfo.itps — NEFT Transaction", same_as: "s1" }], seen: [{ what: "Salesforce Developers newsletter", id: "Salesforce Developers — Speed up agent development with the Headless Toolkit", same_as: "s2" }, { what: "a new mail", id: "Sam — lunch?" }] };
  const r = sortLook(readSeen(f), report, "now", "2026-11-23T20:29:00Z", refs);
  assert.equal(r.fresh.length, 0, "the told alert is not told again");
  assert.equal(r.already.length, 1);
  assert.deepEqual(r.rows.map((x) => x.id), ["Sam — lunch?"], "only the new mail is written");
});

test("a wake queued while the house is busy runs once it is free, without waiting for the clock", async () => {
  const { w, cfg } = engine();
  let busy = true;
  w.isBusy = () => busy;
  w.event("watch", { name: "x", site: "X", url: "https://x.com/home", asked: true });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(w.queue.length, 1);
  busy = false;
  await new Promise((r) => setTimeout(r, 5600));
  await settled(w);
  assert.equal(w.queue.length, 0);
  assert.match(readFileSync(join(cfg.diary, readdirSync(cfg.diary)[0]), "utf8"), /looked at X/);
  clearTimeout(w.timer);
});

test("a thing seen before but never told can still be told, once; after that it is told", () => {
  const dir = tmp();
  const f = seenFile(dir, { file: "LinkedIn.md" });
  appendSeen(f, [{ at: "2026-11-23T20:59:00Z", id: "Addison Kopack: OneStream Architect Need", what: "a recruiter message", told: "no" }]);
  const refs = seenForLook(f);
  const report = { worth_telling: true, items: [{ what: "Addison Kopack asks about an architect role", id: "Addison Kopack — OneStream Architect", same_as: "s1" }] };
  const one = sortLook(readSeen(f), report, "now", "2026-11-23T21:10:00Z", refs);
  assert.equal(one.fresh.length, 1, "seen but not told: news to him");
  assert.equal(one.rows[0].id, "Addison Kopack: OneStream Architect Need", "kept under its first id");
  appendSeen(f, one.rows);
  const two = sortLook(readSeen(f), report, "now", "2026-11-23T21:20:00Z", seenForLook(f));
  assert.equal(two.fresh.length, 0, "told once, never again");
});

function engine() {
  const dir = tmp();
  const cfg = { data: dir, watchesDir: join(dir, "Watches"), checkinsFile: join(dir, "check-ins.md"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "Waiting"), inbox: join(dir, "Inbox"), wallet: join(dir, "Wallet"), mail: join(dir, "Mail"), modelsResolved: join(dir, "m.json") };
  for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox, cfg.mail, cfg.watchesDir]) mkdirSync(d, { recursive: true });
  writeFileSync(join(cfg.watchesDir, "X.md"), X.replace("as it happens, and daily at 20:00", "daily at 20:00"));
  writeFileSync(cfg.checkinsFile, "quiet hours: off\n");
  const said = [];
  const runs = [];
  const w = new Wake({ cfg, isBusy: () => false, startRun: async (t) => (runs.push(t), {}), houseSays: (t) => said.push(t), freshConversation: async () => {}, wallet: () => ({ ok: true }), runWatch: async () => ({ worth_telling: true, signed_in: true, note: "replies, mentions and messages to me", summary: "@sam replied", items: [{ what: "@sam replied", why: "a reply", link: "https://x.com/sam/status/1" }], cost: 0.003 }) });
  w.decide = async () => ({ choice: "work", why: "test", what: "" });
  w.log = () => {};
  return { w, cfg, said, runs };
}
const settled = async (w) => {
  for (let i = 0; i < 100 && (w.working || w.queue.length); i++) await new Promise((r) => setTimeout(r, 20));
};

test("a look kept for the digest tells nothing now; the digest goes at its time, and one missed while off goes at the next start", async () => {
  const { w, cfg, runs } = engine();
  w.event("watch", { name: "x", site: "X", url: "https://x.com/home" });
  await settled(w);
  assert.equal(runs.length, 0, "digest only: nothing said now");
  const diary = readFileSync(join(cfg.diary, readdirSync(cfg.diary)[0]), "utf8");
  assert.match(diary, /looked at X: kept for the daily at 20:00 digest — @sam replied \(your note: "replies, mentions and messages to me"\)/);
  assert.equal(readLooks(cfg.data).length, 1);
  // the digest was last sent two days ago: it is overdue, so it goes now
  w.state.digestLast["daily 20:00"] = new Date(Date.now() - 2 * 86400000).toISOString();
  w.state.watchLast.x = new Date().toISOString();
  w.tick();
  await settled(w);
  const mail = listMail(cfg.mail);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /^Daily digest/);
  assert.match(readFileSync(join(cfg.mail, `${mail[0].id}.md`), "utf8"), /\[@sam replied\]\(https:\/\/x\.com\/sam\/status\/1\)/);
  // and not again until its next time
  w.tick();
  await settled(w);
  assert.equal(listMail(cfg.mail).length, 1);
  // what the digest sent is told: a second look finding the same reply keeps nothing new
  const seen = readFileSync(join(cfg.watchesDir, "Seen", "X.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(seen.map((l) => l.told), ["waiting", "digest"]);
  w.event("watch", { name: "x", site: "X", url: "https://x.com/home" });
  await settled(w);
  const diary2 = readFileSync(join(cfg.diary, readdirSync(cfg.diary)[0]), "utf8");
  assert.match(diary2, /looked at X: nothing new to tell \(1 already told\)/);
  // the next digest has nothing to repeat
  w.state.digestLast["daily 20:00"] = new Date(Date.now() - 2 * 86400000).toISOString();
  w.tick();
  await settled(w);
  const mails = listMail(cfg.mail);
  assert.equal(mails.length, 2);
  assert.match(readFileSync(join(cfg.mail, `${mails[0].id}.md`), "utf8"), /Nothing new to tell\./);
  const rows = watchRows(w.watches, { dataDir: cfg.data, watchLast: w.state.watchLast });
  assert.equal(rows[0].signedIn.value, true);
  assert.equal(rows[0].perLook, 0.003);
  assert.equal(rows[0].looksPerDay, 8);
  clearTimeout(w.timer);
});

test("a watch file with a bad line is said once in the chat; the plan has each next look and digest", () => {
  const { w, cfg, said } = engine();
  writeFileSync(join(cfg.watchesDir, "X.md"), X.replace("between: 8:00-23:00", "between: dawn and dusk"));
  w.load();
  w.load();
  assert.equal(said.filter((s) => s.includes("between:")).length, 1);
  assert.equal(w.watches.x.from, "8:00");
  const plan = w.plan(new Date());
  assert.ok(plan.some((p) => p.what === "look:x"));
  assert.ok(plan.some((p) => p.what === "digest:daily 20:00"));
});

test("quiet hours (his DND): a watch still looks in its own hours and a digest at its time; the rest waits until they end", async () => {
  const { w, cfg } = engine();
  writeFileSync(cfg.checkinsFile, "quiet hours: 21:00-9:00\nmorning check-in: 8:00\n");
  w.load();
  const at = (d, h, m = 0) => new Date(2026, 10, d, h, m);
  assert.ok(w.quiet(at(23, 22)));
  assert.equal(w.quiet(at(23, 22)).getTime(), at(24, 9).getTime());
  assert.equal(w.quiet(at(24, 8, 59)).getTime(), at(24, 9).getTime());
  assert.equal(w.quiet(at(24, 9)), null);
  // Anoop, 29 Nov: "Watch hours win". X is between 8:00-23:00, every 2 hours, its digest daily at 20:00.
  w.state.watchLast.x = at(23, 20).toISOString();
  w.state.digestLast["daily 20:00"] = at(23, 20).toISOString();
  const plan = w.plan(at(23, 21, 30));
  assert.equal(plan.find((p) => p.what === "look:x").at.getTime(), at(23, 22).getTime(), "a look at 22:00, in its hours");
  assert.equal(plan.find((p) => p.what === "morning").at.getTime(), at(24, 9).getTime(), "the 8:00 check-in still waits until 9:00");
  const late = w.plan(at(23, 23, 30));
  assert.equal(late.find((p) => p.what === "look:x").at.getTime(), at(24, 8).getTime(), "out of its hours it waits for them, not for 9:00");
  const rows = watchRows(w.watches, { dataDir: cfg.data, watchLast: { x: at(23, 20).toISOString() }, now: at(23, 21, 30) });
  assert.equal(rows[0].next, at(23, 22).toISOString(), "the table says so too");
  clearTimeout(w.timer);
});

test("in his quiet hours the decider is told a look is his choice then, not a reason to skip it", () => {
  const { w, cfg } = engine();
  writeFileSync(join(cfg.watchesDir, "X.md"), X);
  writeFileSync(cfg.checkinsFile, "quiet hours: 21:00-9:00\nmorning check-in: 8:00\n");
  w.load();
  const look = { reason: "watch", detail: { name: "x", site: "X" } };
  w.quiet = () => new Date(Date.now() + 3600000);
  assert.match(w.decidePrompt(look, "time to look at X"), /Watch hours win[\s\S]*no reason to skip this look/);
  // the morning wake is not a look: nothing of the kind
  assert.doesNotMatch(w.decidePrompt({ reason: "morning", detail: {} }, "morning check-in"), /Watch hours win/);
  w.quiet = () => null;
  assert.doesNotMatch(w.decidePrompt(look, "time to look at X"), /Watch hours win/);
  clearTimeout(w.timer);
});

test("in his quiet hours a look goes and its telling is in Mail, but the push waits until they end; the morning wake waits too", async () => {
  const { w, cfg, runs } = engine();
  writeFileSync(join(cfg.watchesDir, "X.md"), X);
  writeFileSync(cfg.checkinsFile, "quiet hours: 21:00-9:00\nmorning check-in: 8:00\n");
  w.load();
  // the clock is faked: quiet now, until an hour from now
  let quiet = true;
  w.quiet = () => (quiet ? new Date(Date.now() + 3600000) : null);
  w.looking = () => false;
  w.event("morning", { at: "8:00" });
  w.event("watch", { name: "x", site: "X", url: "https://x.com/home", due: new Date().toISOString() });
  for (let i = 0; i < 100 && !runs.length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(runs.length, 1, "the look went, and it tells him what it found");
  assert.match(runs[0], /X watch found something/);
  assert.deepEqual(w.queue.map((q) => q.reason), ["morning"], "the morning wake waits");
  w.runEnded({ reply: "@sam replied to you: https://x.com/sam/status/1", file: join(cfg.data, "s.jsonl"), startedAt: Date.now() });
  assert.equal(listMail(cfg.mail).length, 1, "it is in Mail now");
  assert.equal(w.notices(0).length, 0, "no push in quiet hours");
  assert.equal(w.state.heldNotices.length, 1);
  assert.ok(w.plan(new Date()).some((p) => p.what === "held pushes"), "a wake is planned for when they end");
  // a digest he asks for buzzes now
  await w.digest({ detail: { key: "daily 20:00", asked: true } });
  assert.equal(w.notices(0).length, 1);
  assert.match(w.notices(0)[0].title, /^Daily digest/);
  // quiet hours over: the held push goes
  quiet = false;
  w.decide = async () => ({ choice: "rest", why: "test", what: "" });
  w.tick();
  assert.equal(w.notices(0).length, 2);
  assert.match(w.notices(0)[1].title, /X update/);
  assert.equal(w.state.heldNotices.length, 0);
  await settled(w);
  clearTimeout(w.timer);
  clearTimeout(w.retry);
});
