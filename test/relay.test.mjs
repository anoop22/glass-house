import { test } from "node:test";
import assert from "node:assert/strict";
import { CUT, Relay, historyBefore, innerFor, keep, slim, windowed } from "../house/relay.mjs";
import { Conversation } from "../page/conversation.js";
import { piEvents, NEEDS_RECORDING } from "./helpers.mjs";

// A fake page: keeps the snapshot it was sent and every message after it.
const page = () => {
  const p = { got: [], send: (m) => p.got.push(structuredClone(m)) };
  return p;
};

// What a page draws from a run's events, and what its messages say.
const conv = (evs) => {
  const c = new Conversation();
  evs.forEach((e) => c.apply(e));
  return c;
};
const essence = (c) => c.messages.map((m) => JSON.stringify({ role: m.role, content: m.content, toolCallId: m.toolCallId, stopReason: m.stopReason }));

// Feed the recorded PI-4 stream (thinking, a bash call with a steer, a second prompt that was
// aborted) through the relay. Page A is there from the start; page B joins at every point in turn.
const events = piEvents("rpc-stream.jsonl");
const firstRun = events.slice(0, events.findIndex((e) => e.type === "agent_settled") + 1);

test("a page that joins mid-run draws the same conversation as one there from the start", () => {
  for (let joinAt = 1; joinAt < firstRun.length; joinAt++) {
    const relay = new Relay();
    const a = page();
    relay.join(a, { kind: "snapshot", run: null });
    let b = null;
    firstRun.forEach((ev, i) => {
      if (i === joinAt) {
        b = page();
        relay.join(b, { kind: "snapshot", run: { events: structuredClone(relay.run.events) } });
      }
      relay.event(ev);
    });
    const aEvents = a.got.filter((m) => m.kind === "pi").map((m) => m.ev);
    const bEvents = [...b.got[0].run.events, ...b.got.filter((m) => m.kind === "pi").map((m) => m.ev)];
    assert.deepEqual(essence(conv(bEvents)), essence(conv(aEvents)), `join at ${joinAt}`);
    assert.deepEqual(conv(bEvents).blocks(), conv(aEvents).blocks(), `join at ${joinAt}`);
  }
});

test("the run's events are kept from agent_start, fewer of them, and dropped when the run ends", { skip: NEEDS_RECORDING }, () => {
  const relay = new Relay();
  for (const ev of firstRun) relay.event(ev);
  assert.equal(relay.run.events[0].type, "agent_start");
  assert.ok(relay.run.events.length < firstRun.length, `${relay.run.events.length} of ${firstRun.length}`);
  assert.ok(!relay.run.events.some((e) => ["turn_end", "turn_start", "agent_end"].includes(e.type)), "nothing is drawn from turn and run ends");
  // the house's own readers find the whole reply at the run's end (house/server.mjs agent_settled)
  const said = [...relay.run.events].reverse().find((e) => e.type === "message_end" && e.message?.role === "assistant");
  assert.deepEqual(said, [...firstRun].reverse().find((e) => e.type === "message_end" && e.message?.role === "assistant"));
  relay.endRun();
  assert.equal(relay.run, null);
});

