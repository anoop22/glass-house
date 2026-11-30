// Every message starts empty (house/context.mjs): what can be loaded, in what order, and what the message
// is sent with; and the view of a run a model call gets (house/recall.mjs emptyView).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESEARCH_LEAD, available, blockText, exchangeText, loadAll, ordered, researchBlock, researchSkill, specOf } from "../house/context.mjs";
import { emptyStartOn, emptyView, readLoads, runNow, startsRun, writeLoad, writeNote } from "../house/recall.mjs";

const u = (t, timestamp) => ({ role: "user", content: [{ type: "text", text: t }], ...(timestamp ? { timestamp } : {}) });
const a = (t) => ({ role: "assistant", content: [{ type: "text", text: t }] });
const call = (name) => ({ role: "assistant", content: [{ type: "toolCall", id: "c1", name, arguments: {} }] });
const result = (name) => ({ role: "toolResult", toolName: name, toolCallId: "c1", content: [{ type: "text", text: `${name} said ok` }] });

test("names: his files, the note, recent N (capped at 8) and recall; anything else is not a name", () => {
  assert.equal(specOf("Me/soul.md").name, "Me/soul.md");
  assert.equal(specOf("watches/Gmail.md").name, "Watches/Gmail.md");
  assert.equal(specOf("the note").kind, "note");
  assert.equal(specOf("recent 20").name, "recent 8");
  assert.equal(specOf("recall").kind, "recall");
  assert.equal(specOf("../secrets.md"), null);
  assert.equal(specOf("Me/../x.md"), null);
  assert.equal(specOf("my diary"), null);
});

test("the order is the one the cache likes: his files (soul first), watches, the note, recent, recall", () => {
  const o = ordered(["recall", "recent 2", "Me/what-i-know.md", "the note", "Watches/X.md", "Me/soul.md", "recent 4", "Me/soul.md", "none"]);
  assert.deepEqual(o.map((s) => s.name), ["Me/soul.md", "Me/what-i-know.md", "Watches/X.md", "the note", "recent 4", "recall"]);
});

