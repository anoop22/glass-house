// Stage 15, deep research: the evidence file, the house's clock, the report, a restart, a watch's
// effort and the cut to the few things that matter. No model, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addEvidence, evidenceMd, openRun, progress, promptFor, readEvidence, readRun, reportMd, spent, startRun, tally, wrapMs } from "../house/research.mjs";
import { ResearchRun } from "../house/research-run.mjs";
import { appendSeen, digestMail, readSeen, seenFile, settleWatch, sortLook, watchText } from "../house/watches.mjs";
import { listMail } from "../house/mailbox.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-research-"));

test("the wrap-up time: 15 minutes is asked at 12:45, 60 at 54", () => {
  assert.equal(wrapMs(15), 135000);
  assert.equal(wrapMs(30), 270000);
  assert.equal(wrapMs(60), 360000);
});

test("the evidence file: every line with its id, link and time; the counts by kind of place", () => {
  const root = tmp();
  const { dir, run } = startRun(root, { question: "Best 65-inch TV deal this Black Friday", effort: "deep", minutes: 15, now: new Date(2026, 10, 23, 21, 0) });
  addEvidence(dir, run, { kind: "angle", text: "what owners say on Reddit" });
  addEvidence(dir, run, { kind: "search", text: "black friday 65 tv", where: "reddit", angle: "a1" });
  addEvidence(dir, run, { kind: "source", text: "r/buildapcsales thread, 212 comments", link: "https://www.reddit.com/r/x/comments/1", where: "reddit", angle: "a1" });
  addEvidence(dir, run, { kind: "claim", text: "Model A is $799 at Store", link: "https://www.reddit.com/r/x/comments/1", where: "reddit", angle: "a1" });
  addEvidence(dir, run, { kind: "claim", text: "Model A's lowest price this year", link: "https://camel.example/a", where: "web" });
  addEvidence(dir, run, { kind: "disagrees", text: "Store's price is $849 today", link: "https://store.example/a", where: "web", about: "c1" });
  addEvidence(dir, run, { kind: "unknown", text: "whether the price holds past Friday" });
  assert.throws(() => addEvidence(dir, run, { kind: "claim", text: "no link" }), /needs its link/);
  assert.throws(() => addEvidence(dir, run, { kind: "rumour", text: "x" }), /kind is one of/);
  const ev = readEvidence(dir);
  assert.deepEqual(ev.map((r) => r.id), ["a1", "q1", "s1", "c1", "c2", "d1", "u1"]);
  const t = tally(ev);
  assert.equal(t.places_read, 3); // the thread, and two pages known only from their claims
  assert.equal(t.places["signed in: reddit.com"].claims, 1);
  assert.equal(t.places["open web (research member)"].claims, 1);
  const md = readFileSync(join(dir, "evidence.md"), "utf8");
  assert.match(md, /\*\*c1\*\* Model A is \$799 at Store — \[link\]\(https:\/\/www\.reddit\.com\/r\/x\/comments\/1\)/);
  assert.match(md, /  - disagrees \(\*\*d1\*\*\): Store's price is \$849 today/);
  assert.match(md, /## Still unknown\n\n- whether the price holds past Friday/);
  assert.equal(progress(dir, run).sources, 3);
  assert.match(promptFor(run, dir, { now: Date.parse(run.startedAt) }), /^\[deep research: deep, 15 minutes\] Best 65-inch TV deal/);
});

test("what it spent: pi's calls and the research member's, inside the run's times only", () => {
  const root = tmp();
  const wallet = join(root, "Wallet");
  const sess = join(root, "s.jsonl");
  const msg = (ts, cost) => JSON.stringify({ type: "message", timestamp: ts, message: { role: "assistant", provider: "openrouter", model: "z-ai/glm-5.3-flash", usage: { input: 100, output: 50, totalTokens: 150, cost: { total: cost } } } });
  writeFileSync(sess, [msg("2026-11-23T20:59:00Z", 1), msg("2026-11-23T21:01:00Z", 0.002), msg("2026-11-23T21:10:00Z", 0.003)].join("\n") + "\n");
  mkdirSync(wallet, { recursive: true });
  writeFileSync(join(wallet, "specialist-runs.jsonl"), JSON.stringify({ at: "2026-11-23T21:03:00Z", harness: "claude-code", plan: "claude", model: "claude-sonnet-5-5", usage: { input: 1000, output: 500, cacheRead: 0, cacheWrite: 0, cost: 0.12 } }) + "\n");
  const s = spent({ sessionFiles: [sess], wallet, from: "2026-11-23T21:00:00Z", to: "2026-11-23T21:15:00Z", plans: new Set(["claude"]) });
  const pi = s.rows.find((r) => r.what === "pi");
  assert.equal(pi.calls, 2);
  assert.equal(Math.round(pi.cost * 1000), 5);
  const member = s.rows.find((r) => r.what.startsWith("research member"));
  assert.equal(member.onPlan, true);
  assert.equal(member.tokens, 1500);
  assert.equal(Math.round(s.money * 1000), 5); // the plan's run is not money
});

// A fake house around the runner: prompts are recorded, "settled" is called by the test.
function house(root) {
  const cfg = { research: join(root, "Research"), researchNow: join(root, "research-now.json"), diary: join(root, "Diary"), wallet: join(root, "Wallet"), mail: join(root, "Mail"), outbox: join(root, "Outbox"), modelsResolved: join(root, "none.json"), model: "x/y" };
  const h = {
    cfg,
    prompts: [],
    opts: [],
    streaming: false,
    file: join(root, "conv.jsonl"),
    mails: [],
    prompt: async (text, o) => {
      h.prompts.push(text);
      h.opts.push(o);
      return h.streaming ? { steered: true } : { started: true };
    },
    stop: async () => ({ idle: true }),
    isStreaming: () => h.streaming,
    currentFile: () => h.file,
    openConversation: async (f) => (h.file = f),
    mailArrived: (m) => h.mails.push(m),
    changed: () => {},
    log: () => {},
  };
  return h;
}

test("a research run: started, sent back to work when its turn ends early, its report delivered with the evidence", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  const out = await r.start({ question: "Which robot vacuum is the best deal?", effort: "deep", minutes: 15 });
  assert.ok(out.research);
  assert.match(h.prompts[0], /^\[deep research: deep, 15 minutes\] Which robot vacuum/);
  assert.ok(existsSync(h.cfg.researchNow));
  await assert.rejects(() => r.start({ question: "another", minutes: 15 }), /going already/);
  // its turn ends with time left and no report: back to work
  await r.settled();
  assert.match(h.prompts[1], /no report yet and about \d+ minutes are left/);
  // each prompt is the research's own: the brief starts it alone, and a nudge carries the brief
  assert.deepEqual(h.opts[0], { research: {} });
  assert.equal(h.opts[1].research.brief, h.prompts[0]);
  // it reports
  addEvidence(r.dir, r.run, { kind: "claim", text: "Vacuum B is $299", link: "https://example.com/b", where: "web" });
  writeFileSync(join(r.dir, "pi-report.md"), "## What it found\n\nVacuum B ([link](https://example.com/b)).\n\n## What disagrees\n\nNothing.\n\n## Still unknown\n\nStock.");
  const dir = r.dir;
  await r.settled();
  r.clear();
  const run = readRun(dir);
  assert.equal(run.status, "done");
  assert.equal(run.report.by, "it");
  const rep = readFileSync(join(dir, "report.md"), "utf8");
  assert.match(rep, /## How far it looked\n\n1 places read on 1 sites/);
  // the spend section shows only when he turns the numbers on (house/display.mjs; off by default)
  assert.doesNotMatch(rep, /## What it spent/);
  assert.ok(existsSync(join(h.cfg.outbox, `Research ${run.id}`, "report.md")));
  assert.ok(existsSync(join(h.cfg.outbox, `Research ${run.id}`, "evidence.md")));
  const mail = listMail(h.cfg.mail);
  assert.equal(mail.length, 1);
  assert.match(mail[0].subject, /^Research: Which robot vacuum/);
  assert.equal(h.mails.length, 1);
  assert.ok(!existsSync(h.cfg.researchNow));
  assert.equal(r.active(), false);
});

test("the house's clock: report asked at the wrap-up time; at the end the house writes it from the evidence", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: "Is the Pixel 11 worth it?", effort: "exhaustive", minutes: 15 });
  r.clear();
  h.streaming = true;
  await r.wrapUp("the time for looking is up");
  assert.match(h.prompts.at(-1), /^\[deep research: the house\] The time for looking is up\. Stop searching and write the report/);
  assert.equal(r.run.status, "reporting");
  addEvidence(r.dir, r.run, { kind: "claim", text: "battery is better", link: "https://example.com/p" });
  addEvidence(r.dir, r.run, { kind: "unknown", text: "price in Portugal" });
  // no report by the end: the house stops it and (with no model here) writes the plain report
  r.houseBody = async () => {
    throw new Error("no model in tests");
  };
  const dir = r.dir;
  h.streaming = false;
  await r.overtime();
  await new Promise((ok) => setTimeout(ok, 20));
  await r.finishing;
  const run = readRun(dir);
  assert.equal(run.status, "done");
  assert.equal(run.report.by, "house");
  const rep = readFileSync(join(dir, "report.md"), "utf8");
  assert.match(rep, /The house wrote this report from the evidence file/);
  assert.match(rep, /- battery is better \(\[source\]\(https:\/\/example\.com\/p\)\)/);
  assert.match(rep, /- price in Portugal/);
});

