// pi's own compaction with a fresh start (house/pi-ext/recall.ts): always skipped, because no call is
// sent the whole conversation and the conversation is kept outside pi. Loaded as pi loads it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const sessions = mkdtempSync(join(tmpdir(), "compaction-"));
mkdirSync(join(sessions, "notes"));
process.env.GLASS_HOUSE_SESSIONS = sessions;
const fresh = (s) => writeFileSync(join(sessions, "notes", "fresh.json"), JSON.stringify(s));

const handlers = {};
const ext = await import("../house/pi-ext/recall.ts");
ext.default({ on: (name, fn) => (handlers[name] = fn), registerTool: () => {} });
const compact = (reason) => handlers.session_before_compact({ type: "session_before_compact", reason, willRetry: reason === "overflow" });

test("with a fresh start on, pi never compacts: not by size, not after an overflow, not on /compact", () => {
  // 29 Nov: "thanks all good!" in a 310K-token conversation waited behind a 131K-token summary
  fresh({ on: true });
  for (const reason of ["threshold", "overflow", "manual"]) assert.deepEqual(compact(reason), { cancel: true }, reason);
  fresh({ on: true, mode: "window" });
  assert.deepEqual(compact("threshold"), { cancel: true }, "the window is built by the house too");
  assert.match(readFileSync(join(sessions, "notes", "recall.log"), "utf8"), /compaction skipped \(overflow\)/);
});

test("with the fresh start off, every call sees the whole conversation, so pi compacts as it always has", () => {
  fresh({ on: false });
  assert.equal(compact("threshold"), undefined);
});
