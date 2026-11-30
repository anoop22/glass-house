// Glass's capture coming back after a display change (vm/glass-watch.mjs), on lines from its real log.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stuckSince, watchGlass } from "../vm/glass-watch.mjs";

const FRAME = (t) => `${t}  INFO glass_host::platform::capture: display 35: first frame after 73 ms`;
const STOP = (t) => `${t}  WARN glass_host::platform::capture: display 35: capture stopped: Failed to find any displays or windows to capture`;
const OTHER = (t) => `${t}  INFO glass_host::server: 100.64.0.10: video resumed`;

test("a stop after the last frame is stuck; a frame after it is not", () => {
  assert.equal(stuckSince([FRAME("2026-11-27T15:15:45.441992Z"), STOP("2026-11-27T16:06:14.525314Z"), OTHER("2026-11-27T17:04:59.548657Z")].join("\n")), Date.parse("2026-11-27T16:06:14.525Z"));
  assert.equal(stuckSince([STOP("2026-11-26T20:00:00.996974Z"), FRAME("2026-11-26T20:01:10.000000Z")].join("\n")), 0);
  assert.equal(stuckSince([FRAME("2026-11-27T15:15:45.441992Z")].join("\n")), 0);
  assert.equal(stuckSince(""), 0);
});

test("the watcher restarts Glass once for a stop, after the grace, and not again for the same stop", () => {
  const dir = mkdtempSync(join(tmpdir(), "glass-watch-"));
  const logFile = join(dir, "host.log");
  const glass = join(dir, "glass");
  writeFileSync(glass, "");
  const at = (msAgo) => new Date(Date.now() - msAgo).toISOString().replace("Z", "000Z");
  writeFileSync(logFile, [FRAME(at(120000)), STOP(at(5000))].join("\n") + "\n");
  let restarts = 0;
  const lines = [];
  const w = watchGlass({ logFile, glass, log: (m) => lines.push(m), everyMs: 1e9, graceMs: 20000, restart: (done) => (restarts++, done(null, "Glass restarted (pid 1).")) });
  w.look();
  assert.equal(restarts, 0, "within the grace it waits");
  writeFileSync(logFile, [FRAME(at(120000)), STOP(at(30000))].join("\n") + "\n");
  w.look();
  assert.equal(restarts, 1);
  w.look();
  assert.equal(restarts, 1, "the same stop is not restarted for twice");
  // capture came back, then stopped again later: that is a new stop, restarted for once
  appendFileSync(logFile, FRAME(at(28000)) + "\n" + STOP(at(21000)) + "\n");
  w.look();
  assert.equal(restarts, 2);
  w.stop();
  assert.match(lines[0], /capture stopped at .* restarting Glass/);
});
