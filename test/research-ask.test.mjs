// Stage 15, second round: pi starting a run, the question card, pictures by default. No model.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerBrief, briefStarted, newBrief, readBrief } from "../house/research-brief.mjs";
import { promptFor, readRun, startRun } from "../house/research.mjs";
import { ResearchRun } from "../house/research-run.mjs";
import { figurePage, drawFigure } from "../house/figures.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-ask-"));

test("a question card: only what pi asks, what it proposed filled in, answered once", () => {
  const dir = tmp();
  assert.throws(() => newBrief(dir, { ask: [] }), /ask is one or more of/);
  const b = newBrief(dir, { ask: ["minutes", "effort", "nonsense"], proposed: { question: "Long Lake at Amex GBT", minutes: 30, effort: "loud" }, note: "Two things first." });
  assert.deepEqual(b.ask, ["minutes", "effort"]);
  assert.deepEqual(b.proposed, { question: "Long Lake at Amex GBT", minutes: 30 }); // a bad effort is dropped
  const a = answerBrief(dir, b.id, { minutes: 60, effort: "exhaustive" }, "phone");
  assert.equal(a.status, "answered");
  assert.equal(a.from, "phone");
  assert.deepEqual(a.final, { minutes: 60, effort: "exhaustive", video: false, question: "Long Lake at Amex GBT" });
  assert.throws(() => answerBrief(dir, b.id, {}), /answered already/);
  briefStarted(dir, b.id, "run-1");
  assert.equal(readBrief(dir, b.id).run, "run-1");
  assert.equal(readBrief(dir, "../x"), null);
  const c = newBrief(dir, { ask: ["question"] });
  assert.throws(() => answerBrief(dir, c.id, { question: "  " }), /Say what you want to know/);
});

test("a run keeps what he wants of the report; pictures unless he said no; the prompt says so", () => {
  const root = tmp();
  const { dir, run } = startRun(root, { question: "q", effort: "deep", minutes: 15, wants: { video: true }, asked: { card: "c1", answers: { minutes: 15 }, from: "mac" }, by: "his answers on the question card (mac)" });
  assert.deepEqual(readRun(dir).wants, { pictures: true, video: true });
  assert.equal(readRun(dir).asked.card, "c1");
  assert.match(readRun(dir).events[0].what, /started by his answers/);
  const p = promptFor(run, dir, { now: Date.parse(run.startedAt) });
  assert.match(p, /rich in pictures: draw real figures with the figure tool/);
  assert.match(p, /turned into a video afterwards/);
  assert.match(p, /His answers on the question card: minutes: 15/);
  assert.doesNotMatch(promptFor(run, dir, { resumed: true }), /figure tool/);
});

function house(root) {
  const cfg = { research: join(root, "Research"), researchNow: join(root, "now.json"), researchQueue: join(root, "queue.json"), diary: join(root, "Diary"), wallet: join(root, "Wallet"), mail: join(root, "Mail"), outbox: join(root, "Outbox"), modelsResolved: join(root, "none.json"), model: "x/y", data: root };
  const h = { cfg, prompts: [], streaming: false, started: [], prompt: async (t) => (h.prompts.push(t), { started: true }), stop: async () => ({}), isStreaming: () => h.streaming, currentFile: () => join(root, "c.jsonl"), openConversation: async () => {}, mailArrived: () => {}, changed: () => {}, log: () => {}, briefStarted: (id, run) => h.started.push([id, run]) };
  return h;
}

test("a run asked for while pi works waits for its turn to end, then starts; a card's run marks the card", async () => {
  const root = tmp();
  const h = house(root);
  const r = new ResearchRun(h);
  h.streaming = true;
  const q = await r.request({ question: "what pi asked for", minutes: 30, effort: "exhaustive", wants: { pictures: true }, by: "pi (start_research)", brief: "b1" });
  assert.deepEqual(q, { queued: true });
  assert.ok(existsSync(h.cfg.researchQueue));
  assert.equal(await r.settledIdle(), null); // still working
  h.streaming = false;
  const s = await r.settledIdle();
  r.clear();
  assert.ok(s.research);
  assert.ok(!existsSync(h.cfg.researchQueue));
  assert.match(h.prompts[0], /^\[deep research: exhaustive, 30 minutes\] what pi asked for/);
  assert.equal(readRun(r.dir).startedBy, "pi (start_research)");
  assert.deepEqual(h.started, [["b1", s.research]]);
  // pi's own tool writes the same file: a queue line written by hand starts the same way
  await assert.rejects(async () => r.request({ question: "another", minutes: 15 }), /going already/);
});

test("a figure is drawn on a page of its own, inside #figure; a bad one is refused", async () => {
  const page = figurePage({ title: "Prices <b>", svg: '<svg width="10" height="10"></svg>' });
  assert.match(page, /<div id="figure"><svg width="10" height="10"><\/svg><\/div>/);
  assert.match(page, /<title>Prices &lt;b&gt;<\/title>/);
  const r = await drawFigure(tmp(), { title: "x", svg: "not svg" });
  assert.equal(r.ok, false);
});
