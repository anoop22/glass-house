// The keeper's gate after 23 Nov: no email. A yes to an old send card sends nothing, and the
// answer is written down on the Mac.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Gate } from "../vm/gate.mjs";

test("a yes to an old send card sends nothing, says so, and is recorded on the Mac", async () => {
  const data = mkdtempSync(join(tmpdir(), "gh-gate-"));
  const gate = new Gate({ data });
  const said = await gate.answered({ id: "card-1", title: "Email you a.txt?" }, "yes", "mac");
  assert.match(said, /^not sent/);
  assert.equal(await gate.answered({ id: "card-2", title: "x" }, "no", "phone"), "nothing was sent");
  const recs = readFileSync(join(data, "gate.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(recs.map((r) => r.step), ["answer", "not sent", "answer"]);
  assert.ok(!recs.some((r) => r.step === "sent"));
});

test("no email code is left in the keeper's gate", () => {
  const src = readFileSync(new URL("../vm/gate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /osascript|tell application|sendWithMail|outgoing message/);
});
