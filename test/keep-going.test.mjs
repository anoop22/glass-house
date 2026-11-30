// Carrying on after a reply (house/keep-going.mjs): keep_going's next step starts a run of its own when the
// run ends; a reply that promised more is checked by the decision model with his file's after-the-reply
// blocks, and a yes sends it back to work. A run he starts ends the chain; Stop drops what was asked for.
import { test } from "node:test";
import assert from "node:assert/strict";
import { KeepGoing, MAX_NUDGES, asked, lastWords, nudged, sentBack, whatItDid } from "../house/keep-going.mjs";
import { SEED, afterReply, forMode, parse } from "../house/decide.mjs";
import { exchangeText } from "../house/context.mjs";
import { Conversation } from "../page/conversation.js";

const blocks = afterReply(parse(SEED).decisions);
// 29 Nov, 20:11: what it said before it stopped
const PROMISE = "Yes — I’m back on X. I’ll continue the read-only review toward the 100-post goal.";

const STANDS = blocks.find((d) => d.name === "where the work stands");
const SAID = blocks.find((d) => d.name === "said and did");
const GUIDE = STANDS.guides.unfinished;
function house({ choice = "unfinished", busy = false, claim = 0.05 } = {}) {
  const h = { started: [], said: [], asked: [], busy };
  h.k = new KeepGoing({
    check: async ({ decisions, context }) => {
      h.asked.push(context);
      return Object.fromEntries(decisions.map((d) => [d.name, d.type === "noul" ? { type: "noul", noul: claim } : { type: "choice", choice, probabilities: { [choice]: 0.48 } }]));
    },
    start: (text) => (h.busy ? null : (h.started.push(text), Promise.resolve({ started: true }))),
    says: (t) => h.said.push(t),
  });
  return h;
}

test("his file asks two things after the reply, never before the run; only \"unfinished\" or a claim sends it back", () => {
  const { decisions, problems } = parse(SEED);
  assert.deepEqual(problems, []);
  assert.deepEqual(blocks.map((d) => [d.name, d.type, d.does, d.when]), [["said and did", "noul", "hint", 0.6], ["where the work stands", "choice", "hint", 0]]);
  assert.match(SAID.tell, /^Checked: its reply said it did something/);
  assert.deepEqual(STANDS.options.map(([k]) => k), ["done", "waits for him", "handed on", "unfinished"]);
  assert.match(GUIDE, /tools\.keep_going/);
  // the option picked counts, however sure (29 Nov: "unfinished" at 48% for "I'll continue the read-only review")
  assert.equal(sentBack(STANDS, { type: "choice", choice: "unfinished", probabilities: { unfinished: 0.48 } }), GUIDE);
  for (const choice of ["done", "waits for him", "handed on"]) assert.equal(sentBack(STANDS, { type: "choice", choice, probabilities: { [choice]: 0.9 } }), null);
  // a yes/no he writes works too, with its own bar
  const yn = afterReply(parse("## x\nkind: yes/no\nonly: after the reply\nasks: ?\ndoes: hint\nhint: go on\nwhen: 70%\n").decisions)[0];
  assert.equal(sentBack(yn, { type: "noul", noul: 0.8 }), "go on");
  assert.equal(sentBack(yn, { type: "noul", noul: 0.6 }), null);
  assert.ok(!forMode(decisions, { empty: true }).some((d) => d.only === "after the reply"));
  assert.ok(!forMode(decisions, { empty: false }).some((d) => d.only === "after the reply"));
  // one he writes must be a yes/no that hints
  const bad = parse("## x\nkind: choice\nonly: after the reply\nasks: ?\n- a: one\n- b: two\ndoes: show\n").problems;
  assert.match(bad.join(" "), /asked after the reply has does: hint/);
  assert.match(parse("## x\nkind: yes/no\nonly: later\nasks: ?\ndoes: show\n").problems.join(" "), /"empty start" or "after the reply"/);
});