test("report now: the end moves to two and a half minutes from now and pi is asked at once", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: "q", minutes: 60 });
  const t = Date.now();
  await r.reportNow();
  r.clear();
  assert.ok(Math.abs(Date.parse(r.run.endAt) - (t + 150000)) < 2000);
  assert.match(h.prompts.at(-1), /Anoop asked for the report now/);
});

test("Stop: the research ends with no report, the evidence stays", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: "q", minutes: 15 });
  const dir = r.dir;
  assert.equal(r.stopped(), true);
  await r.settled();
  assert.equal(readRun(dir).status, "stopped");
  assert.ok(existsSync(join(dir, "evidence.md")));
  assert.ok(!existsSync(join(dir, "report.md")));
  assert.equal(listMail(h.cfg.mail).length, 0);
});

test("a shutdown leaves the run as it is on disk: its turn ending is not a stop", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: "q", minutes: 15 });
  const dir = r.dir;
  r.leave();
  await r.settled();
  assert.equal(readRun(dir).status, "running");
  assert.equal(h.prompts.length, 1);
});

test("a run asked for as the house starts is its own: the start's resume leaves it alone", async () => {
  // 29 Nov: the start's resume ran just after a run was asked for, took it for one cut off by a restart,
  // and sent it a second, resumed brief
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: "Which movers ship to Portugal?", minutes: 15 });
  const again = await r.resume();
  r.clear();
  assert.equal(again, null);
  assert.equal(h.prompts.length, 1);
  assert.doesNotMatch(h.prompts[0], /resumed/);
});

