// Room in a model's window (house/room.mjs): a run that filled it is said, a big model is left
// alone, and deep research is refused on a model too small to hold it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { outOfRoom, roomWords, researchRoomWhy } from "../house/room.mjs";

const models = [
  { provider: "mac-studio", id: "inkling-2-mini", name: "Inkling 2 Mini (on this Mac)", contextWindow: 32768 },
  { provider: "openai", id: "big", name: "Big", contextWindow: 400000 },
];
const said = (provider, model, input, output, stopReason, errorMessage) => ({
  type: "message_end",
  message: { role: "assistant", provider, model, usage: { input, output, cacheRead: 0, cacheWrite: 0 }, stopReason, errorMessage },
});

test("a run that fitted says nothing", () => {
  assert.equal(outOfRoom([said("mac-studio", "inkling-2-mini", 18000, 400, "stop")], models), null);
  assert.equal(outOfRoom([said("openai", "big", 120000, 2000, "stop")], models), null);
});

test("a prompt that left no room to answer is said (26 Nov: 31,891 tokens, 2,048 of them cached, max_tokens 1)", () => {
  const msg = said("mac-studio", "inkling-2-mini", 29843, 1, "length");
  msg.message.usage.cacheRead = 2048;
  const r = outOfRoom([msg, { type: "compaction_end", reason: "overflow", errorMessage: "Context overflow recovery failed" }], models);
  assert.equal(r.used, 31892);
  assert.ok(r);
  assert.equal(r.window, 32768);
  assert.ok(r.squeezeFailed);
  assert.match(roomWords(r), /Inkling 2 Mini \(on this Mac\) ran out of room: it holds 32,768 tokens/);
});

test("the gateway turning a chat away is said, with its size from the server's words and no answer", () => {
  // the Studio's gateway, 26 Nov: what pi recorded for a 59,000-token prompt, then its failed compaction
  const err =
    '400: {"message":"This model\'s maximum context length is 32768 tokens. However, your messages resulted in 61541 tokens (with at least 512 needed for the reply). Please reduce the length of the messages."}';
  const r = outOfRoom([said("mac-studio", "inkling-2-mini", 0, 0, "error", err), { type: "compaction_end", reason: "overflow", errorMessage: "Context overflow recovery failed" }], models);
  assert.ok(r?.refused);
  assert.equal(r.used, 61541);
  const words = roomWords(r);
  assert.match(words, /turned this chat away as too long \(61,541 tokens\), even after pi tried to shorten it, so there is no answer/);
  assert.doesNotMatch(words, /about 0/);
});

test("deep research is refused below its floor, with the reason", () => {
  assert.match(researchRoomWhy(models[0]), /needs a model that holds at least 64,000 tokens.*holds 32,768/);
  assert.equal(researchRoomWhy(models[1]), null);
  assert.equal(researchRoomWhy(null), null);
});