test("keep_going: the house starts it again with its words when the run ends, and only then", async () => {
  const h = house();
  assert.match(h.k.request("Read posts 21-40 of the X feed; 20 done, notes in Desktop/x-digest.md"), /starts you again with that \(it can start 25 more/);
  assert.ok(h.k.busy(), "the wake engine waits");
  const r = await h.k.ended({ reply: "20 of 100 read; carrying on.", decisions: blocks, context: {} });
  assert.equal(r.did, "carried on");
  assert.deepEqual(h.started, [asked("Read posts 21-40 of the X feed; 20 done, notes in Desktop/x-digest.md")]);
  assert.match(h.started[0], /^\[keep going: you asked to carry on\] Read posts 21-40/);
  assert.equal(h.asked.length, 0, "asked to keep going: its reply is not checked");
  assert.ok(!h.k.busy());
  assert.throws(() => h.k.request("  "), /Say what comes next/);
});

test("another run first (his message, a wake): what it asked for waits for the end of that one", async () => {
  const h = house({ busy: true });
  h.k.request("next part");
  assert.equal((await h.k.ended({ reply: "ok", decisions: blocks, context: {} })).did, "later");
  h.busy = false;
  assert.equal((await h.k.ended({ reply: "answered him", decisions: blocks, context: {} })).did, "carried on");
  assert.deepEqual(h.started, [asked("next part")]);
});

test("a reply that left the work unfinished is sent back to work, its words quoted; twice in a row at most", async () => {
  const h = house();
  const r = await h.k.ended({ reply: PROMISE, decisions: blocks, context: { latest_message: "cool can you go back to x.com?", glass_house_reply: PROMISE } });
  assert.equal(r.did, "nudged");
  assert.equal(h.asked[0].glass_house_reply, PROMISE, "the decision model reads the reply");
  assert.ok(h.started[0].startsWith(`[keep going: the house] ${GUIDE}`));
  assert.ok(h.started[0].endsWith(`Your reply ended: "${PROMISE}"`));
  for (let i = 1; i < MAX_NUDGES; i++) await h.k.ended({ reply: PROMISE, decisions: blocks, context: {} });
  assert.equal((await h.k.ended({ reply: PROMISE, decisions: blocks, context: {} })).why, "nothing to check", "it does not nag without end");
  assert.equal(h.started.length, MAX_NUDGES);
  // his next message starts the count again
  h.k.his();
  assert.equal((await h.k.ended({ reply: PROMISE, decisions: blocks, context: {} })).did, "nudged");
});

test("no promise, no answer, Stop or deep research: nothing starts", async () => {
  const no = house({ choice: "done" });
  assert.equal((await no.k.ended({ reply: "Done: the digest is in your Mail.", decisions: blocks, context: {} })).why, "no promise");
  const down = house();
  down.k.check = async () => {
    throw new Error("no answer in time");
  };
  assert.equal((await down.k.ended({ reply: PROMISE, decisions: blocks, context: {} })).why, "not checked");
  const stop = house();
  stop.k.request("next part");
  stop.k.stopped();
  assert.equal((await stop.k.ended({ reply: PROMISE, aborted: true, decisions: blocks, context: {} })).why, "stopped");
  const deep = house();
  assert.equal((await deep.k.ended({ reply: PROMISE, research: true, decisions: blocks, context: {} })).why, "deep research follows its own clock");
  for (const x of [no, down, stop, deep]) assert.equal(x.started.length, 0);
});

test("a job that never ends stops after 25 runs of its own since his last message, and he is told", async () => {
  const h = house();
  for (let i = 0; i < 25; i++) {
    h.k.request(`part ${i + 2}`);
    await h.k.ended({ reply: "", decisions: blocks, context: {} });
  }
  assert.equal(h.started.length, 25);
  assert.match(h.k.request("part 27"), /won't start you again: you have had 25 runs/);
  assert.equal((await h.k.ended({ reply: "", decisions: blocks, context: {} })).did, "waits");
  assert.match(h.said[0], /keep going 25 times in a row/);
  h.k.his();
  h.k.request("part 27");
  assert.equal((await h.k.ended({ reply: "", decisions: blocks, context: {} })).did, "carried on");
});

// 30 Nov: it told him "I've put a research card in front of you" and he saw none. The card had been made
// (its page bug, fixed apart); but nothing could have caught a reply claiming what its run never did.
test("a reply that claims what its run didn't do is sent back, and he is told so in the chat", async () => {
  const h = house({ choice: "handed on", claim: 0.87 });
  const reply = "I've put a research card in front of you for codemode.";
  const r = await h.k.ended({ reply, decisions: blocks, context: { glass_house_reply: reply, what_it_did: whatItDid([]) } });
  assert.equal(r.did, "nudged");
  assert.equal(r.by, "said and did");
  assert.equal(h.asked[0].what_it_did, "nothing: no calls, it only replied");
  assert.ok(h.started[0].startsWith(`[keep going: the house — ${SAID.tell}] ${SAID.hint}`));
  // on the page: the house's line for him, where the run it started begins
  const c = new Conversation();
  c.messages = [
    { role: "user", content: [{ type: "text", text: "research codemode" }], timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: reply }], timestamp: 2, stopReason: "stop" },
    { role: "user", content: [{ type: "text", text: h.started[0] }], timestamp: 3 },
  ];
  assert.deepEqual(c.blocks().filter((b) => b.type === "rnote").map((b) => b.text), [SAID.tell]);
  // backed, or not sure enough: nothing
  for (const claim of [0.05, 0.55]) assert.equal((await house({ choice: "handed on", claim }).k.ended({ reply, decisions: blocks, context: {} })).why, "no promise");
});

