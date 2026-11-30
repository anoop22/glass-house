// The watches, run by Glass House itself (house/watch-admin.mjs, the watches tool): the table, a look and a
// look's own steps in words, a change in the file's own words; and a look stopped because a chat run needed
// the screen looks again once the chat is idle (house/wake.mjs).
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedText, lookText, transcriptText, watchesText } from "../house/watch-admin.mjs";
import { settleWatch } from "../house/watches.mjs";
import { LOOK_AGAIN_MS, LOOK_TRIES, SCREEN_NEEDED, Wake } from "../house/wake.mjs";
import { SEED as CHECKINS } from "../house/checkins.mjs";

const GMAIL = `site: Gmail
address: https://mail.google.com/mail/u/0/#inbox
every: 30 minutes
between: 8:00-23:00
tell me: as it happens
use: read only
watching: on

Gmail: important means a real person writing to me.

My accounts are read only.
`;

test("a change in the file's own words: each line set or added, his notes kept unless replaced", () => {
  const t = changedText(GMAIL, { every: "1 hour", effort: "standard", watching: "off" });
  assert.match(t, /^site: Gmail\naddress: https:\/\/mail\.google\.com\/mail\/u\/0\/#inbox\nevery: 1 hour\nbetween: 8:00-23:00\ntell me: as it happens\nuse: read only\nwatching: off\neffort: standard\n\nGmail: important means a real person writing to me\.\n\nMy accounts are read only\.\n$/);
  const w = settleWatch(t, "Gmail.md");
  assert.deepEqual([w.every, w.effort, w.on, w.problems], [60, "standard", false, []]);
  assert.match(changedText(GMAIL, { notes: "Only mail from people." }), /\n\nOnly mail from people\.\n$/);
  assert.throws(() => changedText(GMAIL, { colour: "red" }), /"colour" is not a setting/);
  // what the file can't use is refused by the house before it is written (settleWatch)
  assert.match(settleWatch(changedText(GMAIL, { every: "1 minute" }), "Gmail.md").problems.join(" "), /every/);
});

test("the table, a look and a look's steps read as words", () => {
  const rows = { rows: [{ name: "Reddit", file: "Reddit.md", every: 120, everyWords: "2 hours", from: "8:00", to: "23:00", tellMe: "as it happens", use: "read only", effort: "deep", on: true, signedIn: { value: false }, last: { at: "2026-11-29T15:03:01Z", summary: "Safari is blocked by its time limit", told: "now" }, next: "2026-11-29T21:00:00Z", problems: [] }], next: { what: "look:reddit", at: "2026-11-29T21:00:00Z" } };
  const t = watchesText(rows);
  assert.match(t, /- Reddit \(Watches\/Reddit\.md\): every 2 hours, between 8:00-23:00, tell me as it happens, read only, effort deep\. NOT SIGNED IN/);
  assert.match(t, /last look .*: Safari is blocked by its time limit \(told: now\)\n  next look /);
  const l = lookText({ at: "2026-11-29T20:31:44Z", watch: "gmail", site: "Gmail", seconds: 57, effort: "quick", signed_in: true, worth_telling: false, told: "no", summary: "No new important mail.", items: [], evidence: { file: "Research/looks/x/evidence.md", read: 1, searches: 0 } });
  assert.match(l, /Gmail · 57 s · effort quick\n  nothing worth telling, told: no: No new important mail\.\n  read 1 place\(s\), 0 search\(es\)/);
  const steps = transcriptText([
    { type: "message", message: { role: "user", content: [{ type: "text", text: "Look at Gmail for him." }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "Open the inbox." }, { type: "toolCall", name: "look", arguments: { app: "Safari" } }], stopReason: "toolUse" } },
    { type: "message", message: { role: "toolResult", content: [{ type: "image", data: "x" }, { type: "text", text: "Safari: the Gmail inbox, 3 unread" }] } },
    { type: "message", message: { role: "assistant", content: [{ type: "text", text: "Reported." }], stopReason: "error", errorMessage: "the model went away" } },
  ]);
  assert.equal(steps, 'ASKED: Look at Gmail for him.\nTHOUGHT: Open the inbox.\nDID: look {"app":"Safari"}\n  SAW: (a picture of the screen)\n  SAW: Safari: the Gmail inbox, 3 unread\nSAID: Reported.\n(its turn ended: error, the model went away)');
});

