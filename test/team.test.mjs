// Stage 16: the team as files, plans, music and speech asked of the Mac, and what they spent.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memberNamed, parseMember, readTeam, seedTeam, teamContext, teamRows } from "../house/team.mjs";
import { cutOffRunning, estimateOf, formatPlan, markStep, parsePlan, planProblems, planView, readPlan, waves, writePlan } from "../house/plans.mjs";
import { expected, makes, newMake, readMake, updateMake } from "../house/makes.mjs";
import { pcmOf, sentences, wavOf } from "../vm/makes.mjs";
import { ledgerRows } from "../house/wallet.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-team-"));

test("the team is seeded once, read from its files, and a new file is a new member", () => {
  const d = tmp();
  const made = seedTeam(d);
  assert.deepEqual(made.sort(), ["Claude Code.md", "Codex.md", "Music.md", "Narration.md", "Research.md", "agy.md"]);
  assert.deepEqual(seedTeam(d), []);
  const codex = memberNamed(d, "codex");
  assert.equal(codex.harness, "codex");
  assert.equal(codex.model, "gpt-6.2-sol");
  assert.equal(codex.role, "reviewer");
  assert.match(codex.goodAt, /good for reviewing/);
  assert.equal(memberNamed(d, "Music").tool, "make_music");
  writeFileSync(join(d, "Designer.md"), "app: agy\nmodel: gemini-4-neon-high\ngood at: posters\ntakes in: text\nmakes: images\nspends: Google plan\n");
  assert.equal(readTeam(d).length, 7);
  assert.match(teamContext(d), /## Designer \(Team\/Designer\.md\)/);
});

test("a member file the house can't use says why", () => {
  const m = parseMember("X.md", "app: Photoshop\ncolour: blue\n");
  assert.equal(m.problems.length, 2);
});

const PLAN = {
  title: "A video about tides",
  asked: "make a 45 second video about tides",
  status: "waiting for your go",
  steps: [
    { n: 1, title: "Script", who: "Claude Code", model: "", folder: "Projects/tides/script", takesIn: "the request", handsOn: "script.md", after: [], estimate: "40k tokens", state: "waiting", spent: "", task: "Write it.\n\nTwo paragraphs." },
    { n: 2, title: "Narration", who: "Narration", folder: "Projects/tides/voice", takesIn: "script.md", handsOn: "narration.wav", after: [1], estimate: "free", task: "Read it." },
    { n: 3, title: "Music", who: "Music", folder: "Projects/tides/music", takesIn: "the mood", handsOn: "music.mp3", after: [1], estimate: "free", task: "A bed." },
    { n: 4, title: "Review", who: "Codex", folder: "Projects/tides/review", takesIn: "the video", handsOn: "review.md", after: [2, 3], estimate: "20k tokens", task: "Review it." },
  ],
};

test("a plan is a plain file that reads back as it was written", () => {
  const p = parsePlan(formatPlan(PLAN));
  assert.equal(p.title, PLAN.title);
  assert.equal(p.steps.length, 4);
  assert.deepEqual(p.steps[3].after, [2, 3]);
  assert.equal(p.steps[0].task, "Write it.\n\nTwo paragraphs.");
  assert.equal(p.steps[1].state, "waiting");
  assert.deepEqual(waves(p).waves, [[1], [2, 3], [4]]);
  assert.deepEqual(estimateOf("40k tokens"), { tokens: 40000 });
  assert.deepEqual(estimateOf("free"), { tokens: 0, free: true });
  assert.deepEqual(estimateOf("about 1.2M tokens"), { tokens: 1200000 });
});

test("a plan's problems are said: an unknown member, a missing step, a loop", () => {
  const d = tmp();
  seedTeam(d);
  const team = readTeam(d);
  assert.deepEqual(planProblems(parsePlan(formatPlan(PLAN)), team), []);
  const bad = parsePlan(formatPlan({ ...PLAN, steps: [{ ...PLAN.steps[0], who: "Gemini", after: [2] }, { ...PLAN.steps[1], after: [1] }] }));
  const probs = planProblems(bad, team).join("\n");
  assert.match(probs, /"Gemini" is not on the team/);
  assert.match(probs, /wait for each other/);
});

test("steps are marked as they go, with spend from the wallet set against the estimate", () => {
  const work = tmp();
  const wallet = join(work, "Wallet");
  mkdirSync(wallet);
  const team = join(work, "Team");
  seedTeam(team);
  const file = join(work, "Projects/tides/plan.md");
  writePlan(file, PLAN);
  markStep({ work, wallet }, "Projects/tides/plan.md", 1, "running");
  assert.equal(readPlan(file).status, "going");
  assert.equal(readPlan(file).steps[0].state, "running");
  appendFileSync(join(wallet, "specialist-runs.jsonl"), JSON.stringify({ at: "2026-11-24T10:00:00Z", ended: "2026-11-24T10:01:00Z", harness: "claude-code", plan: "claude", model: "claude-opus-5-5", status: "ok", usage: { input: 1000, output: 2000, cacheRead: 30000, cacheWrite: 0, cost: 0.5 }, member: "Claude Code", teamPlan: "Projects/tides/plan.md", step: 1 }) + "\n");
  appendFileSync(join(wallet, "tool-runs.jsonl"), JSON.stringify({ at: "2026-11-24T10:02:00Z", ended: "2026-11-24T10:03:00Z", tool: "make_music", member: "Music", model: "ACE-Step", plan: "free", teamPlan: "Projects/tides/plan.md", step: 3, seconds: 45.1, tookSeconds: 70 }) + "\n");
  markStep({ work, wallet }, "Projects/tides/plan.md", 1, "done");
  markStep({ work, wallet }, "Projects/tides/plan.md", 3, "done");
  const p = readPlan(file);
  assert.equal(p.steps[0].state, "done");
  assert.match(p.steps[0].spent, /^33k tokens \(30k read from cache\), claude plan, \$0\.50 at API prices, not billed, 1 run, 60 s/);
  assert.match(p.steps[2].spent, /^free/);
  const v = planView(file, { work, wallet, team: teamRows(team, wallet) });
  assert.deepEqual(v.totals.claude, { estimate: 40000, spent: 33000, cached: 30000, runs: 1 });
  assert.equal(v.totals.chatgpt.estimate, 20000);
  assert.equal(v.steps[2].spentNow.made, 45.1);
  assert.equal(teamRows(team, wallet).find((m) => m.name === "Music").runs, 1);
  // the ledger has a line for each, under its plan
  const rows = ledgerRows({ sessions: join(work, "none"), wallet });
  assert.equal(rows.length, 2);
  assert.match(rows.find((r) => r.source === "specialist:claude-code").note, /member Claude Code, Projects\/tides\/plan\.md step 1/);
  const music = rows.find((r) => r.source === "tool:make_music");
  assert.equal(music.plan, "free");
  assert.match(music.note, /45\.1 s of audio in 70 s/);
  // a restart cuts off what was running
  markStep({ work, wallet }, "Projects/tides/plan.md", 4, "running");
  assert.deepEqual(cutOffRunning(join(work, "Projects")), [file]);
  assert.equal(readPlan(file).steps[3].state, "cut off");
});

test("music and speech asked of the Mac: a request, its progress, the file it waits for", () => {
  const d = tmp();
  const m = newMake(d, { kind: "music", name: "tides bed", description: "felt piano", seconds: 45 });
  assert.match(m.file, /^tides bed \([0-9a-f]{6}\)\.mp3$/);
  assert.equal(makes(d).length, 1);
  assert.ok(expected(d).has(m.file));
  updateMake(d, m.id, { state: "done", seconds: 45.02, loudness: -16.1, file: "evil.sh", plan: "x" });
  const after = readMake(d, m.id);
  assert.equal(after.state, "done");
  assert.equal(after.file, m.file); // the Mac cannot rename what it makes
  assert.equal(after.seconds, 45.02);
});

test("narration is read sentence by sentence and joined into one WAV", () => {
  assert.deepEqual(sentences("Tides rise. They fall! Why? Because the moon pulls"), ["Tides rise.", "They fall!", "Why?", "Because the moon pulls"]);
  const long = sentences(`${"word, ".repeat(80)}end.`, 100);
  assert.ok(long.every((s) => s.length <= 100));
  const a = wavOf([Buffer.alloc(4800)], 24000);
  const b = pcmOf(a);
  assert.equal(b.rate, 24000);
  assert.equal(b.data.length, 4800);
  const joined = pcmOf(wavOf([b.data, Buffer.alloc(100), b.data], 24000));
  assert.equal(joined.data.length, 9700);
});

test("token and spend numbers: off by default, one setting brings them back, counting unchanged", async () => {
  const { readDisplay, writeDisplay } = await import("../house/display.mjs");
  const { reportMd } = await import("../house/research.mjs");
  const d = tmp();
  assert.equal(readDisplay(d).showSpend, false);
  assert.equal(writeDisplay(d, { showSpend: true }).showSpend, true);
  assert.equal(readDisplay(d).showSpend, true);
  const run = { question: "Q", effort: "quick", minutes: 15, startedAt: new Date().toISOString() };
  const spend = { rows: [{ what: "pi", model: "m", plan: "openrouter", calls: 1, tokens: 10, cost: 0.01, onPlan: false }], money: 0.01 };
  assert.match(reportMd(run, { body: "x", evidence: [], spend, showSpend: true }), /## What it spent/);
  assert.doesNotMatch(reportMd(run, { body: "x", evidence: [], spend, showSpend: false }), /## What it spent/);
});
