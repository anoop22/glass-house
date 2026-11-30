import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answerWaiting, listWaiting, makeWaiting, waitingCard } from "../house/waiting.mjs";
import { makeCard } from "../house/cards.mjs";

test("a waiting item is a file; answering writes the answer into it, once", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-wait-"));
  const a = makeWaiting(dir, { title: "Send it?", detail: "Outbox/a.pdf", kind: "send" });
  makeWaiting(dir, { title: "Which?", choices: [{ label: "A", value: "a" }, { label: "B", value: "b" }] });
  assert.equal(listWaiting(dir, { open: true }).length, 2);
  answerWaiting(dir, a.id, "yes", "phone");
  const onDisk = JSON.parse(readFileSync(join(dir, `${a.id}.json`), "utf8"));
  assert.equal(onDisk.answer.value, "yes");
  assert.equal(onDisk.answer.from, "phone");
  assert.equal(listWaiting(dir, { open: true }).length, 1);
  assert.throws(() => answerWaiting(dir, a.id, "no"), /already answered/);
  assert.throws(() => answerWaiting(dir, listWaiting(dir, { open: true })[0].id, "c"), /Not one of its choices/);
  assert.throws(() => answerWaiting(dir, "../x", "yes"), /Nothing like that/);
});

test("the card the house builds for an item is one A2UI accepts", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-wait-"));
  for (const it of [makeWaiting(dir, { title: "T" }), makeWaiting(dir, { title: "T", detail: "d", choices: [{ label: "1", value: "1" }, { label: "2", value: "2" }, { label: "3", value: "3" }] })]) {
    const c = waitingCard(it);
    assert.equal(makeCard(c.components, c.data).problems, undefined);
  }
});
