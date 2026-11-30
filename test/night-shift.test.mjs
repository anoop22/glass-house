// The night shift (house/night-shift.mjs): his Me/night-shift.md, written by the night_shift tool from what he
// says; which tasks are due on which night, inside the shift's hours; one at a time when the house is idle,
// each a research run named for it; his chat put back after; its push held until his quiet hours end.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NightShift, SEED, briefFor, dueTasks, edit, everyDays, inShift, nightOf, parse } from "../house/night-shift.mjs";
import { Wake } from "../house/wake.mjs";
import { SEED as CHECKINS } from "../house/checkins.mjs";

// his words, 29 Nov
const YOUTUBE = "Every day go to my YouTube, find one in-depth YouTube video, go through that video, and create a PDF report that summarizes and analyzes it, so I can read it the next day. Very readable, with takeaways I can use day to day in my work with AI agents.";
const at = (iso) => new Date(iso); // this Mac's time (the tests run in its zone)

test("his file: the shift's hours, then one block per task; the tool adds, changes and removes, his notes stay", () => {
  const empty = parse(SEED);
  assert.deepEqual([empty.starts, empty.ends, empty.tasks.length, empty.problems], [60, 420, 0, []]);
  let text = edit(SEED, { action: "add", name: "YouTube deep dive", task: YOUTUBE, minutes: 60 });
  text = edit(text, { action: "add", name: "Inbox tidy", task: "Sort my Downloads folder into dated folders and list what you moved.", every: "weekdays", minutes: 15 });
  const p = parse(text);
  assert.deepEqual(p.problems, []);
  assert.deepEqual(p.tasks.map((t) => [t.name, t.every, t.minutes, t.on]), [["YouTube deep dive", "night", 60, true], ["Inbox tidy", "weekdays", 15, true]]);
  assert.equal(p.tasks[0].task, YOUTUBE);
  assert.match(text, /^# Night shift: long jobs done while the Mac is idle/, "his notes stay");
  assert.throws(() => edit(text, { action: "add", name: "youtube deep dive", task: "x" }), /already/);
  assert.throws(() => edit(text, { action: "add", name: "Empty" }), /Say what the task is/);
  const paused = edit(text, { action: "change", name: "Inbox tidy", on: false, minutes: 30 });
  assert.deepEqual(parse(paused).tasks.map((t) => [t.name, t.minutes, t.on]), [["YouTube deep dive", 60, true], ["Inbox tidy", 30, false]]);
  assert.equal(parse(paused).tasks[1].task, "Sort my Downloads folder into dated folders and list what you moved.");
  const gone = edit(paused, { action: "remove", name: "YouTube deep dive" });
  assert.deepEqual(parse(gone).tasks.map((t) => t.name), ["Inbox tidy"]);
  assert.throws(() => edit(gone, { action: "remove", name: "nope" }), /No task called "nope". The tasks: Inbox tidy/);
  // what he writes by hand that can't run is said, and that task does not run
  const bad = parse(`${SEED}\n## Broken\nevery: fortnightly\nminutes: 45\n`);
  assert.match(bad.problems.join(" "), /every should be night[\s\S]*minutes should be 15, 30 or 60[\s\S]*says nothing about what to do/);
  assert.equal(bad.tasks[0].ok, false);
});

test("which nights: every night, weekdays, weekends or named days; a night is named by its evening", () => {
  assert.deepEqual(everyDays("night"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(everyDays("every day"), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(everyDays("weekdays"), [1, 2, 3, 4, 5]);
  assert.deepEqual(everyDays("weekends"), [0, 6]);
  assert.deepEqual(everyDays("monday, thursday"), [1, 4]);
  assert.deepEqual(everyDays("mondays and thursdays"), [1, 4]);
  assert.equal(everyDays("fortnightly"), null);
  // 1:30 on Tuesday 1 Dec is Monday night
  assert.equal(nightOf(at("2026-12-01T01:30:00")), "2026-11-30");
  assert.equal(nightOf(at("2026-11-30T23:30:00")), "2026-11-30");
});

test("the shift's hours, across midnight too, with time for the task before it ends", () => {
  const shift = { starts: 60, ends: 420 };
  assert.ok(inShift(shift, at("2026-12-01T01:00:00"), 60));
  assert.ok(inShift(shift, at("2026-12-01T06:00:00"), 60));
  assert.ok(!inShift(shift, at("2026-12-01T06:30:00"), 60), "no time left to finish");
  assert.ok(!inShift(shift, at("2026-12-01T00:30:00")));
  assert.ok(!inShift(shift, at("2026-12-01T15:00:00")));
  const late = { starts: 23 * 60, ends: 6 * 60 };
  assert.ok(inShift(late, at("2026-11-30T23:30:00"), 30));
  assert.ok(inShift(late, at("2026-12-01T02:00:00"), 60));
  assert.ok(!inShift(late, at("2026-11-30T22:00:00")));
});

test("due tonight: on, meant for this night, not done tonight, in his file's order", () => {
  let text = edit(SEED, { action: "add", name: "YouTube deep dive", task: YOUTUBE, minutes: 60 });
  text = edit(text, { action: "add", name: "Weekend reading", task: "Pick three long reads from my Library.", every: "weekends" });
  text = edit(text, { action: "add", name: "Paused", task: "x", on: false });
  const p = parse(text);
  const monNight = at("2026-12-01T01:10:00");
  assert.deepEqual(dueTasks(p, {}, monNight).map((t) => t.name), ["YouTube deep dive"]);
  assert.deepEqual(dueTasks(p, { "youtube deep dive": "2026-11-30" }, monNight).map((t) => t.name), [], "done tonight");
  assert.deepEqual(dueTasks(p, { "youtube deep dive": "2026-11-29" }, monNight).map((t) => t.name), ["YouTube deep dive"], "done last night");
  const satNight = at("2026-12-06T02:00:00");
  assert.deepEqual(dueTasks(p, {}, satNight).map((t) => t.name), ["YouTube deep dive", "Weekend reading"]);
  assert.match(briefFor(p.tasks[0]), /^Night shift: "YouTube deep dive", a task Anoop set to be done every night while the Mac is idle\. He reads the report in the morning[\s\S]*His words for the task:\n\nEvery day go to my YouTube/);
});

test("the shift: one task at a time while the house is idle, each started with its brief; his chat put back after", async () => {
  const dir = mkdtempSync(join(tmpdir(), "night-"));
  const file = join(dir, "Me", "night-shift.md");
  mkdirSync(join(dir, "Me"));
  let now = at("2026-12-01T01:05:00");
  const h = { idle: true, started: [], back: [] };
  const shift = new NightShift({
    file,
    stateFile: join(dir, "notes", "night-shift.json"),
    idle: () => h.idle,
    start: async (task, brief, st) => {
      if (!st.back) st.back = "/Sessions/his-chat.jsonl";
      h.started.push([task.name, brief]);
      return { research: `r-${task.name}`, started: true };
    },
    back: (f) => h.back.push(f),
    now: () => now,
  });
  assert.match(shift.change({ action: "add", name: "YouTube deep dive", task: YOUTUBE, minutes: 60 }), /YouTube deep dive: every night, 60 minutes/);
  shift.change({ action: "add", name: "Paper of the day", task: "Find one new paper on AI agents and explain it.", minutes: 30 });
  assert.match(readFileSync(file, "utf8"), /^starts: 1:00$/m, "his file is made with its notes the first time");
  h.idle = false;
  assert.equal(await shift.tick(), null, "not while something runs or he is here");
  h.idle = true;
  assert.equal((await shift.tick()).task, "YouTube deep dive");
  assert.equal(h.started[0][1], briefFor(parse(readFileSync(file, "utf8")).tasks[0]));
  now = at("2026-12-01T02:10:00");
  assert.equal((await shift.tick()).task, "Paper of the day");
  now = at("2026-12-01T02:45:00");
  assert.equal(await shift.tick(), null);
  assert.deepEqual(h.back, ["/Sessions/his-chat.jsonl"], "the night's tasks done: his chat goes back");
  assert.equal(await shift.tick(), null);
  assert.equal(h.back.length, 1);
  // kept on disk: a restart does not run tonight's tasks again; tomorrow night they run again
  const again = new NightShift({ file, stateFile: join(dir, "notes", "night-shift.json"), idle: () => true, start: async (t) => (h.started.push([t.name]), {}), back: () => {}, now: () => at("2026-12-01T03:00:00") });
  assert.equal(await again.tick(), null);
  assert.match(again.summary(), /last run: the night of 2026-11-30/);
  const tomorrow = new NightShift({ file, stateFile: join(dir, "notes", "night-shift.json"), idle: () => true, start: async (t) => (h.started.push([t.name]), {}), back: () => {}, now: () => at("2026-12-02T01:01:00") });
  assert.equal((await tomorrow.tick()).task, "YouTube deep dive");
});

test("a night shift report found in his quiet hours waits to buzz his phone until they end", () => {
  const dir = mkdtempSync(join(tmpdir(), "night-wake-"));
  const cfg = { data: dir, checkinsFile: join(dir, "c.txt"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "W"), inbox: join(dir, "In"), wallet: join(dir, "Wa"), modelsResolved: join(dir, "m.json"), mail: join(dir, "Mail") };
  for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox]) mkdirSync(d, { recursive: true });
  writeFileSync(cfg.checkinsFile, CHECKINS);
  const w = new Wake({ cfg, isBusy: () => true, startRun: async () => ({}), houseSays: () => {}, freshConversation: async () => {}, wallet: () => ({ ok: true }), runWatch: async () => null });
  w.log = () => {};
  let quiet = true;
  w.quiet = () => quiet;
  w.mailArrived({ id: "m1", subject: "Night shift: YouTube deep dive", first: "The video was ...", night: true });
  assert.equal(w.notices(0).length, 0);
  w.mailArrived({ id: "m2", subject: "Research: x", first: "y" });
  assert.equal(w.notices(0).length, 1, "what is not the night shift's goes as before");
  quiet = false;
  w.tick(at("2026-12-01T09:01:00"));
  clearTimeout(w.timer);
  assert.deepEqual(w.notices(0).map((n) => n.title), ["Research: x", "Night shift: YouTube deep dive"]);
});
