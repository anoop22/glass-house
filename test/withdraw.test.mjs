import { test } from "node:test";
import assert from "node:assert/strict";
import { runsOf, withdrawStopped } from "../house/withdraw.mjs";
import { readEntries, branch } from "../house/sessions.mjs";
import { STREAM_SESSION, NEEDS_RECORDING } from "./helpers.mjs";

const U = (text) => ({ role: "user", content: [{ type: "text", text }] });
const A = (stopReason, content = [{ type: "text", text: "ok" }]) => ({ role: "assistant", stopReason, content });
const R = (id) => ({ role: "toolResult", toolCallId: id, content: [{ type: "text", text: "out" }] });

test("the Stage 0 session: the aborted story request is withdrawn, the rest left alone", { skip: NEEDS_RECORDING }, () => {
  // context as pi builds it: messages without system messages
  const messages = branch(readEntries(STREAM_SESSION))
    .filter((e) => e.type === "message" && e.message.role !== "system")
    .map((e) => e.message);
  const before = messages.slice(0, messages.findIndex((m) => m.stopReason === "aborted") + 2); // up to the next question
  const out = withdrawStopped(before);
  const story = out.find((m) => m.role === "user" && JSON.stringify(m.content).includes("600-word story"));
  assert.match(story.content[0].text, /^\[Stopped before it was finished/);
  assert.ok(story.content[0].text.includes("Write a 600-word story about a glass house. No tools."));
  assert.ok(!out.some((m) => m.stopReason === "aborted"));
  // the steer delivered after the bash result stays part of the first, finished run
  assert.ok(out.some((m) => m.role === "user" && JSON.stringify(m.content).includes("PINEAPPLE") && !JSON.stringify(m.content).includes("Stopped")));
  assert.equal(out.length, before.length - 1);
});

test("nothing cut: the same array comes back", () => {
  const m = [U("a"), A("stop"), U("b"), A("toolUse"), R("1"), U("steer"), A("stop")];
  assert.equal(withdrawStopped(m), m);
  assert.deepEqual(runsOf(m).map((r) => r.messages.length), [2, 5]);
});

test("a run cut by a restart (no answer before the next request) is withdrawn too", () => {
  const m = [U("long job"), A("toolUse", [{ type: "toolCall", id: "1", name: "bash", arguments: {} }]), U("new question")];
  const out = withdrawStopped(m);
  assert.match(out[0].content[0].text, /^\[Stopped/);
  assert.equal(out[1], m[1]); // the call that did run stays: it happened
  assert.equal(out[2], m[2]);
});

test("the request in progress is never withdrawn, and the input is not changed", () => {
  const m = [U("stopped"), A("aborted"), U("now")];
  const copy = structuredClone(m);
  const out = withdrawStopped(m);
  assert.deepEqual(m, copy);
  assert.equal(out.at(-1), m[2]);
  assert.equal(out.length, 2);
});
