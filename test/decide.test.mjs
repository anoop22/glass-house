// The decision model on Auto (house/decide.mjs): his file is the decisions, the thinking choice offers only
// the chosen model's levels, and a decision is kept in a shape the page can show and match to its run.
import { test } from "node:test";
import assert from "node:assert/strict";
import { SEED, parse, questionsFor, decision, ask, forMode } from "../house/decide.mjs";
import { parse as parseModels, check } from "../house/models-file.mjs";
import { Conversation, withoutHint } from "../page/conversation.js";

const inkling = { provider: "mac-studio", id: "inkling-2-mini", name: "Inkling 2 Mini", reasoning: true };
const LOADS = `
## always
use: always
does: load
load: Me/soul.md, Me/about-anoop.md

## if no answer
use: if no answer
does: load
load: the note, recent 2

## needs the past
kind: yes/no
asks: Would a good reply need something said earlier?
does: load
load: recall
when: 60%

## recent talk
kind: choice
asks: How much of the recent conversation does a good reply need in view?
- recent 1: Only the last exchange
- recent 2: The last two exchanges
- recent 4: The last four
does: load

## where things stand
kind: yes/no
asks: Would a good reply need the note?
does: load
load: the note
when: 40%

## what it knows
kind: yes/no
asks: Would a good reply need what Glass House knows about him?
does: load
load: Me/what-i-know.md
when: 50%

## its lessons
kind: yes/no
asks: Could it repeat a past mistake?
does: load
load: Me/things-i-got-wrong.md
when: 50%
`;
const HINTED = SEED + `
## needs the past
kind: yes/no
asks: Would a good reply need something said earlier?
does: hint
hint: This may refer to something earlier in our talk: look it up before you answer rather than guess.
when: 60%

## fast
kind: yes/no
asks: Can it answer in one or two sentences?
does: show

## follow-up
kind: yes/no
asks: Does it only make sense with the previous reply?
does: show

## kind
kind: choice
asks: What kind of message is it?
- social: Greeting, thanks
- question: A question to answer
- task: Asks for work
does: show
`;
const noXhigh = { ...inkling, thinkingLevelMap: { xhigh: undefined } };

