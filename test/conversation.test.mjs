import { test } from "node:test";
import assert from "node:assert/strict";
import { Conversation, plainError, shortTokens } from "../page/conversation.js";
import { readEntries, branch } from "../house/sessions.mjs";
import { piEvents, STREAM_SESSION, NEEDS_RECORDING } from "./helpers.mjs";

const fromEvents = (evs) => {
  const c = new Conversation();
  evs.forEach((e) => c.apply(e));
  return c;
};

test("live events and the file draw the same conversation", () => {
  const live = fromEvents(piEvents("rpc-stream.jsonl")).blocks();
  const file = new Conversation();
  file.messages = branch(readEntries(STREAM_SESSION))
    .filter((e) => e.type === "message")
    .map((e) => ({ ...e.message, entryId: e.id }));
  // the file also holds the turn written after the resume; compare the part both have
  const fromFile = file.blocks().slice(0, live.length).map(({ key, ...b }) => b);
  assert.deepEqual(live.map(({ key, ...b }) => b), fromFile);
});

test("a step holds what went in and what came back; the aborted run shows as stopped", { skip: NEEDS_RECORDING }, () => {
  const b = fromEvents(piEvents("rpc-stream.jsonl")).blocks();
  const step = b.find((x) => x.type === "step");
  assert.equal(step.name, "bash");
  assert.equal(step.args.command, "echo glasshouse-42 && sleep 8 && echo finished");
  assert.equal(step.output, "glasshouse-42\nfinished\n");
  assert.equal(step.status, "ok");
  assert.equal(step.durationMs, 8019);
  assert.ok(b.some((x) => x.type === "user" && x.text.includes("PINEAPPLE")));
  assert.ok(b.some((x) => x.type === "text" && x.text.includes("PINEAPPLE")));
  assert.equal(b.at(-1).type, "stopped");
});

test("thinking is live until the answer starts, then folds", { skip: NEEDS_RECORDING }, () => {
  const evs = piEvents("rpc-stream.jsonl");
  const c = new Conversation();
  let sawLive = false;
  for (const e of evs) {
    c.apply(e);
    const t = c.blocks({ streaming: true }).filter((x) => x.type === "thinking").at(-1);
    if (t?.live) sawLive = true;
  }
  assert.ok(sawLive);
  assert.ok(c.blocks().filter((x) => x.type === "thinking").every((x) => !x.live));
});

test("code-mode steps nest under their script by parentToolCallId", { skip: NEEDS_RECORDING }, () => {
  const b = fromEvents(piEvents("codemode-events.jsonl")).blocks();
  const script = b.find((x) => x.type === "step" && x.name === "codemode");
  assert.deepEqual(script.children.map((k) => k.name).sort(), ["bash", "bash", "read"]);
  assert.ok(script.children.find((k) => k.name === "read").output.includes("lantern"));
});

test("the request shows at once, and pi's own user message replaces it", () => {
  const c = new Conversation();
  c.apply({ type: "house_prompt", text: "hello" });
  assert.deepEqual(c.blocks({ streaming: true }).map((x) => [x.type, x.pending]), [["user", true]]);
  c.apply({ type: "message_start", message: { role: "user", content: [{ type: "text", text: "hello" }] } });
  assert.deepEqual(c.blocks({ streaming: true }).map((x) => [x.type, x.pending]), [["user", false]]);
});

test("provider errors read as one line; numbers are short", () => {
  assert.equal(plainError('429: {"message":"Provider returned error","metadata":{"raw":"x:free is rate-limited upstream. Retry."}}'), "429: x:free is rate-limited upstream.");
  assert.equal(plainError("socket hang up"), "socket hang up");
  assert.equal(shortTokens(950), "950");
  assert.equal(shortTokens(12400), "12.4k");
  assert.equal(shortTokens(31000), "31k");
});

test("a screen step carries what look saw and the screen after an action", async () => {
  const { picturesOf } = await import("../page/conversation.js");
  const look = { content: [{ type: "text", text: "The screen" }, { type: "image", data: "AAA", mimeType: "image/jpeg" }] };
  const click = { content: [{ type: "text", text: "Clicked" }], details: { after: "BBB" } };
  assert.deepEqual(picturesOf(look), ["data:image/jpeg;base64,AAA"]);
  assert.deepEqual(picturesOf(click), ["data:image/jpeg;base64,BBB"]);
  assert.deepEqual(picturesOf("text"), []);
});
