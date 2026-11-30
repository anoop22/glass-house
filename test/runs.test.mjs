// Stage 21: a run's time, tool calls and models, from pi's records alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Conversation, runFacts, runSpans, spoken } from "../page/conversation.js";
import { longestRunsNow } from "../house/runs.mjs";

const T = (s) => new Date(Date.parse("2026-11-24T10:00:00Z") + s * 1000).toISOString();
const user = (text, s) => ({ role: "user", content: [{ type: "text", text }], at: T(s) });
const call = (id, name, s, model = "deepseek/v4") => ({ role: "assistant", provider: "openrouter", model, content: [{ type: "toolCall", id, name, arguments: {} }], stopReason: "toolUse", at: T(s) });
const result = (id, s, details) => ({ role: "toolResult", toolCallId: id, toolName: "x", content: [{ type: "text", text: "ok" }], details, at: T(s) });
const reply = (text, s, model = "deepseek/v4") => ({ role: "assistant", provider: "openrouter", model, content: [{ type: "text", text }], stopReason: "stop", at: T(s) });

test("a run is timed from his message to its last record; a steer stays in the run", () => {
  const msgs = [user("first", 0), call("c1", "bash", 2), result("c1", 3), user("also this", 4), reply("done", 9), user("second", 20), reply("ok", 23)];
  const spans = runSpans(msgs);
  assert.equal(spans.length, 2);
  assert.equal(spans[0].ms, 9000);
  assert.equal(spans[1].ms, 3000);
});

test("a run still going, or drawn only from live events, has no time yet", () => {
  assert.equal(runSpans([user("go", 0), call("c1", "bash", 2)])[0].ms, null);
  const live = { role: "assistant", content: [{ type: "text", text: "x" }], stopReason: "stop", timestamp: Date.parse(T(5)) };
  assert.equal(runSpans([user("go", 0), live])[0].ms, null);
});

test("the house's own word in a deep research run carries on his run", () => {
  const msgs = [user("[deep research: deep, 15] what is X", 0), reply("noted", 5), user("[deep research: the house] The time is up.", 10), reply("report", 30)];
  const spans = runSpans(msgs);
  assert.equal(spans.length, 1);
  assert.equal(spans[0].ms, 30000);
  assert.equal(runFacts(msgs, spans[0]).asked, "what is X");
});

test("tool calls count pi's own, a script's inner calls and each specialist's; models are named once", () => {
  const spec = { harness: "claude-code", model: "claude-sonnet-5-5+claude-haiku-5-5", items: [{ k: "tool" }, { k: "text" }, { k: "tool" }] };
  const msgs = [user("make it", 0), call("c1", "codemode", 1), result("c1", 2), call("c2", "hand_over", 3, "glm/5"), result("c2", 8, { specialist: spec }), reply("made", 9)];
  const inner = [{ id: "c1/1", parent: "c1" }, { id: "c1/2", parent: "c1", specialist: { model: "gpt-6.2-sol", items: [{ k: "tool" }] } }, { id: "zz/1", parent: "zz" }];
  const f = runFacts(msgs, runSpans(msgs)[0], inner);
  assert.equal(f.calls, 2 + 2 + 2 + 1);
  assert.deepEqual(f.models.sort(), ["claude-haiku-5-5", "claude-sonnet-5-5", "deepseek/v4", "glm/5", "gpt-6.2-sol"]);
});

test("an answer the house wrote for him reads as his words; a woke run is marked", () => {
  const a = [user("[picked - choice: yes, what: add the line]", 0), reply("ok", 2)];
  assert.equal(runFacts(a, runSpans(a)[0]).asked, "picked: choice: yes, what: add the line");
  const w = [user("[woke: 8:00 morning check-in] details", 0), reply("ok", 2)];
  assert.equal(runFacts(w, runSpans(w)[0]).woke, true);
});

test("the chat puts the time it took under each finished run", () => {
  const c = new Conversation();
  c.messages.push(user("first", 0), reply("one", 65), user("second", 70));
  const took = c.blocks().filter((b) => b.type === "took");
  assert.equal(took.length, 1);
  assert.equal(spoken(took[0].ms), "1 min 5 s");
  assert.equal(spoken(3 * 3600e3 + 120e3), "3 h 2 min");
});

test("the longest runs across conversations, his only, longest first", () => {
  const dir = mkdtempSync(join(tmpdir(), "runs-"));
  const line = (e) => JSON.stringify(e);
  const file = (name, msgs) => {
    const lines = [line({ type: "session", id: name, timestamp: T(0) })];
    let parent = null;
    msgs.forEach((m, i) => {
      const id = `${name}-${i}`;
      const { at, ...message } = m;
      lines.push(line({ type: "message", id, parentId: parent, timestamp: at, message }));
      parent = id;
    });
    writeFileSync(join(dir, `${name}.jsonl`), lines.join("\n") + "\n");
  };
  file("a", [user("short", 0), reply("x", 2), user("long one", 3), call("c1", "bash", 4), result("c1", 40), reply("y", 50)]);
  file("b", [user("[woke: 8:00 morning check-in]", 0), reply("z", 59)]);
  mkdirSync(join(dir, "inner"));
  const { runs } = longestRunsNow(dir, { n: 5 });
  assert.deepEqual(runs.map((r) => [r.asked, r.ms, r.calls]), [["long one", 47000, 1], ["short", 2000, 0]]);
});
