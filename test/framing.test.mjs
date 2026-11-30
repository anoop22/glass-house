import { test } from "node:test";
import assert from "node:assert/strict";
import { lineSplitter, frame } from "../house/framing.mjs";

const collect = () => {
  const lines = [];
  return { lines, push: lineSplitter((l) => lines.push(l)) };
};

test("splits on LF only: U+2028 and U+2029 inside a JSON string stay in the record", () => {
  const rec = { type: "message_update", delta: "one two three" };
  const c = collect();
  c.push(Buffer.from(frame(rec) + frame({ type: "agent_settled" })));
  assert.equal(c.lines.length, 2);
  assert.deepEqual(JSON.parse(c.lines[0]), rec);
});

test("a record cut across chunks, even inside a multi-byte character, is joined whole", () => {
  const bytes = Buffer.from(frame({ text: "glass ✓ house — ok" }));
  const at = bytes.indexOf(Buffer.from("✓")) + 1; // inside the 3-byte check mark
  const c = collect();
  c.push(bytes.subarray(0, at));
  assert.equal(c.lines.length, 0);
  c.push(bytes.subarray(at));
  assert.deepEqual(JSON.parse(c.lines[0]), { text: "glass ✓ house — ok" });
});

test("strips a trailing CR and skips blank lines", () => {
  const c = collect();
  c.push(Buffer.from('{"a":1}\r\n\n  \n{"b":2}\n'));
  assert.deepEqual(c.lines, ['{"a":1}', '{"b":2}']);
});

test("many records in one chunk, and a tail kept for the next chunk", () => {
  const c = collect();
  c.push(Buffer.from('{"n":1}\n{"n":2}\n{"n":'));
  assert.equal(c.lines.length, 2);
  c.push(Buffer.from("3}\n"));
  assert.deepEqual(c.lines.map((l) => JSON.parse(l).n), [1, 2, 3]);
});