test("a message starts with what was named, loaded from disk, the session and recall", async () => {
  const root = mkdtempSync(join(tmpdir(), "context-"));
  const me = join(root, "Me");
  const watches = join(root, "Watches");
  const sessions = join(root, "Sessions");
  mkdirSync(me);
  mkdirSync(watches);
  mkdirSync(sessions);
  writeFileSync(join(me, "soul.md"), "I am Glass House.");
  writeFileSync(join(me, "about-anoop.md"), "Anoop lives in Lisbon.");
  writeFileSync(join(watches, "Gmail.md"), "Look for mail from the bank.");
  const file = join(sessions, "2026-11-28T10-00-00-000Z_x.jsonl");
  writeNote(sessions, file, "Working on: the voice. Decided: Kokoro.");
  const entries = [u("one"), a("reply one"), u("two"), call("bash"), result("bash"), a("reply two"), u("three"), a("reply three")].map((message) => ({ type: "message", message }));
  const recall = { meaning: async () => [{ id: "p1", at: "2026-11-27T10:00:00Z", who: "Glass House", file: "2026-11-27T09-00", text: "The engine was Veystrix." }], words: () => [{ id: "p1" }, { id: "p2", at: null, who: "Anoop", file: "2026-11-26T09-00", text: "Veystrix again" }] };
  const parts = await loadAll(["recall", "recent 2", "the note", "Me/about-anoop.md", "Me/soul.md", "Me/missing.md"], { me, watches, sessions, file, entries, message: "which engine?", recall });
  assert.deepEqual(parts.map((p) => p.name), ["Me/soul.md", "Me/about-anoop.md", "the note", "recent 2", "recall"]);
  const recent = parts.find((p) => p.name === "recent 2").text;
  assert.match(recent, /two[\s\S]*You used: bash[\s\S]*reply two[\s\S]*three[\s\S]*reply three/);
  assert.doesNotMatch(recent, /: one\n/);
  assert.match(parts.find((p) => p.name === "recall").text, /1\. .*Veystrix\.\n2\. .*Veystrix again/);
  const block = blockText(parts, 8, "# How I wake\nEvery message, I wake with no memory.");
  assert.match(block, /^# How I wake\nEvery message, I wake with no memory\.\n\n\[The 8 earlier messages/, "how it wakes is read first");
  assert.match(block, /## Me\/soul.md\nI am Glass House\./);
  assert.deepEqual(available({ me, watches }), ["Me/soul.md", "Me/about-anoop.md", "Watches/Gmail.md", "the library", "the models", "the team", "the skills", "the note", "recent N (1 to 8)", "recall"]);
  assert.match(blockText([], 0), /^\[This conversation has no earlier messages\. Only what was loaded/);
});

test("a model call sees the run now led by what was loaded; another run's load is not used", () => {
  const at = Date.parse("2026-11-28T10:00:00Z");
  const msgs = [u("old", at - 600000), a("old reply"), u("what did we decide?", at + 1000), call("recall_words"), result("recall_words"), u("steer: also the date", at + 5000), call("bash"), result("bash")];
  const load = { for: "what did we decide?", at: new Date(at).toISOString(), block: "[Every message starts empty...]\n\n## Me/soul.md\nI am Glass House." };
  const v = emptyView(msgs, load);
  assert.equal(v.length, 6, "from the run's first message: the steer is part of the run");
  assert.equal(v[0].content[0].text, load.block);
  assert.equal(v[0].content[1].text, "what did we decide?");
  assert.equal(v.at(-1).role, "toolResult");
  // within a run, each call extends the one before (the cache keeps the run)
  const fewer = emptyView(msgs.slice(0, 5), load);
  assert.deepEqual(v.slice(0, fewer.length), fewer);
  assert.equal(emptyView(msgs, { ...load, for: "something else" }), null);
  assert.equal(emptyView([u("thanks", at + 600000)], { ...load, for: "thanks" }), null, "the same words much later are a new run");
  assert.equal(emptyView(msgs, null), null);
});

test("a run that ended on a tool's result is over: the next message starts its own run, a message sent while it worked joins it", () => {
  const at = Date.parse("2026-11-29T03:40:33Z");
  const research = u("[deep research: deep, 30 minutes] online live leadership coaching", at);
  const report = { ...result("research_report"), timestamp: at + 831000 };
  const thanks = u("Thanks!\n\n[From the decision model: It's social.]", at + 1048000);
  const msgs = [u("old", at - 600000), a("old reply"), research, call("read"), { ...result("read"), timestamp: at + 600000 }, call("research_report"), report, thanks];
  const loads = [
    { for: thanks.content[0].text, at: new Date(at + 1048000).toISOString(), block: "the thanks block" },
    { for: research.content[0].text, at: new Date(at).toISOString(), block: "the research block" },
  ];
  // 29 Nov: "Thanks!" came 217 s after the report and was taken as part of the research run (98K tokens)
  const v = emptyView(msgs, loads);
  assert.equal(v.length, 1, "only the message now");
  assert.equal(v[0].content[0].text, "the thanks block");
  assert.equal(runNow(msgs, []).start, msgs.length - 1, "without its load too: 217 s after a result is a new run");
  // a message he added while a tool ran: timed when he sent it, before the tool's result
  const steer = u("also check the price", at + 829000);
  const during = [...msgs.slice(0, -1), steer, call("bash"), { ...result("bash"), timestamp: at + 840000 }];
  assert.equal(runNow(during, loads).start, 2, "it joins the research run");
  assert.ok(!startsRun(during, during.indexOf(steer)));
});

test("a run keeps its own load when the next message is decided while it runs, and without one it still starts empty", () => {
  const root = mkdtempSync(join(tmpdir(), "context-loads-"));
  const at = Date.parse("2026-11-29T02:40:21Z");
  const wake = "[woke: Anoop arrived on the phone after 44 minutes away]";
  const msgs = [u("old", at - 600000), a("old reply"), u(wake, at + 10), call("codemode"), result("codemode")];
  // 29 Nov: the wake's load, then his "Thanks!" decided a moment later, while the wake ran on
  writeLoad(root, { for: wake, at: new Date(at).toISOString(), block: "the wake's block" });
  writeLoad(root, { for: "Thanks!", at: new Date(at + 230).toISOString(), block: "the thanks block" });
  assert.equal(readLoads(root).length, 2);
  assert.equal(emptyView(msgs, readLoads(root))[0].content[0].text, "the wake's block", "the run finds its own load, not the newest");
  for (let i = 0; i < 10; i++) writeLoad(root, { for: `m${i}`, at: new Date(at).toISOString(), block: "b" });
  assert.equal(readLoads(root).length, 6, "only the last few are kept");
  // with no load of its own: the bare start (how it wakes and the head line), never the whole conversation
  const bare = emptyView(msgs, [], { fallback: (older) => `[${older} earlier]` });
  assert.equal(bare.length, 3);
  assert.equal(bare[0].content[0].text, "[2 earlier]");
  assert.equal(emptyView(msgs, []), null, "without a fallback the caller decides");
  // a load file written before 29 Nov (one load, not a list) still reads
  writeFileSync(join(root, "notes", "load-now.json"), JSON.stringify({ for: wake, at: new Date(at).toISOString(), block: "old shape" }));
  assert.equal(emptyView(msgs, readLoads(root))[0].content[0].text, "old shape");
});

test("the Library and his model choices are loaded by name, out of the prompt; the prompt leaves them out when it starts empty", async () => {
  const root = mkdtempSync(join(tmpdir(), "context-lib-"));
  const library = join(root, "Library");
  mkdirSync(join(library, "Links"), { recursive: true });
  writeFileSync(join(library, "Links", "2026-11-27-a.md"), "site: x.com\nread: yes\n\nA post.");
  writeFileSync(join(library, "Links", "2026-11-28-b.md"), "site: youtube.com\nread: not yet\n\nA video.");
  const models = join(root, "models.resolved.json");
  writeFileSync(models, JSON.stringify({ jobs: { chat: { model: "mac-studio/inkling-2-mini", thinking: "auto" } }, notes: ["Inkling is local"] }));
  const parts = await loadAll(["the models", "the library"], { library, models, entries: [] });
  assert.deepEqual(parts.map((p) => p.name), ["the library", "the models"]);
  assert.doesNotMatch(parts[0].text, /^#/, "one heading: the part's own");
  assert.match(parts[0].text, /2 links he saved \(x\.com 1, youtube\.com 1\), newest 2026-11-28; 1 read/);
  assert.match(parts[1].text, /- chat: mac-studio\/inkling-2-mini, auto[\s\S]*- Inkling is local/);
  const sessions = join(root, "Sessions");
  mkdirSync(join(sessions, "notes"), { recursive: true });
  assert.equal(emptyStartOn(sessions), false);
  writeFileSync(join(sessions, "notes", "fresh.json"), JSON.stringify({ on: true }));
  assert.equal(emptyStartOn(sessions), true);
  writeFileSync(join(sessions, "notes", "fresh.json"), JSON.stringify({ on: true, mode: "window" }));
  assert.equal(emptyStartOn(sessions), false);
});

const think = (thinking, ...rest) => ({ role: "assistant", content: [{ type: "thinking", thinking, thinkingSignature: "reasoning_content" }, ...rest] });

test("an exchange shows its thinking with his words in between, in order; a long run keeps its latest thinking", async () => {
  // 29 Nov: its thinking listed "Possibilities: 1. ... 2. ...", he answered "its 1." while it worked
  const at = Date.parse("2026-11-29T19:02:00Z");
  const run = [
    u("research is you! it meant you\n\n[From the decision model: It's a follow-up.]", at),
    think("Possibilities: 1. He wants me to do the research myself now. 2. He is confused about who does research.", { type: "toolCall", id: "c1", name: "codemode", arguments: { code: "tools.load_context({name: 'Me/soul.md'})" } }),
    { ...result("codemode"), timestamp: at + 20000 },
    u("its 1.", at + 18000),
    think("He picked 1: I do the research myself."),
    a("Doing it myself now."),
  ];
  const t = exchangeText(run);
  assert.equal(t.split("\n")[0], "Anoop: research is you! it meant you", "his words, without the house's hint");
  assert.match(t, /You thought: Possibilities: 1\.[\s\S]*You used: codemode[\s\S]*Anoop, while you worked: its 1\.[\s\S]*You thought: He picked 1[\s\S]*You replied: Doing it myself now\.$/);
  // a run that thought far more than is kept: the end of its thinking stays, the start goes
  const long = exchangeText([u("go", at), think(`early ${"a".repeat(1000)}`), think(`mid ${"b".repeat(2500)}`), think(`late ${"c".repeat(1000)} the decision`), a("done")]);
  assert.match(long, /^Anoop: go\n\(your earlier thinking in this exchange left out\)\nYou thought: …b+\nYou thought: late c+ the decision\nYou replied: done$/);
  assert.doesNotMatch(long, /early|mid/);
  const cut = exchangeText([u("go", at), think(`start ${"c".repeat(4000)} the end`), a("done")]);
  assert.match(cut, /You thought: …c+ the end/);
  assert.ok(cut.length < 3200);
  // the recent exchanges carry it, and say he sees its thinking
  const entries = [u("before", at - 60000), a("ok"), ...run].map((message) => ({ type: "message", message }));
  const [p] = await loadAll(["recent 2"], { entries });
  assert.match(p.title, /^The last 2 exchanges, with what you thought as you worked \(Anoop sees your thinking/);
  assert.match(p.text, /^Anoop: before\nYou replied: ok\n\nAnoop: research is you/);
});

test("a deep research run in the recent exchanges is its question and its last reply, not its thinking or steps; a wake says it was the house", () => {
  const at = Date.parse("2026-11-29T19:00:56Z");
  const r = exchangeText([
    u("[deep research: deep, 30 minutes] For a small family in Springfield, which services empty an apartment?\n\nResearch this with your deep-research skill.", at),
    think("The house will do the research, not me?"),
    call("codemode"),
    { ...result("codemode"), timestamp: at + 1000 },
    u("[deep research: the house] Stop searching and write the report", at + 1500000),
    u("focus on shipping to Portugal", at + 1500500),
    a("The report is in your Mail."),
  ]);
  assert.equal(r, "The house (deep research): [deep research: deep, 30 minutes] For a small family in Springfield, which services empty an apartment?\nAnoop, while you worked: focus on shipping to Portugal\nYou replied: The report is in your Mail.");
  assert.match(exchangeText([u("[woke: Anoop arrived on the Mac]"), a("Welcome back.")]), /^The house \(you woke\): \[woke:/);
});

test("a deep research run starts with its own block: the lead, its method from its skill, and its brief when it is sent back to work", () => {
  const root = mkdtempSync(join(tmpdir(), "context-research-"));
  const skills = join(root, "how-to");
  mkdirSync(join(skills, "deep-research"), { recursive: true });
  writeFileSync(join(skills, "deep-research", "SKILL.md"), "---\nname: deep-research\ndescription: How I research\nsource: me, 2026-11-23\n---\n\n# Deep research\n\nPlan the angles first.");
  assert.equal(researchSkill(skills), "# Deep research\n\nPlan the angles first.");
  assert.equal(researchSkill(join(root, "none")), "");
  const first = researchBlock({ skill: researchSkill(skills) });
  assert.ok(first.startsWith(RESEARCH_LEAD));
  assert.match(first, /## Your method: the deep-research skill[^\n]*\n# Deep research\n\nPlan the angles first\.$/);
  assert.doesNotMatch(first, /research you are doing/, "the first message is the brief itself");
  const again = researchBlock({ brief: "[deep research: deep, 30 minutes] Which movers ship to Portugal?", skill: "Plan." });
  assert.match(again, /## The research you are doing, as the house first gave it\n\[deep research: deep, 30 minutes\] Which movers ship to Portugal\?$/);
  assert.doesNotMatch(again, /exchanges|the note|decision model/);
});
