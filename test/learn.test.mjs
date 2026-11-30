// The decision file learns (house/learn.mjs): cases from real runs, scoring with the decision model alone,
// one small edit at a time kept only if it helps and breaks no pinned case, and the best into his file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEED, parse } from "../house/decide.mjs";
import { applyEdit, casesFrom, learn, pinnedFile, scored, tally } from "../house/learn.mjs";

// his file as it was before "keep" (29 Nov): the seed without that option
const BEFORE = SEED.split("\n").filter((l) => !l.startsWith("- keep: ")).join("\n");

test("an edit changes one option's meaning, or adds an option with its guidance; the rest stays as he wrote it", () => {
  const added = applyEdit(BEFORE, { op: "add", decision: "answer shape", option: "keep", meaning: "He tells it something to remember about him", guidance: "Save it with tools.remember." });
  const { decisions, problems } = parse(added);
  assert.deepEqual(problems, []);
  const shape = decisions.find((d) => d.name === "answer shape");
  assert.deepEqual(shape.options.map(([k]) => k), ["social", "follow-up", "recall", "task", "question", "keep"]);
  assert.equal(shape.guides.keep, "Save it with tools.remember.");
  const changed = applyEdit(added, { op: "meaning", decision: "answer shape", option: "task", meaning: "Asks for work to be done now, including sending or writing something" });
  const task = parse(changed).decisions.find((d) => d.name === "answer shape").options.find(([k]) => k === "task");
  assert.equal(task[1], "Asks for work to be done now, including sending or writing something");
  assert.equal(parse(changed).decisions.find((d) => d.name === "answer shape").guides.task, shape.guides.task, "its guidance is kept");
  assert.equal(changed.split("\n").length, added.split("\n").length, "one line changed");
  assert.match(changed, /^# What the decision model is asked about/, "his notes stay");
  // a meaning cannot carry what would break his file: a note mark or a second "=>"
  const odd = applyEdit(BEFORE, { op: "meaning", decision: "answer shape", option: "social", meaning: "Thanks # or hi => wave" });
  assert.deepEqual(parse(odd).problems, []);
  assert.throws(() => applyEdit(BEFORE, { op: "meaning", decision: "nope", option: "x", meaning: "y" }), /no question/);
  assert.throws(() => applyEdit(BEFORE, { op: "add", decision: "answer shape", option: "task", meaning: "y" }), /already/);
  assert.deepEqual(scored(parse(BEFORE).decisions).map((d) => d.name), ["answer shape"], "the thinking is not learned from");
});

const u = (text, timestamp) => ({ role: "user", content: [{ type: "text", text }], timestamp });
const a = (content, timestamp) => ({ role: "assistant", content, timestamp });
const tr = (name, timestamp) => ({ role: "toolResult", toolName: name, toolCallId: "c", content: [{ type: "text", text: "ok" }], timestamp });

function conversation(dir) {
  const t = Date.parse("2026-11-29T16:00:00Z");
  const name = "2026-11-29T15-00-00-000Z_test.jsonl";
  const msgs = [
    u("What did you find on Reddit?", t - 60000),
    a([{ type: "text", text: "Two posts about Inkling." }], t - 50000),
    u("Remember this: I like replies short and plain.\n\n[From the decision model: It's social.]", t),
    a([{ type: "text", text: "Got it." }], t + 3000),
    u("[woke: the morning check-in]", t + 60000),
    a([{ type: "text", text: "Morning." }], t + 61000),
    u("You didn't save that, did you?", t + 120000),
    a([{ type: "toolCall", id: "c", name: "codemode", arguments: { code: 'await tools.load_context({name: "recent 2"}); return tools.remember({new_fact: "short replies"})' } }], t + 123000),
    tr("codemode", t + 124000),
    a([{ type: "text", text: "Saved now." }], t + 125000),
  ];
  writeFileSync(join(dir, name), msgs.map((message) => JSON.stringify({ type: "message", message })).join("\n") + "\n");
  mkdirSync(join(dir, "decisions"), { recursive: true });
  const rec = (message, at, choice, extra = {}) => JSON.stringify({ at: new Date(at).toISOString(), message, answers: { thinking: { type: "choice", choice: "off" }, "answer shape": { type: "choice", choice } }, ...extra });
  writeFileSync(
    join(dir, "decisions", name),
    [
      rec("Remember this: I like replies short and plain.", t + 200, "social"),
      rec("[woke: the morning check-in]", t + 60200, "social", { context: { started_by: "Glass House itself (it woke)" } }),
      rec("You didn't save that, did you?", t + 120200, "follow-up"),
    ].join("\n") + "\n",
  );
}

test("a case is one of his messages: what was decided, what the run did, and what he said next; its own wakes are not cases", () => {
  const dir = mkdtempSync(join(tmpdir(), "learn-cases-"));
  conversation(dir);
  const cases = casesFrom(dir);
  assert.equal(cases.length, 2, "the wake is left out");
  const [first, second] = cases;
  assert.equal(first.context.latest_message, "Remember this: I like replies short and plain.", "his words, without the house's hint");
  assert.equal(first.context.glass_house_previous_reply, "Two posts about Inkling.");
  assert.deepEqual(first.decided, { thinking: "off", "answer shape": "social" });
  assert.deepEqual(first.run.tools, []);
  assert.equal(first.run.reply, "Got it.");
  assert.equal(first.next, "You didn't save that, did you?", "his next message, past the wake");
  assert.deepEqual(second.run.tools.sort(), ["load_context", "remember"], "tools called inside codemode count");
  assert.deepEqual(second.run.loads, ["recent 2"]);
});

// A stand-in decision model: "keep" when the file has it and the message tells it something to remember.
const decider = ({ decisions, context }) => {
  const shape = decisions.find((d) => d.name === "answer shape");
  const has = (o) => shape.options.some(([k]) => k === o);
  const m = context.latest_message;
  let choice = "question";
  if (/^(thanks|yes)/i.test(m)) choice = "social";
  else if (/remember|from now on|i prefer/i.test(m) && has("keep")) choice = "keep";
  else if (/remember|from now on|i prefer/i.test(m)) choice = "social";
  else if (/send|card|note|keep an eye/i.test(m)) choice = has("keep") && /note|keep an eye/i.test(m) && !/remember about him only/.test(shape.options.find(([k]) => k === "keep")?.[1] || "") ? "keep" : "task";
  else if (/second option|do it/i.test(m)) choice = "follow-up";
  else if (/decide/i.test(m)) choice = "recall";
  return Promise.resolve({ answers: { "answer shape": { type: "choice", choice } } });
};

test("right answers are counted against the labels, which a re-judged case can change", () => {
  const cases = [{ id: "a", label: { "answer shape": "task" } }, { id: "b", label: { "answer shape": "keep" } }];
  const results = { a: { "answer shape": "keep" }, b: { "answer shape": "keep" } };
  assert.deepEqual(tally(cases, results), { right: 1, of: 2 });
  assert.deepEqual(tally(cases, results, { a: { "answer shape": "keep" } }), { right: 2, of: 2 });
});

test("a night: cases labelled, edits tried, the one that helps kept, one that breaks a pinned case not; his file, the Diary and his Mail told", async () => {
  const root = mkdtempSync(join(tmpdir(), "learn-night-"));
  const me = join(root, "Me");
  const sessions = join(root, "Sessions");
  const mail = join(root, "Mail");
  mkdirSync(me);
  mkdirSync(sessions);
  writeFileSync(join(me, "decisions.md"), BEFORE);
  conversation(sessions);
  const edits = [
    // breaks pinned ones the file gets right ("Make a note in my Mail…" becomes keep)
    { op: "add", decision: "answer shape", option: "keep", meaning: "He tells it something to keep: remember, a note, keep an eye", guidance: "Save it with tools.remember.", why: "remember messages" },
    // helps, breaks none
    { op: "add", decision: "answer shape", option: "keep", meaning: "Something to remember about him only, not a request to do or send something now", guidance: "Save it with tools.remember.", why: "remember messages, narrower" },
  ];
  const asked = [];
  const askModel = async (prompt, { what }) => {
    asked.push(what);
    if (what === "label decision cases") {
      const ids = [...prompt.matchAll(/^\[([0-9a-f]{12})\]/gm)].map((m) => m[1]);
      return JSON.stringify(ids.map((id, n) => ({ id, "answer shape": n === 0 ? "task" : "follow-up", why: n === 0 ? "he wanted it saved" : "carries on" })));
    }
    if (what === "propose a decision edit") return `Here: ${JSON.stringify(edits.shift())}`;
    if (what === "rejudge for a new option") return JSON.stringify([...prompt.matchAll(/^\[([0-9a-f]{12})\]/gm)].map((m) => ({ id: m[1], better: true })));
    throw new Error(what);
  };
  const told = [];
  const r = await learn({ me, sessions, mail, diary: join(root, "Diary"), askModel, decide: decider, tries: 2, deliver: (dir, m) => told.push({ dir, ...m }), appendDiary: (dir, line) => told.push({ dir, line }), now: new Date("2026-11-30T08:31:00Z") });
  assert.equal(r.cases, 2);
  assert.equal(r.pinned, 14);
  assert.equal(r.kept.length, 1, JSON.stringify(r));
  assert.match(r.kept[0], /added "keep" to "answer shape": Something to remember about him only/);
  assert.ok(r.to.right > r.from.right);
  assert.ok(existsSync(pinnedFile(sessions)), "the pinned cases are his to edit");
  const log = readFileSync(join(sessions, "notes", "decision-learning.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.map((x) => x.what), ["start", "discarded", "kept", "end"]);
  assert.match(log[1].broke.join(" "), /Make a note in my Mail/, "the first edit broke a pinned case the file got right");
  const now = readFileSync(join(me, "decisions.md"), "utf8");
  assert.deepEqual(parse(now).problems, []);
  assert.match(now, /^# Learned 2026-11-30 \(\d+ of \d+ cases right before, \d+ after\): added "keep"/m);
  assert.match(now, /^- keep: Something to remember about him only/m);
  const history = readdirSync(join(me, ".decisions-history"));
  assert.equal(history.length, 1);
  assert.equal(readFileSync(join(me, ".decisions-history", history[0]), "utf8"), BEFORE, "the file before is kept");
  assert.ok(told.some((t) => t.line?.startsWith("the decision file learned: added \"keep\"")));
  assert.ok(told.some((t) => t.subject === "What the decision file learned" && /Right before: \d+ of \d+/.test(t.body)));
  // labelled once: a second night asks for no labels
  asked.length = 0;
  edits.push({ op: "meaning", decision: "answer shape", option: "question", meaning: "A new question", why: "no change" });
  const again = await learn({ me, sessions, askModel, decide: decider, tries: 1, dry: true });
  assert.ok(!asked.includes("label decision cases"));
  assert.equal(again.kept.length, 0);
  assert.equal(readFileSync(join(me, "decisions.md"), "utf8"), now, "a dry night changes nothing");
});