test("the seed file reads with no problems: thinking, and guidance per kind of reply when every message starts empty", () => {
  const { decisions, problems } = parse(SEED);
  assert.deepEqual(problems, []);
  assert.deepEqual(decisions.map((d) => d.name), ["if no answer", "the last exchanges", "thinking", "answer shape", "said and did", "where the work stands"]);
  assert.equal(decisions.find((d) => d.name === "thinking").does, "thinking");
  // in the whole-conversation chat only the thinking is asked; the guidance is for an empty start
  assert.deepEqual(forMode(decisions).map((d) => d.name), ["thinking"]);
  const q = questionsFor(forMode(decisions, { empty: true }), inkling);
  assert.deepEqual(Object.keys(q), ["thinking", "answer shape"]);
  assert.deepEqual(Object.keys(q["answer shape"].criteria), ["social", "follow-up", "recall", "task", "keep", "question"]);
  assert.doesNotMatch(q["answer shape"].criteria.social, /codemode/, "d1 is asked what it means, not given the guidance");
  const d = decision({ answers: { "answer shape": { type: "choice", choice: "social", probabilities: { social: 0.8 } } }, decisions, model: inkling });
  assert.match(d.hints[0], /^It's social\. The last exchanges are in front of you/);
  // 29 Nov, Anoop: "yes, do it" needs the exchanges before it, so they come with every message
  assert.deepEqual(d.loads, ["recent 2"]);
});

test("what a message loads: always, then what the answers asked for; with no answer, his fallback", () => {
  const { decisions } = parse(LOADS);
  const answers = {
    "recent talk": { type: "choice", choice: "recent 2", probabilities: { "recent 2": 0.7 } },
    "where things stand": { type: "noul", noul: 0.45 },
    "what it knows": { type: "noul", noul: 0.2 },
    "its lessons": { type: "noul", noul: 0.9 },
    "needs the past": { type: "noul", noul: 0.61 },
  };
  const d = decision({ answers, decisions, model: inkling, message: "what did we decide about the voice?" });
  // his files first (soul, about, lessons), then the note, the recent talk and recall: the order the cache likes
  assert.deepEqual(d.loads, ["Me/soul.md", "Me/about-anoop.md", "Me/things-i-got-wrong.md", "the note", "recent 2", "recall"]);
  const none = decision({ decisions, model: inkling, message: "hi", fallback: "no answer in time" });
  assert.deepEqual(none.loads, ["Me/soul.md", "Me/about-anoop.md", "the note", "recent 2"]);
});

test("a block that loads says what it can't load, and a choice that loads is named for what it loads", () => {
  const { decisions, problems } = parse(`
## always
use: always
does: load
load: Me/soul.md, my diary

## watches
kind: yes/no
asks: Is it about a watch?
does: load
load: Watches/Gmail.md, Watches/X.md

## wrong
kind: choice
asks: How much?
- a lot: everything
- a little: some
does: load

## never
use: sometimes
load: the note
`);
  assert.deepEqual(decisions.find((d) => d.name === "always").load, ["Me/soul.md"]);
  assert.deepEqual(decisions.find((d) => d.name === "watches").load, ["Watches/Gmail.md", "Watches/X.md"]);
  assert.ok(!decisions.some((d) => d.name === "wrong" || d.name === "never"));
  assert.match(problems.join("\n"), /always.*can't load "my diary"/);
  assert.match(problems.join("\n"), /wrong.*options named for what to load/);
  assert.match(problems.join("\n"), /never.*use should be always or if no answer/);
});

test("a decision he adds is asked; a block it can't use is said, and the rest still work", () => {
  const { decisions, problems } = parse(SEED + `
## mood
kind: choice
asks: How does Anoop seem in his latest message?
- calm: Calm or neutral
- rushed: In a hurry
- upset: Annoyed or upset

## broken
kind: maybe
asks: Something?
`);
  assert.ok(decisions.some((d) => d.name === "mood"));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /decision "broken": kind should be choice, yes\/no or score/);
  const q = questionsFor(decisions, inkling);
  assert.deepEqual(Object.keys(q.mood.criteria), ["calm", "rushed", "upset"]);
});

test("the thinking choice offers only the levels the chosen model takes", () => {
  const { decisions } = parse(SEED);
  const q = questionsFor(decisions, noXhigh);
  assert.deepEqual(Object.keys(q.thinking.criteria), ["off", "minimal", "low", "medium", "high"]);
  assert.match(q.thinking.criteria.off, /greeting, thanks/);
  assert.equal(questionsFor(parse(HINTED).decisions, inkling)["needs the past"].type, "noul");
});

test("a decision keeps d1's level, adds a hint only when sure enough, and words every answer", () => {
  const { decisions } = parse(HINTED);
  const answers = {
    thinking: { type: "choice", choice: "low", probabilities: { off: 0.1, low: 0.8, medium: 0.1 } },
    fast: { type: "noul", noul: 0.51 },
    "follow-up": { type: "noul", noul: 0.95 },
    "needs the past": { type: "noul", noul: 0.98 },
    kind: { type: "choice", choice: "question", probabilities: { question: 0.6 } },
  };
  const d = decision({ answers, decisions, ms: 208, model: inkling, message: "what was the name of that engine?" });
  assert.equal(d.level, "low");
  assert.equal(d.hints.length, 1);
  assert.match(d.words, /low thinking · thinking: low \(80%\) · fast: 51% · follow-up: 95% · needs the past: 98% \(hint added\) · kind: question \(60%\) · 208 ms/);
  assert.deepEqual(d.loads, ["recent 2"], "only the seed's last 2 exchanges, every time");
  const unsure = decision({ answers: { ...answers, "needs the past": { type: "noul", noul: 0.4 } }, decisions, model: inkling });
  assert.equal(unsure.hints.length, 0);
});

test("a level the model doesn't take is not used, and no answer keeps the level it had", () => {
  const { decisions } = parse(SEED);
  const d = decision({ answers: { thinking: { type: "choice", choice: "xhigh" } }, decisions, model: noXhigh });
  assert.equal(d.level, null);
  const none = decision({ decisions, model: inkling, fallback: "no answer in time" });
  assert.equal(none.level, null);
  assert.match(none.words, /didn't answer \(no answer in time\); it thought as before/);
});

test("all decisions go in one call, with the whole context as the state", async () => {
  // the ones asked before the run (those asked after the reply go on their own, house/keep-going.mjs)
  const decisions = forMode(parse(SEED).decisions, { empty: true });
  let sent = null;
  const fetcher = async (url, init) => {
    sent = JSON.parse(init.body);
    return { ok: true, json: async () => ({ answers: { thinking: { type: "choice", choice: "off" } } }) };
  };
  const context = { latest_message: "thanks!", started_by: "Anoop", its_thinking_levels: ["off", "low"] };
  const r = await ask({ decisions, context, model: inkling, fetcher });
  assert.deepEqual(Object.keys(sent.questions), ["thinking", "answer shape"]);
  assert.deepEqual(sent.state, context);
  assert.equal(r.answers.thinking.choice, "off");
});

test("auto is a level for the chat in his models file, and only for the chat", () => {
  const p = parseModels("chat: mac-studio/inkling-2-mini, auto\nwatch: mac-studio/inkling-2-mini, auto");
  assert.deepEqual(p.problems, []);
  const offers = { pi: [{ provider: "mac-studio", id: "inkling-2-mini", levels: ["off", "low", "medium", "high"] }] };
  assert.equal(check("chat", p.choices.chat, offers), null);
  assert.match(check("watch", p.choices.watch, offers), /auto is for the chat/);
});

test("the page finds a run's decision by its words and time, and leaves the hint out of his bubble", () => {
  const c = new Conversation();
  c.decisions = [
    { at: "2026-11-27T10:00:00.000Z", message: "thanks!", level: "off", words: "off thinking" },
    { at: "2026-11-27T12:00:00.100Z", message: "thanks!", level: "off", words: "later" },
  ];
  const msg = { role: "user", content: [{ type: "text", text: "thanks!\n\n[From the decision model: look it up.]" }], timestamp: Date.parse("2026-11-27T12:00:00.400Z") };
  assert.equal(c.decisionFor(msg).words, "later");
  assert.equal(withoutHint(msg.content[0].text), "thanks!");
});

test("a hint can be given every time, without asking: his own way to have it curate its context first", () => {
  const { decisions, problems } = parse(SEED + `
## curate first
use: always
does: hint
hint: Before you reply, load what this message needs in one codemode step.
`);
  assert.deepEqual(problems, []);
  assert.ok(!("curate first" in questionsFor(decisions, inkling)));
  assert.deepEqual(decision({ answers: {}, decisions, model: inkling }).hints, ["Before you reply, load what this message needs in one codemode step."]);
  const none = decision({ decisions, model: inkling, fallback: "no answer in time" });
  assert.ok(none.hints.includes("Before you reply, load what this message needs in one codemode step."), "given even when no answer comes");
  assert.ok(none.hints.some((h) => /^Before you reply, load what this message needs in one codemode step: tools\.load_context/.test(h)), "and the seed's guidance for no answer");
});

test("a choice can carry guidance per option: the one picked is given to Glass House, the rest are not", () => {
  const { decisions, problems } = parse(`
## answer shape
kind: choice
asks: What kind of reply does the latest message need?
- social: Thanks or a greeting => It's social: load the last 2 exchanges, then acknowledge briefly.
- recall: Asks about earlier talk => Search for it with recall_meaning and recall_words together.
- question: A new question
does: hint

## no guidance
kind: choice
asks: Which?
- a: one
- b: two
does: hint
`);
  assert.match(problems.join("\n"), /no guidance.*guidance after "=>"/);
  const shape = decisions.find((d) => d.name === "answer shape");
  // d1 is asked only what each option means, not the guidance
  assert.deepEqual(questionsFor(decisions, inkling)["answer shape"].criteria, { social: "Thanks or a greeting", recall: "Asks about earlier talk", question: "A new question" });
  const pick = (choice) => decision({ answers: { "answer shape": { type: "choice", choice, probabilities: { [choice]: 0.6 } } }, decisions, model: inkling });
  assert.deepEqual(pick("social").hints, ["It's social: load the last 2 exchanges, then acknowledge briefly."]);
  assert.match(pick("social").words, /answer shape: social \(60%\) \(hint added\)/);
  assert.deepEqual(pick("question").hints, [], "an option without guidance gives none");
  assert.ok(shape);
});