test("a look the chat took the screen from looks again when the screen is free, a few times at most", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const dir = mkdtempSync(join(tmpdir(), "watch-again-"));
    const cfg = { data: dir, checkinsFile: join(dir, "c.txt"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "W"), inbox: join(dir, "In"), wallet: join(dir, "Wa"), modelsResolved: join(dir, "m.json"), mail: join(dir, "Mail"), watchesDir: join(dir, "Watches") };
    for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox, cfg.watchesDir]) mkdirSync(d, { recursive: true });
    writeFileSync(cfg.checkinsFile, CHECKINS);
    writeFileSync(join(cfg.watchesDir, "Gmail.md"), GMAIL);
    let stop = SCREEN_NEEDED;
    const w = new Wake({ cfg, isBusy: () => true, startRun: async () => ({}), houseSays: () => {}, freshConversation: async () => {}, wallet: () => ({ ok: true }), runWatch: async () => ({ stopped: stop }) });
    w.log = () => {};
    w.diary = () => {};
    w.load();
    const queued = [];
    w.event = (reason, detail) => queued.push({ reason, detail });
    await w.watch({ reason: "watch", detail: { name: "gmail", site: "Gmail" } }, {});
    assert.equal(queued.length, 0, "not at once: the chat has the screen");
    mock.timers.tick(LOOK_AGAIN_MS);
    assert.deepEqual(queued.map((q) => [q.reason, q.detail.name, q.detail.tries]), [["watch", "gmail", 2]]);
    await w.watch({ reason: "watch", detail: queued[0].detail }, {});
    mock.timers.tick(LOOK_AGAIN_MS);
    await w.watch({ reason: "watch", detail: queued[1].detail }, {});
    mock.timers.tick(LOOK_AGAIN_MS);
    assert.equal(queued.length, LOOK_TRIES - 1, `${LOOK_TRIES} tries in all`);
    // stopped for another reason (it ran over its time): not looked at again
    stop = "it ran over 5 minutes";
    await w.watch({ reason: "watch", detail: { name: "gmail", site: "Gmail" } }, {});
    mock.timers.tick(LOOK_AGAIN_MS);
    assert.equal(queued.length, LOOK_TRIES - 1);
  } finally {
    mock.timers.reset();
  }
});

test("a look waiting in the queue is still due after a restart; its clock moves when it is taken", async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-queue-"));
  const cfg = { data: dir, checkinsFile: join(dir, "c.txt"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "W"), inbox: join(dir, "In"), wallet: join(dir, "Wa"), modelsResolved: join(dir, "m.json"), mail: join(dir, "Mail"), watchesDir: join(dir, "Watches") };
  for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox, cfg.watchesDir]) mkdirSync(d, { recursive: true });
  // no quiet hours here: the test's look falls when it falls
  writeFileSync(cfg.checkinsFile, CHECKINS.replace(/^quiet hours: .*$/m, "quiet hours: off"));
  writeFileSync(join(cfg.watchesDir, "Gmail.md"), GMAIL.replace("between: 8:00-23:00", "between: any time"));
  const make = () => {
    const w = new Wake({ cfg, isBusy: () => true, startRun: async () => ({}), houseSays: () => {}, freshConversation: async () => {}, wallet: () => ({ ok: false, why: "the day's allowance is spent" }), runWatch: async () => ({}) });
    w.log = () => {};
    w.diary = () => {};
    w.load();
    return w;
  };
  const a = make();
  const now = new Date();
  a.tick(now);
  clearTimeout(a.timer);
  clearTimeout(a.retry);
  assert.equal(a.queue.filter((q) => q.reason === "watch").length, 1, "queued; the chat is busy");
  assert.equal(a.state.watchLast.gmail, undefined, "its clock has not moved while it waits");
  assert.ok(!a.plan(now).some((p) => p.what === "look:gmail"), "not planned again while it waits");
  // the house restarts: the queue is gone, the look is still due
  const b = make();
  b.tick(now);
  clearTimeout(b.timer);
  clearTimeout(b.retry);
  const q = b.queue.find((x) => x.reason === "watch");
  assert.ok(q);
  // taken from the queue, the clock moves even when nothing comes of it (here the allowance is spent)
  await b.handle(q);
  assert.equal(b.state.watchLast.gmail, q.detail.due);
});
