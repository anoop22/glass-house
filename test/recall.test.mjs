// Fresh start with recall (house/recall.mjs, house/pi-ext/recall.ts): what a call sees, the word search,
// the index kept up to date, and the run the note writer reads. No model here: the embedder is a stub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Recall, chunksOf, lastRunText, lead, searchWords, windowed, freshSettings, writeNote, readNote } from "../house/recall.mjs";

const u = (t) => ({ role: "user", content: [{ type: "text", text: t }] });
const a = (t, calls = []) => ({ role: "assistant", content: [...(t ? [{ type: "text", text: t }] : []), ...calls.map((c, i) => ({ type: "toolCall", id: `c${i}`, name: c, arguments: { q: "x" } }))] });
const r = (name) => ({ role: "toolResult", toolName: name, toolCallId: "c0", content: [{ type: "text", text: `${name} output` }] });

test("a call sees the last two exchanges and the run now, never half a tool step", () => {
  const msgs = [u("one"), a("1"), u("two"), a("", ["bash"]), r("bash"), a("2"), u("three"), a("3"), u("four"), a("", ["read"]), r("read"), u("steer: also this"), a("", ["bash"]), r("bash")];
  const kept = windowed(msgs, 2);
  // runs start at "one", "two", "three", "four" (the steer follows a tool result, so it is part of "four")
  assert.equal(kept.length, msgs.length - 2);
  assert.equal(kept[0].role, "user");
  assert.equal(kept[0].content[0].text, "two");
  assert.equal(kept.at(-1).role, "toolResult");
  // no tool result without the call before it
  kept.forEach((m, i) => m.role === "toolResult" && assert.equal(kept[i - 1].role, "assistant"));
  // a steer after a tool result is part of the run, not a new one
  assert.equal(windowed(msgs, 3), null, "four runs and three kept before the one now: nothing to drop");
  assert.equal(windowed([u("only"), a("x")], 2), null);
});

test("the lead says what is out of view and carries the note", () => {
  const t = lead("Working on: the voice. Decided: Kokoro for voice mode.", 42);
  assert.match(t, /The 42 older messages of this conversation are not shown here/);
  assert.match(t, /recall_words .* recall_meaning/);
  assert.match(t, /Decided: Kokoro for voice mode/);
  assert.doesNotMatch(lead("", 3), /own note/);
});

test("pieces keep who said it and when; long text is split with overlap; tool output is capped", () => {
  const long = "word ".repeat(700);
  const entries = [
    { type: "message", timestamp: "2026-11-26T15:00:00Z", message: u("what was the engine?") },
    { type: "message", timestamp: "2026-11-26T15:00:05Z", message: a(long) },
    { type: "message", timestamp: "2026-11-26T15:00:06Z", message: { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "x".repeat(5000) }] } },
  ];
  const c = chunksOf("/s/2026-11-26T15-00-00-000Z_abc.jsonl", entries);
  assert.equal(c[0].who, "Anoop (or the house)");
  assert.ok(c.filter((x) => x.who === "Glass House").length >= 3);
  const tool = c.filter((x) => x.who === "a tool");
  assert.ok(tool.every((x) => x.text.length <= 1200));
  assert.ok(tool.map((x) => x.text).join("").length < 2000);
});

test("word search finds exact names and numbers, rarer words first", () => {
  const chunks = [
    { id: "1", text: "The Reddit watch found Veystrix v0.1.0, an Apple Silicon inference engine." },
    { id: "2", text: "We talked about the inference gateway on port 8800." },
    { id: "3", text: "Inference, inference, inference everywhere." },
  ];
  assert.equal(searchWords(chunks, "Veystrix")[0].id, "1");
  assert.equal(searchWords(chunks, "port 8800")[0].id, "2");
  assert.deepEqual(searchWords(chunks, "the of and"), []);
});

test("the index embeds only new messages, and meaning search ranks by the vectors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "recall-"));
  const f = join(dir, "2026-11-27T10-00-00-000Z_x.jsonl");
  writeFileSync(f, [{ type: "session" }, { type: "message", timestamp: "2026-11-27T10:00:00Z", message: u("the voice should be Kokoro") }].map((e) => JSON.stringify(e)).join("\n") + "\n");
  let embedded = 0;
  // a stub embedder: one dimension per topic word
  const embed = async (texts) => (embedded += texts.length, texts.map((t) => [/voice|kokoro|speak/i.test(t) ? 1 : 0, /engine|inference/i.test(t) ? 1 : 0, 0.01]));
  const rc = new Recall({ sessions: dir, embed });
  await rc.update();
  assert.equal(embedded, 1);
  appendFileSync(f, JSON.stringify({ type: "message", timestamp: "2026-11-27T10:01:00Z", message: a("the inference engine is Veystrix") }) + "\n");
  await rc.update();
  assert.equal(embedded, 2, "only the new message");
  const top = await rc.meaning("which engine for inference");
  assert.match(top[0].text, /Veystrix/);
  // a new Recall reads the vectors back instead of embedding again
  embedded = 0;
  const again = new Recall({ sessions: dir, embed });
  await again.update();
  assert.equal(embedded, 0);
});

