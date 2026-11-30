import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answeredSoul, proposeSoul } from "../house/soul.mjs";
import { answerWaiting } from "../house/waiting.mjs";

function place() {
  const root = mkdtempSync(join(tmpdir(), "gh-soul-"));
  const me = join(root, "Me");
  mkdirSync(me);
  writeFileSync(join(me, "soul.md"), "I am careful.\n");
  return { me, waiting: join(root, "Waiting"), diary: join(root, "Diary") };
}
const soul = (p) => readFileSync(join(p.me, "soul.md"), "utf8");

test("soul.md is unchanged until his yes; then it is exactly the proposed text and the old one is kept", () => {
  const p = place();
  const item = proposeSoul({ ...p, change: "add a line", why: "it kept coming up", text: "I am careful.\nI say what I did not check.", day: "2026-11-23" });
  assert.equal(soul(p), "I am careful.\n");
  const answered = answerWaiting(p.waiting, item.id, "yes");
  assert.match(answeredSoul(p, answered), /soul.md is changed/);
  assert.equal(soul(p), "I am careful.\nI say what I did not check.\n");
  const kept = readdirSync(join(p.me, "soul-history"));
  assert.equal(kept.length, 1);
  assert.equal(readFileSync(join(p.me, "soul-history", kept[0]), "utf8"), "I am careful.\n");
});

test("a no, or a soul that changed since, leaves soul.md as it is; an empty proposal is refused", () => {
  const p = place();
  const a = proposeSoul({ ...p, change: "c", why: "w", text: "New soul.", day: "2026-11-23" });
  answeredSoul(p, answerWaiting(p.waiting, a.id, "no"));
  assert.equal(soul(p), "I am careful.\n");
  const b = proposeSoul({ ...p, change: "c", why: "w", text: "Newer soul.", day: "2026-11-23" });
  writeFileSync(join(p.me, "soul.md"), "Changed by hand.\n");
  assert.match(answeredSoul(p, answerWaiting(p.waiting, b.id, "yes")), /not applied/);
  assert.equal(soul(p), "Changed by hand.\n");
  assert.throws(() => proposeSoul({ ...p, change: "c", why: "w", text: "  ", day: "2026-11-23" }), /no new soul text/);
});