test("a restart: a run with time left resumes in its conversation; one whose time is gone is reported", async () => {
  const root = tmp();
  const h = house(root);
  const a = new ResearchRun(h);
  await a.start({ question: "q1", minutes: 30 });
  a.clear();
  const conv = h.file;
  // the house restarts: a new runner, another conversation open
  const h2 = house(root);
  h2.file = join(root, "other.jsonl");
  const b = new ResearchRun(h2);
  const res = await b.resume();
  b.clear();
  assert.ok(res.resumed);
  assert.equal(h2.file, conv);
  assert.match(h2.prompts[0], /^\[deep research: deep, 30 minutes, resumed\]/);
  // its time runs out while the house is down
  b.run.endAt = new Date(Date.now() - 1000).toISOString();
  b.run.wrapAt = b.run.endAt;
  writeFileSync(join(b.dir, "run.json"), JSON.stringify(b.run));
  const h3 = house(root);
  const c = new ResearchRun(h3);
  c.houseBody = async () => "## What it found\n\nNothing yet.";
  const res2 = await c.resume();
  assert.ok(res2.reported);
  assert.equal(openRun(h.cfg.research), null);
  assert.equal(listMail(h.cfg.mail).length, 1);
});

test("a watch's effort: read from its file, written back, quick when it says nothing", () => {
  const text = "site: Reddit\naddress: https://www.reddit.com/\nevery: 2 hours\nbetween: 8:00-23:00\ntell me: as it happens\nuse: read only\nwatching: on\neffort: deep\n\nBlack Friday TV deals.\n";
  const w = settleWatch(text, "Reddit.md");
  assert.deepEqual(w.problems, []);
  assert.equal(w.effort, "deep");
  assert.equal(watchText(w), text);
  assert.equal(settleWatch(text.replace("effort: deep\n", ""), "Reddit.md").effort, "quick");
  assert.match(settleWatch(text.replace("deep", "very deep"), "Reddit.md").problems[0], /effort: "very deep"/);
});