test("what the run did, as the decision model reads it: a script's own calls, failures, the latest kept", () => {
  const did = whatItDid([
    { name: "load_context", output: "## the note\nwhere things stand" },
    { name: "ask_research", output: "The card is in front of him; his answers start the run." },
    { name: "codemode", output: "Script completed" },
    { name: "bash", isError: true, output: "execution error: Can't make id of item 1" },
    { name: "codemode", isError: true, output: "SyntaxError: Unexpected token" },
  ]);
  assert.equal(did, ["- load_context: done: ## the note where things stand", "- ask_research: done: The card is in front of him; his answers start the run.", "- bash: failed: execution error: Can't make id of item 1", "- codemode: failed: SyntaxError: Unexpected token"].join("\n"));
  const many = whatItDid(Array.from({ length: 60 }, (_, i) => ({ name: "scroll", output: `Scrolled ${i} ${"x".repeat(100)}` })));
  assert.ok(many.length <= 2600 && many.startsWith("(earlier calls left out)\n- scroll") && many.includes("Scrolled 59"));
});

test("the words a reply ended on: a sentence or two, not the whole reply", () => {
  assert.equal(lastWords("Short."), "Short.");
  const long = `${"Found a lot. ".repeat(40)}I'll continue with the next 20 posts.`;
  const w = lastWords(long);
  assert.ok(w.length <= 300 && w.endsWith("I'll continue with the next 20 posts."));
  assert.match(nudged("Carry on now.", long), /^\[keep going: the house\] Carry on now\.\n\nYour reply ended: "/);
});

test("its follow-on runs are the house's: a quiet line on the page, named so in the recent exchanges", () => {
  const c = new Conversation();
  c.messages = [
    { role: "user", content: [{ type: "text", text: "Read the first 100 posts on X" }], timestamp: 1 },
    { role: "assistant", content: [{ type: "text", text: "20 read. I'll continue." }], timestamp: 2, stopReason: "stop" },
    { role: "user", content: [{ type: "text", text: nudged("Carry on now.", "20 read. I'll continue.") }], timestamp: 3 },
    { role: "assistant", content: [{ type: "text", text: "40 read." }], timestamp: 4, stopReason: "stop" },
    { role: "user", content: [{ type: "text", text: asked("Read posts 41-60. 40 done.") }], timestamp: 5 },
    { role: "assistant", content: [{ type: "text", text: "60 read." }], timestamp: 6, stopReason: "stop" },
  ];
  const notes = c.blocks().filter((b) => b.type === "rnote").map((b) => b.text);
  assert.deepEqual(notes, ["Sent back to work: its reply said it would carry on.", "Carrying on: Read posts 41-60."]);
  assert.ok(!c.blocks().some((b) => b.type === "user" && /keep going/.test(b.text)));
  assert.match(exchangeText([{ role: "user", content: [{ type: "text", text: asked("Read posts 41-60.") }] }, { role: "assistant", content: [{ type: "text", text: "60 read." }] }]), /^The house \(carrying on\): \[keep going: you asked to carry on\]/);
});

test("a run it carried on by itself is judged against the message that began it", () => {
  const h = house();
  assert.equal(h.k.asked("Tell me what the five files are about"), "Tell me what the five files are about");
  assert.equal(h.k.asked(nudged(GUIDE, "File 1 is a recipe. I'll continue with the other four next.")), "Tell me what the five files are about");
  assert.equal(h.k.asked(asked("next part")), "Tell me what the five files are about");
  assert.equal(h.k.asked("[woke: the morning check-in]"), "[woke: the morning check-in]");
});