test("the note writer reads the last run: his words, the tools, the reply", () => {
  const entries = [u("hi"), a("hello"), u("check my mail"), a("", ["browser"]), r("browser"), a("Two new emails.")].map((m) => ({ type: "message", message: m }));
  const t = lastRunText(entries);
  assert.match(t, /^Anoop \(or the house\): check my mail/);
  assert.match(t, /Glass House used: browser/);
  assert.match(t, /Glass House replied: Two new emails\./);
});

test("the switch is off unless it says on; the note is kept beside the conversation", () => {
  const dir = mkdtempSync(join(tmpdir(), "fresh-"));
  assert.deepEqual(freshSettings(dir), { on: false, mode: "empty", onDemand: false, exchanges: 2, rebuildAt: 40000 });
  writeNote(dir, join(dir, "2026-11-27T10-00-00-000Z_x.jsonl"), "Working on the voice.\n");
  assert.equal(readNote(dir, "2026-11-27T10-00-00-000Z_x.jsonl"), "Working on the voice.");
  writeFileSync(join(dir, "notes", "fresh.json"), JSON.stringify({ on: true }));
  assert.equal(freshSettings(dir).on, true);
});

// The window holds still (28 Nov): between rebuilds every call extends the one before exactly, so the
// model's cache keeps it; it moves only when a new run starts past the limit.
import { plan, runsSince, windowTokens } from "../house/recall.mjs";

let clock = 1795800000000;
const U = (t) => ({ role: "user", content: [{ type: "text", text: t }], timestamp: (clock += 1000) });
const A = (t) => ({ role: "assistant", content: [{ type: "text", text: t }], timestamp: (clock += 1000) });
const big = (n) => "x".repeat(n);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test("a short conversation is sent whole; a long one is cut at a run, with its lead", () => {
  const short = [U("hi"), A("hello"), U("thanks")];
  assert.equal(plan(short, null, { limit: 1000 }).kept, null);
  const long = [U("one"), A(big(4000)), U("two"), A(big(4000)), U("three"), A("3"), U("four")];
  const p = plan(long, null, { exchanges: 2, limit: 1000, note: "Working on the voice." });
  assert.ok(p.rebuilt);
  assert.equal(p.kept[0].content[0].text, "two");
  assert.match(p.lead, /The 2 older messages/);
  assert.match(p.lead, /Working on the voice/);
  assert.equal(p.state.base, long[2].timestamp);
});

test("between rebuilds each call extends the last exactly, and the lead stays the same", () => {
  const msgs = [U("one"), A(big(4000)), U("two"), A("2"), U("three"), A("3"), U("four")];
  const first = plan(msgs, null, { exchanges: 2, limit: 1000, note: "note v1" });
  // a later note does not change the lead until the next rebuild
  const calls = [first];
  let st = first.state;
  for (const next of [A("4: a tool step"), { role: "toolResult", toolName: "bash", content: [{ type: "text", text: "ok" }] }, A("4"), U("five"), A("5"), U("six")]) {
    msgs.push(next);
    const p = plan(msgs, st, { exchanges: 2, limit: 100000, note: "note v2" });
    assert.equal(p.rebuilt, false);
    assert.equal(p.lead, first.lead);
    const prev = calls.at(-1).kept;
    assert.ok(same(p.kept.slice(0, prev.length), prev), "the earlier call is a prefix of this one");
    calls.push(p);
    st = p.state;
  }
});

test("it moves only when a new run starts past the limit, never mid-run; a lost start rebuilds", () => {
  const msgs = [U("one"), A("1"), U("two"), A("2"), U("three"), A("3"), U("four")];
  const p0 = plan(msgs, { base: msgs[0].timestamp, lead: "[lead]" }, { exchanges: 2, limit: 100 });
  assert.ok(p0.rebuilt, "a run starts and the window is past the limit");
  msgs.push(A(big(2000)));
  const mid = plan(msgs, p0.state, { exchanges: 2, limit: 100 });
  assert.equal(mid.rebuilt, false, "mid-run it grows instead");
  const gone = plan(msgs.slice(2), { base: 12345, lead: "[old]" }, { exchanges: 1, limit: 100 });
  assert.ok(gone.rebuilt);
});

test("the note covers every run since it was last written; the window's size is measured from its start", () => {
  const msgs = [U("one"), A("1"), U("two"), A("2"), U("three"), A("3")];
  const entries = msgs.map((message) => ({ type: "message", message }));
  const r = runsSince(entries, msgs[0].timestamp);
  assert.match(r.text, /two[\s\S]*three/);
  assert.doesNotMatch(r.text, /Anoop \(or the house\): one/);
  assert.equal(r.until, msgs[4].timestamp);
  assert.ok(windowTokens(entries, { base: msgs[4].timestamp }) < windowTokens(entries, null));
});

test("the switch can name which of his files stay in the prompt when every message starts empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "fresh-keep-"));
  mkdirSync(join(dir, "notes"), { recursive: true });
  writeFileSync(join(dir, "notes", "fresh.json"), JSON.stringify({ on: true, keep: ["how-i-wake.md", "soul.md"] }));
  assert.deepEqual(freshSettings(dir).keep, ["how-i-wake.md", "soul.md"]);
  assert.equal(freshSettings(dir).mode, "empty");
});