test("cutting through the noise: new finds told most important first, five at most; the rest seen, not told", () => {
  const root = tmp();
  const f = seenFile(root, { file: "Reddit.md" });
  const items = Array.from({ length: 8 }, (_, i) => ({ what: `thread ${i + 1}`, link: `https://reddit.com/r/a/${i + 1}`, why: `why ${i + 1}`, rank: 8 - i }));
  const r = sortLook(readSeen(f), { items, seen: [] }, "now", "2026-11-23T21:00:00Z");
  assert.deepEqual(r.fresh.map((x) => x.what), ["thread 8", "thread 7", "thread 6", "thread 5", "thread 4"]);
  assert.deepEqual(r.fresh.map((x) => x.rank), [1, 2, 3, 4, 5]);
  appendSeen(f, r.rows);
  const after = [...readSeen(f).values()];
  assert.equal(after.filter((x) => x.told === "now").length, 5);
  assert.equal(after.filter((x) => x.told === "no" && x.cut).length, 3);
  // a digest: ranked, five at most, the rest counted
  const waiting = { reddit: Array.from({ length: 7 }, (_, i) => ({ at: "2026-11-23T20:00:00Z", id: `https://reddit.com/r/b/${i}`, what: `w${i}`, why: `y${i}`, rank: 7 - i, told: "waiting" })) };
  const m = digestMail({ key: "daily 20:00", digest: { kind: "daily", at: "20:00" }, watches: ["reddit"] }, { reddit: { name: "Reddit", file: "Reddit.md" } }, { waiting, looks: {} }, { at: new Date(2026, 10, 23, 20) });
  const lines = m.body.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 5);
  assert.match(lines[0], /^- \[w6\]\(https:\/\/reddit\.com\/r\/b\/6\) — y6$/);
  assert.match(m.body, /2 more of less weight are in Watches\/Seen\/Reddit\.jsonl/);
});

test("the report says how far it looked and what it spent", () => {
  const run = { question: "q", effort: "deep", minutes: 15, startedAt: "2026-11-23T21:00:00Z" };
  const ev = [{ id: "s1", kind: "source", text: "t", link: "https://a.example/1", where: "web" }, { id: "x1", kind: "stop", text: "new sources stopped changing the answer" }];
  const md = reportMd(run, { body: "## What it found\n\nA.", evidence: ev, spend: { rows: [], money: 0, tokens: 0 }, endedAt: new Date("2026-11-23T21:14:30Z") });
  assert.match(md, /\(14\.5 minutes\)/);
  assert.match(md, /Why it stopped: new sources stopped changing the answer/);
  assert.match(md, /No model calls were counted/);
  assert.ok(evidenceMd(run, ev).includes("## Why it stopped"));
});

test("a night shift task's run: its report is named for the task in his Mail, and its push is marked to wait", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  await r.start({ question: 'Night shift: "YouTube deep dive", a task Anoop set to be done every night', effort: "deep", minutes: 15, night: { name: "YouTube deep dive" } });
  assert.deepEqual(r.run.night, { name: "YouTube deep dive" });
  writeFileSync(join(r.dir, "pi-report.md"), "## What it found\n\nOne video.\n\n## What disagrees\n\nNothing.\n\n## Still unknown\n\nNothing.");
  await r.settled();
  r.clear();
  const [mail] = listMail(h.cfg.mail);
  assert.equal(mail.subject, "Night shift: YouTube deep dive");
  assert.equal(h.mails[0].night, true);
});
