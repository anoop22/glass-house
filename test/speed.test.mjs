// Stage 17: what keeps the apps fast. Pictures go by address in a snapshot, and conversation files
// are parsed again only when they change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lighten } from "../house/relay.mjs";
import { readEntries, summary, listSessions } from "../house/sessions.mjs";
import { picturesOf } from "../page/conversation.js";

test("a snapshot's pictures go by address, and the page asks for them by it", () => {
  const big = "A".repeat(50000);
  const msgs = [
    { role: "user", content: [{ type: "text", text: "look" }], entryId: "u1" },
    { role: "toolResult", entryId: "e1", toolName: "look", content: [{ type: "text", text: "a screen" }, { type: "image", mimeType: "image/png", data: big }], details: { after: big, changed: true } },
    { role: "toolResult", entryId: "e2", toolName: "bash", content: [{ type: "text", text: "ok" }] },
  ];
  const light = lighten(msgs, "/x/Sessions/a b.jsonl");
  assert.ok(JSON.stringify(light).length < 1000, "no picture data left inline");
  assert.equal(light[2], msgs[2], "a message without pictures is passed as it is");
  assert.equal(msgs[1].content[1].data, big, "the original is not changed");
  const pics = picturesOf(light[1]);
  assert.deepEqual(pics, ["/api/picture?f=a%20b.jsonl&e=e1&k=c1", "/api/picture?f=a%20b.jsonl&e=e1&k=after"]);
  assert.equal(light[1].content[0].text, "a screen");
  // a live run's pictures still come inline
  assert.equal(picturesOf(msgs[1])[0].slice(0, 22), "data:image/png;base64,");
});

test("a conversation file is parsed again only when it changes", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-speed-"));
  const f = join(dir, "s.jsonl");
  const line = (o) => JSON.stringify(o) + "\n";
  writeFileSync(f, line({ type: "session", id: "s", timestamp: "2026-11-24T00:00:00Z" }) + line({ type: "message", id: "m1", timestamp: "2026-11-24T00:00:01Z", message: { role: "user", content: "hello there" } }));
  const a = readEntries(f);
  assert.equal(readEntries(f), a, "unchanged: the same parse");
  assert.equal(summary(f).messages, 1);
  appendFileSync(f, line({ type: "message", id: "m2", timestamp: "2026-11-24T00:00:02Z", message: { role: "assistant", content: [{ type: "text", text: "hi" }] } }));
  const b = readEntries(f);
  assert.notEqual(b, a);
  assert.equal(b.length, 3);
  assert.equal(summary(f).messages, 2, "the summary follows the file");
  writeFileSync(join(dir, "s.title"), "Greetings\n");
  assert.equal(listSessions(dir)[0].title, "Greetings", "and its title file");
});
