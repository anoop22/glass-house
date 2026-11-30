// Stage 11: the check-ins file, the wake engine's rules, and the act-as-Anoop gate. No model, no
// network: the decider and the runs are stand-ins that count what they were asked.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEED, settle, morningDue, gatedHosts, onHost } from "../house/checkins.mjs";
import { Wake, isWake, wakeReason } from "../house/wake.mjs";
import { approvalFor, digestOf, holdCard, markUsed, onHeldSite, sameAction, signedText, yesIsHis } from "../house/actgate.mjs";
import { answerWaiting, readWaiting } from "../house/waiting.mjs";
import { ensureKey, signYes } from "../vm/actkey.mjs";
import { sessionRuns } from "../house/wallet.mjs";

test("the seeded check-ins file reads with no problems: events and 8:00; it points to Watches/", () => {
  const s = settle(SEED);
  assert.deepEqual(s.problems, []);
  assert.equal(s.triggers.arrive.awayMinutes, 30);
  assert.equal(s.triggers.morning.at, "8:00");
  assert.equal(s.triggers.longRun.minutes, 10);
  assert.ok(s.triggers.inbox.on && s.triggers.card.on);
  assert.ok(s.notes.some((n) => n.includes("Watches/")), "the file says where the watches went");
});

test("a line it can't use is said, and that trigger keeps its last good setting; an old watch line says where watches live now", () => {
  const good = settle(SEED);
  const bad = settle(SEED.replace("morning check-in: 8:00", "morning check-in: breakfast"), good);
  assert.equal(bad.triggers.morning.at, "8:00");
  assert.equal(bad.problems.length, 1);
  assert.ok(bad.problems[0].includes("Keeping the last setting"));
  const old = settle("watch x: every 2 hours, 8:00-23:00\nx: read only");
  assert.equal(old.problems.length, 2);
  assert.match(old.problems[0], /isn't read any more: each watch is its own file in Watches\//);
  assert.match(old.problems[1], /"use:" line of its file in Watches\//);
  // off is a choice
  assert.equal(settle("when I arrive: off").triggers.arrive.on, false);
});

test("the morning check-in once a day near its time", () => {
  const at = (h, m = 0) => new Date(2026, 10, 23, h, m);
  const m = settle(SEED).triggers.morning;
  assert.equal(morningDue(m, null, at(7, 59)), false);
  assert.equal(morningDue(m, null, at(8, 0)), true);
  assert.equal(morningDue(m, "2026-11-23", at(8, 5)), false);
  assert.equal(morningDue(m, null, at(16)), false, "not hours later");
});

test("hosts: x.com, twitter, reddit and Gmail are held; subdomains count; other sites are not", () => {
  const hosts = gatedHosts({});
  assert.ok(onHost("www.reddit.com", hosts));
  assert.ok(onHost("old.reddit.com", hosts));
  assert.ok(onHost("x.com", hosts));
  assert.ok(onHost("mail.google.com", hosts));
  assert.equal(onHost("www.google.com", hosts), false);
  assert.equal(onHost("example.com", hosts), false);
  const safari = { bundleId: "com.apple.Safari", app: "Safari" };
  assert.deepEqual(onHeldSite({ front: safari, url: "https://x.com/home" }, hosts), { host: "x.com", url: "https://x.com/home" });
  assert.equal(onHeldSite({ front: safari, url: "https://apple.com/" }, hosts), null);
  assert.deepEqual(onHeldSite({ front: safari }, hosts), { host: null, url: null }, "a browser whose page can't be read is judged");
  assert.equal(onHeldSite({ front: { bundleId: "com.apple.finder" }, url: "https://x.com/" }, hosts), null);
});

// ---------------------------------------------------------------- the wake engine
// quiet hours off here: these tests must not depend on the time of day they run
function engine({ decide = "speak", spent = false, checkins = SEED.replace(/^quiet hours: .*$/m, "quiet hours: off") } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "gh-wake-"));
  const cfg = { data: dir, watchesDir: join(dir, "Watches"), checkinsFile: join(dir, "check-ins.txt"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "Waiting"), inbox: join(dir, "Inbox"), wallet: join(dir, "Wallet"), modelsResolved: join(dir, "m.json") };
  for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox]) mkdirSync(d, { recursive: true });
  writeFileSync(cfg.checkinsFile, checkins);
  mkdirSync(cfg.watchesDir, { recursive: true });
  writeFileSync(join(cfg.watchesDir, "Gmail.md"), "site: Gmail\naddress: https://mail.google.com/mail/u/0/#inbox\nevery: 30 minutes\nbetween: 8:00-23:00\ntell me: as it happens\nuse: read only\nwatching: on\n\nA real person writing to me.\n");
  const runs = [];
  const said = [];
  const w = new Wake({
    cfg,
    isBusy: () => false,
    startRun: async (text) => (runs.push(text), { started: true }),
    houseSays: (t) => said.push(t),
    freshConversation: async () => {},
    wallet: () => (spent ? { ok: false, why: "Today's allowance for openrouter is spent: $2.00 of $2.00." } : { ok: true, spent: 0.1, limit: 2 }),
    runWatch: async () => ({ worth_telling: true, signed_in: true, note: "A real person writing to me.", summary: "one mail from Sam", items: [{ what: "Sam: lunch?", why: "a person" }] }),
  });
  w.decide = async () => ({ choice: decide, why: `test said ${decide}`, what: "" });
  w.log = () => {};
  const diary = () => {
    const f = join(cfg.diary, today());
    return existsSync(f) ? readFileSync(f, "utf8") : "";
  };
  return { w, runs, said, cfg, diary };
}
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}.md`;
};
const settleQueue = async (w) => {
  for (let i = 0; i < 50 && (w.working || w.queue.length); i++) await new Promise((r) => setTimeout(r, 20));
};

test("arriving after 30 minutes away wakes it; its run's first message is marked as its own", async () => {
  const { w, runs, cfg } = engine();
  w.state.lastHere = new Date(Date.now() - 45 * 60000).toISOString();
  const r = w.here({ device: "phone", looking: true });
  assert.equal(r.arrived, true);
  assert.equal(r.awayMinutes, 45);
  await settleQueue(w);
  assert.equal(runs.length, 1);
  assert.ok(isWake(runs[0]));
  assert.match(wakeReason(runs[0]), /arrived on the phone after 45 minutes away/);
  const presence = readFileSync(join(cfg.data, "presence.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(presence.at(-1).device, "phone");
  assert.equal(presence.at(-1).awayMinutes, 45);
});

test("no greeting after a short absence, or a reload, or when it spoke a moment ago (a Diary line says why)", async () => {
  const a = engine();
  a.w.state.lastHere = new Date(Date.now() - 10 * 60000).toISOString();
  a.w.here({ device: "mac", looking: true });
  await settleQueue(a.w);
  assert.equal(a.runs.length, 0, "10 minutes away is under his 30");
  a.w.here({ device: "mac", looking: true });
  assert.equal(a.w.here({ device: "mac", looking: true }).arrived, false, "still looking: not an arrival");

  const b = engine();
  b.w.state.lastHere = new Date(Date.now() - 60 * 60000).toISOString();
  b.w.state.lastSpokeAt = new Date(Date.now() - 5 * 60000).toISOString();
  b.w.here({ device: "phone", looking: true });
  await settleQueue(b.w);
  assert.equal(b.runs.length, 0);
  assert.match(b.diary(), /woke \(Anoop arrived on the phone after 60 minutes away\): rest — I spoke to him 5 minutes ago/);
});

test("every wake gets one Diary line with the choice and why; rest starts no run", async () => {
  const { w, runs, diary } = engine({ decide: "rest" });
  w.event("inbox", { names: ["notes.pdf"] });
  await settleQueue(w);
  assert.equal(runs.length, 0);
  assert.match(diary(), /woke \(notes\.pdf landed in my Inbox\): rest — test said rest/);
});

test("a spent allowance means rest, and the house says so when he next arrives", async () => {
  const { w, runs, said, diary } = engine({ spent: true });
  w.event("card", { title: "Email you a.txt?" });
  await settleQueue(w);
  assert.equal(runs.length, 0);
  assert.match(diary(), /rest — Today's allowance for openrouter is spent/);
  w.state.lastHere = new Date(Date.now() - 120 * 60000).toISOString();
  w.here({ device: "mac", looking: true });
  assert.ok(said.some((s) => s.startsWith("While you were away I stayed quiet: Today's allowance")));
});

test("a watch that finds something starts a run that tells him; it reached his phone as a notice when he wasn't looking", async () => {
  const { w, runs, cfg, diary } = engine({ decide: "work" });
  w.event("watch", { name: "gmail", site: "Gmail", url: "https://mail.google.com/" });
  await settleQueue(w);
  assert.match(diary(), /looked at Gmail: telling you now — one mail from Sam \(your note: "A real person writing to me\."\)/);
  assert.equal(runs.length, 1);
  assert.match(wakeReason(runs[0]), /my Gmail watch found something/);
  assert.match(runs[0], /Sam: lunch\?/);
  w.runEnded({ reply: "Sam wrote asking about lunch. Shall I draft a yes?", file: "/x/Sessions/a.jsonl", startedAt: Date.now() - 5000 });
  const n = w.notices(0);
  assert.equal(n.length, 1);
  assert.equal(n[0].session, "/x/Sessions/a.jsonl");
  assert.match(n[0].body, /Sam wrote/);
  // with a page looking, no notice
  w.devices.set("mac", { looking: true, at: Date.now() });
  w.selfRun = { reason: "arrive", words: "x", at: Date.now() };
  w.runEnded({ reply: "hello", file: "/x/a.jsonl", startedAt: Date.now() });
  assert.equal(w.notices(0).length, 1);
});

test("a run of its own is counted in the ledger as self-started", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-ledger-"));
  const f = join(dir, "s.jsonl");
  const t0 = "2026-11-23T15:00:00.000Z";
  const usage = { input: 100, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 120, cost: { input: 0.0001, output: 0.0001, total: 0.0002 } };
  writeFileSync(
    f,
    [
      { type: "session", timestamp: t0 },
      { type: "message", timestamp: t0, message: { role: "user", content: [{ type: "text", text: "[woke: the morning check-in, 8:00]\nYou started this run yourself" }] } },
      { type: "message", timestamp: t0, message: { role: "assistant", provider: "openrouter", model: "z-ai/glm-5.3-flash", usage, content: [{ type: "text", text: "Morning!" }] } },
      { type: "message", timestamp: "2026-11-23T15:05:00.000Z", message: { role: "user", content: [{ type: "text", text: "thanks" }] } },
      { type: "message", timestamp: "2026-11-23T15:05:01.000Z", message: { role: "assistant", provider: "openrouter", model: "z-ai/glm-5.3-flash", usage, content: [{ type: "text", text: "ok" }] } },
    ]
      .map((e) => JSON.stringify(e))
      .join("\n") + "\n",
  );
  const runs = sessionRuns(f);
  assert.equal(runs.length, 2);
  assert.equal(runs[0].note, "self-started: the morning check-in, 8:00");
  assert.equal(runs[1].note, undefined);
});

// ---------------------------------------------------------------- the act-as-Anoop gate
test("a held action is let through only by a yes signed on the Mac, once, for the same action on the same page", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-act-"));
  const waiting = join(dir, "Waiting");
  const key = join(dir, "act-key");
  const pub = readFileSync(ensureKey(key), "utf8");
  const params = { x: 600, y: 410 };
  const item = holdCard(waiting, { tool: "click", params, url: "https://x.com/compose/post", host: "x.com", words: 'Click on Button "Post"', verdict: { would: "post 'hello' as Anoop", why: "it posts" }, jpeg: Buffer.from("jpg").toString("base64"), thumb: "AAAA" });
  assert.equal(item.kind, "act");
  assert.ok(existsSync(join(waiting, `${item.id}.jpg`)));
  assert.equal(approvalFor(waiting, "click", params, item.about.url, pub), null, "no answer yet");

  // a yes written from inside (no signature) is not his
  answerWaiting(waiting, item.id, "yes", "mac");
  assert.equal(yesIsHis(readWaiting(waiting, item.id), pub), false);
  assert.equal(approvalFor(waiting, "click", params, item.about.url, pub), null);

  // the same yes, signed by the keeper's key
  const card = readWaiting(waiting, item.id);
  card.answer.signature = signYes(key, signedText(card));
  writeFileSync(join(waiting, `${item.id}.json`), JSON.stringify(card));
  assert.equal(yesIsHis(card, pub), true);
  assert.ok(approvalFor(waiting, "click", { x: 605, y: 404 }, "https://x.com/compose/post", pub), "a few points off is the same action");
  assert.equal(approvalFor(waiting, "click", { x: 700, y: 410 }, "https://x.com/compose/post", pub), null, "another place is another action");
  assert.equal(approvalFor(waiting, "click", params, "https://x.com/messages", pub), null, "another page is another action");
  assert.equal(approvalFor(waiting, "type", params, "https://x.com/compose/post", pub), null);

  // a signature over another action does not carry over: changing the card's action breaks it
  const forged = { ...card, about: { ...card.about, params: { x: 10, y: 10 } } };
  assert.equal(yesIsHis(forged, pub), false);
  forged.about.digest = digestOf(forged.about);
  assert.equal(yesIsHis(forged, pub), false);

  // once used, it is spent
  markUsed(waiting, approvalFor(waiting, "click", params, item.about.url, pub));
  assert.equal(approvalFor(waiting, "click", params, item.about.url, pub), null);
});

test("sameAction compares typed text and keys exactly", () => {
  const about = { tool: "type", params: { text: "thanks!" }, url: "https://mail.google.com/mail/u/0/#inbox" };
  assert.ok(sameAction(about, "type", { text: "thanks!" }, "https://mail.google.com/mail/u/0/#inbox/abc"));
  assert.equal(sameAction(about, "type", { text: "thanks!!" }, about.url), false);
});

test("the keeper still sends notices, mirrors his files and sends the judge's model (each loop is running)", () => {
  const src = readFileSync(new URL("../vm/keeper.mjs", import.meta.url), "utf8");
  for (const loop of ["setInterval(sendNotices", "setInterval(sendJudge", "setInterval(look", "mirrorModels();", "mirrorCheckins();", "sendJudge();"]) assert.ok(src.includes(loop), `keeper.mjs lost: ${loop}`);
});