// A long run as pi streams one: thousands of pieces of thinking, tools with long outputs and pictures.
function longRun() {
  const out = [{ type: "agent_start" }, { type: "house_prompt", text: "look into it" }, { type: "message_start", message: { role: "user", content: [{ type: "text", text: "look into it" }] } }, { type: "message_end", message: { role: "user", content: [{ type: "text", text: "look into it" }] } }];
  for (let s = 0; s < 6; s++) {
    const id = `call${s}`;
    let thought = "";
    out.push({ type: "turn_start" }, { type: "message_start", message: { role: "assistant", content: [] } });
    out.push({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    for (let k = 0; k < 400; k++) {
      thought += `w${k} `;
      out.push({ type: "message_update", usage: { input: k, output: k }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: `w${k} ` } });
    }
    out.push({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: thought } });
    const call = { type: "toolCall", id, name: s % 2 ? "look" : "bash", arguments: { command: `step ${s}` } };
    out.push({ type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id, toolName: call.name } });
    out.push({ type: "message_update", assistantMessageEvent: { type: "toolcall_delta", contentIndex: 1, delta: '{"command":' } });
    out.push({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", contentIndex: 1, toolCall: call } });
    const am = { role: "assistant", content: [{ type: "thinking", thinking: thought }, call], stopReason: "toolUse", usage: { input: 9, output: 9 } };
    out.push({ type: "message_end", message: am });
    out.push({ type: "tool_execution_start", toolCallId: id, toolName: call.name, args: call.arguments });
    for (let u = 0; u < 20; u++) out.push({ type: "tool_execution_update", toolCallId: id, toolName: call.name, partialResult: { content: [{ type: "text", text: `line\n`.repeat(u * 50) }] } });
    const content = [{ type: "text", text: `out ${s}\n`.repeat(2000) }, ...(s % 2 ? [{ type: "image", mimeType: "image/png", data: "P".repeat(80000) }] : [])];
    const result = { content, details: { calls: Array(50).fill({ big: "x".repeat(100) }) }, structuredContent: { data: "P".repeat(80000) } };
    out.push({ type: "tool_execution_end", toolCallId: id, toolName: call.name, result, isError: false, durationMs: 40 });
    const tr = { role: "toolResult", toolCallId: id, toolName: call.name, content, details: result.details, isError: false };
    out.push({ type: "message_start", message: tr }, { type: "message_end", message: tr });
    out.push({ type: "turn_end", message: am, toolResults: [tr] });
  }
  return out;
}

test("a long run is kept small, and a page joining draws it as one there from the start", () => {
  const run = longRun();
  const relay = new Relay();
  for (const ev of run) relay.event(ev);
  const raw = JSON.stringify(run).length;
  const kept = JSON.stringify(relay.run.events).length;
  assert.ok(kept < raw / 10, `kept ${kept} of ${raw} bytes`);
  // every piece of a thought in a row is one event; the pieces of a finished message are gone
  assert.ok(relay.run.events.length < 60, `${relay.run.events.length} events`);
  const a = conv(run);
  const b = conv(relay.run.events);
  // the conversation is the same, but for long outputs, cut (and asked for whole when opened)
  assert.equal(b.messages.length, a.messages.length);
  b.messages.forEach((m, i) => {
    const w = a.messages[i];
    assert.equal(m.role, w.role);
    if (m.role === "toolResult") {
      assert.ok(m.cut, "its long output is marked cut");
      assert.equal(m.content[0].text, w.content[0].text.slice(0, CUT) + "…");
      // a picture by address (GET /api/picture?run=), not inline
      if (w.content[1]) assert.match(m.content[1].src, /^\/api\/picture\?run=r\d+$/);
    } else assert.deepEqual(m.content, w.content);
  });
  // the pictures are kept for the address
  const src = b.messages.find((m) => m.content?.[1]?.src).content[1].src;
  assert.equal(relay.pictures.get(src.split("=")[1]).data.length, 80000);
  const steps = b.blocks().filter((x) => x.type === "step");
  assert.deepEqual(steps.map((s) => s.need), steps.map((s) => [`call:${s.id}`]));
  assert.deepEqual(steps.map((s) => s.status), a.blocks().filter((x) => x.type === "step").map((s) => s.status));
});

test("mid-thought, a page joining has the thought so far", () => {
  const run = longRun();
  const at = run.findIndex((e) => e.assistantMessageEvent?.type === "thinking_delta") + 250;
  const relay = new Relay();
  for (const ev of run.slice(0, at)) relay.event(ev);
  const joined = conv(structuredClone(relay.run.events));
  const there = conv(run.slice(0, at));
  assert.equal(joined.lastOf("assistant").content[0].thinking, there.lastOf("assistant").content[0].thinking);
  assert.ok(relay.run.events.filter((e) => e.type === "message_update").length <= 2);
});

test("history in a snapshot stops where the live run began", () => {
  const t0 = Date.parse("2026-11-22T10:00:00Z");
  const entries = [
    { type: "message", id: "a", timestamp: "2026-11-22T09:59:59.000Z", message: { role: "user", content: "old" } },
    { type: "model_change", id: "b", timestamp: "2026-11-22T09:59:59.500Z" },
    { type: "message", id: "c", timestamp: "2026-11-22T10:00:00.100Z", message: { role: "user", content: "new" } },
  ];
  assert.deepEqual(historyBefore(entries, { startedAt: t0 }).map((m) => m.entryId), ["a"]);
  assert.deepEqual(historyBefore(entries, null).map((m) => m.entryId), ["a", "c"]);
});

// ---------------------------------------------------------------- the history's latest part
// A conversation of many requests, each his message, thinking, a tool call with a long output, a reply.
function history(requests) {
  const out = [{ role: "system", content: "x".repeat(5000), entryId: "sys", at: "2026-11-24T00:00:00Z" }];
  for (let r = 0; r < requests; r++) {
    const at = new Date(Date.parse("2026-11-24T01:00:00Z") + r * 60000).toISOString();
    out.push({ role: "user", content: [{ type: "text", text: `question ${r} `.repeat(30) }], entryId: `u${r}`, at });
    out.push({ role: "assistant", content: [{ type: "thinking", thinking: `thinking ${r} `.repeat(400) }, { type: "toolCall", id: `c${r}`, name: "codemode", arguments: { code: `// step ${r}\n` + "x();\n".repeat(1000) } }], stopReason: "toolUse", usage: { input: 1 }, responseId: "r", entryId: `a${r}`, at });
    out.push({ role: "toolResult", toolCallId: `c${r}`, toolName: "codemode", content: [{ type: "text", text: `result ${r}\n`.repeat(900) }], details: { calls: [{ big: "y".repeat(3000) }] }, isError: false, entryId: `t${r}`, at });
    out.push({ role: "assistant", content: [{ type: "text", text: `The answer to ${r}, in full. `.repeat(200) }], stopReason: "stop", entryId: `b${r}`, at });
  }
  return out;
}

test("a snapshot carries the latest part of the history, from the start of a request", () => {
  const all = history(400);
  const notes = [{ at: 5, text: "early" }, { at: all.length - 4, text: "late" }, { at: all.length, text: "at the end" }];
  const w = windowed(all, notes);
  assert.ok(w.from > 0 && w.from < all.length);
  assert.equal(w.messages[0].role, "user", "it begins with his message");
  assert.ok(JSON.stringify(w.messages).length < 900000, `${JSON.stringify(w.messages).length} bytes`);
  assert.ok(JSON.stringify(all).length > 10 * JSON.stringify(w.messages).length);
  // numbered by their place in the whole history
  assert.deepEqual(w.messages.map((m) => m.n), w.messages.map((_, i) => w.from + i));
  // the notes in this part, placed in it
  assert.deepEqual(w.notes.map((n) => [n.text, n.at]), [["late", all.length - 4 - w.from], ["at the end", all.length - w.from]]);
  // short enough already: all of it
  assert.equal(windowed(history(3)).from, 0);
});

test("long texts in closed folds are cut and marked; his words and its replies are whole", () => {
  const [sys, u, a, t, b] = history(1).map((m, n) => slim({ ...m, n }));
  assert.deepEqual(Object.keys(sys).sort(), ["at", "entryId", "n", "role"]);
  assert.equal(u.content[0].text, `question 0 `.repeat(30));
  assert.equal(b.content[0].text, `The answer to 0, in full. `.repeat(200));
  assert.ok(!u.cut && !b.cut);
  assert.ok(a.cut && t.cut);
  assert.equal(a.content[0].thinking.length, CUT + 1);
  assert.ok(a.content[1].arguments.code.startsWith("// step 0\n"), "a step's line (its first) is kept");
  assert.equal(a.usage, undefined, "what the page does not read is left out");
  assert.equal(t.content[0].text.length, CUT + 1);
  assert.deepEqual(t.details, {}, "a tool's details the page does not draw are left out");
});

test("the page joins the part before onto the latest part and draws the whole conversation", () => {
  const all = history(400);
  const whole = windowed(all, [], { bytes: Infinity });
  assert.equal(whole.from, 0);
  const latest = windowed(all);
  const c = Conversation.from({ history: latest.messages, from: latest.from, notes: [{ at: 2, text: "a note" }] });
  assert.equal(c.from, latest.from);
  // he scrolls up: the part before, until there is none (as GET /api/history answers)
  let rounds = 0;
  while (c.from) {
    const part = windowed(all.slice(0, c.from));
    c.prepend({ messages: part.messages, from: part.from, notes: [] });
    rounds++;
  }
  assert.ok(rounds >= 2);
  assert.deepEqual(c.messages.map((m) => m.n), all.map((_, i) => i));
  const full = Conversation.from({ history: whole.messages });
  assert.deepEqual(c.blocks().filter((b) => b.type !== "note"), full.blocks());
  // the note moved with the part it was in
  const notes = c.blocks().map((b, i) => [b.type, i]).filter(([t]) => t === "note");
  assert.equal(notes.length, 1);
});

test("a new snapshot keeps the earlier part the page had, when the two meet", () => {
  const all = history(400);
  const latest = windowed(all);
  const before = Conversation.from({ history: latest.messages, from: latest.from });
  const part = windowed(all.slice(0, before.from));
  before.prepend({ messages: part.messages, from: part.from });
  // a run ends: three requests more, a new snapshot of the latest part
  const more = [...all, ...history(403).slice(-12).map((m) => ({ ...m, entryId: `x${m.entryId}` }))];
  const next = windowed(more);
  assert.ok(next.from > latest.from);
  const c = Conversation.from({ history: next.messages, from: next.from });
  c.keepEarlier(before);
  assert.equal(c.from, part.from);
  assert.deepEqual(c.messages.map((m) => m.n), more.map((_, i) => i).slice(part.from));
});

test("a cut message is made whole when its fold is opened", () => {
  const all = history(2);
  const w = windowed(all);
  const c = Conversation.from({ history: w.messages, from: w.from });
  const step = c.blocks().find((b) => b.type === "step");
  assert.deepEqual(step.need, ["call:c0", "e:a0"]);
  const think = c.blocks().find((b) => b.type === "thinking");
  assert.deepEqual(think.need, ["e:a0"]);
  assert.ok(c.fill("call:c0", { message: all[3] }));
  assert.ok(c.fill("e:a0", { message: all[2] }));
  const now = c.blocks().find((b) => b.type === "step");
  assert.equal(now.output, all[3].content[0].text);
  assert.equal(now.args.code, all[2].content[1].arguments.code);
  assert.deepEqual(now.need, []);
  assert.equal(c.messages.find((m) => m.entryId === "a0").n, 2, "its place is kept");
});

test("code mode's inner calls: those of the part sent, cut like the rest", () => {
  const inner = [
    { id: "i1", parent: "c1", name: "read", output: "z".repeat(9000), args: { path: "a" } },
    { id: "i2", parent: "gone", name: "read", output: "z" },
    { id: "i3", parent: "live", name: "bash", output: "ok", args: {} },
  ];
  const msgs = [{ role: "assistant", content: [{ type: "toolCall", id: "c1", name: "codemode", arguments: {} }] }];
  const got = innerFor(inner, msgs, [{ type: "tool_execution_start", toolCallId: "live" }]);
  assert.deepEqual(got.map((r) => r.id), ["i1", "i3"]);
  assert.ok(got[0].cut && got[0].output.length === CUT + 1);
  assert.ok(!got[1].cut);
  const c = Conversation.from({ history: [...msgs], inner: got });
  const kid = c.blocks().find((b) => b.type === "step").children[0];
  assert.deepEqual(kid.need, ["inner:i1"]);
  assert.ok(c.fill("inner:i1", { inner: inner[0] }));
  assert.equal(c.blocks().find((b) => b.type === "step").children[0].output.length, 9000);
  // a card one of them put in front of him goes whole, however long (30 Nov)
  const long = { components: [{ id: "root", component: "Text", text: "y".repeat(5000) }] };
  const [withCard] = innerFor([{ id: "i4", parent: "c1", name: "show", output: "Shown", args: {}, card: long }], msgs);
  assert.deepEqual(withCard.card, long);
});

test("keep joins pieces of the same kind only, in a row", () => {
  const ev = (type, delta, contentIndex = 0) => ({ type: "message_update", assistantMessageEvent: { type, delta, contentIndex } });
  const kept = [];
  for (const e of [ev("thinking_delta", "a"), ev("thinking_delta", "b"), ev("text_delta", "c", 1), ev("text_delta", "d", 1), ev("thinking_delta", "e", 2)]) keep(kept, e);
  assert.deepEqual(kept.map((e) => [e.assistantMessageEvent.type, e.assistantMessageEvent.delta]), [["thinking_delta", "ab"], ["text_delta", "cd"], ["thinking_delta", "e"]]);
});
