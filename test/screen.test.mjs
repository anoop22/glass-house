import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Stuck, sameAction, MAX_IDLE } from "../house/stuck.mjs";
import { ask, changed } from "../house/screen.mjs";

test("the same click twice with nothing changing is not done a third time", () => {
  const s = new Stuck();
  const c = (x, y) => sameAction("click", { x, y });
  assert.equal(s.before(c(500, 300)), null);
  s.after(c(500, 300), false);
  assert.equal(s.before(c(503, 298)), null); // a few points off is the same click
  s.after(c(503, 298), false);
  const r = s.before(c(501, 301));
  assert.match(r.text, /already tried 2 times/);
  assert.match(r.text, /tell Anoop/);
  assert.equal(r.terminate, false);
});

test("a click somewhere else, or one that changed the screen, goes ahead", () => {
  const s = new Stuck();
  s.after(sameAction("click", { x: 500, y: 300 }), false);
  s.after(sameAction("click", { x: 500, y: 300 }), false);
  assert.equal(s.before(sameAction("click", { x: 100, y: 300 })), null);
  assert.equal(s.before(sameAction("type", { text: "a" })), null);
  const t = new Stuck();
  t.after(sameAction("key", { keys: "return" }), true);
  t.after(sameAction("key", { keys: "return" }), true);
  assert.equal(t.before(sameAction("key", { keys: "return" })), null);
});

test("many different actions that change nothing are stopped too, and the run ends if it goes on", () => {
  const s = new Stuck();
  for (let i = 0; i < MAX_IDLE; i++) s.after(sameAction("click", { x: i * 100, y: 10 }), false);
  const a = s.before(sameAction("click", { x: 900, y: 500 }));
  assert.match(a.text, /changed nothing/);
  assert.equal(s.before(sameAction("key", { keys: "esc" })).terminate, false);
  assert.equal(s.before(sameAction("key", { keys: "tab" })).terminate, true);
  s.reset();
  assert.equal(s.before(sameAction("key", { keys: "tab" })), null);
});

test("a caret or clock is not a change; a new window is", () => {
  const base = Buffer.alloc(64 * 48, 100);
  const caret = Buffer.from(base);
  caret[500] = 115;
  const win = Buffer.from(base);
  win.fill(230, 0, 600);
  assert.equal(changed(base.toString("base64"), caret.toString("base64")), 0);
  assert.ok(changed(base.toString("base64"), win.toString("base64")) > 0.1);
  assert.equal(changed(null, base.toString("base64")), 1);
});

test("ask sends one JSON line and gives back the answer, or the helper's error", async () => {
  const sock = join(mkdtempSync(join(tmpdir(), "gh-")), "s.sock");
  const srv = createServer((c) => {
    let b = "";
    c.on("data", (d) => {
      b += d;
      if (!b.endsWith("\n")) return;
      const req = JSON.parse(b);
      c.end(JSON.stringify(req.cmd === "info" ? { ok: true, screen: { width: 1024 } } : { ok: false, error: "no such thing" }) + "\n");
    });
  });
  await new Promise((r) => srv.listen(sock, r));
  assert.equal((await ask({ cmd: "info" }, { socket: sock })).screen.width, 1024);
  await assert.rejects(ask({ cmd: "x" }, { socket: sock }), /no such thing/);
  srv.close();
  await assert.rejects(ask({ cmd: "info" }, { socket: join(tmpdir(), "nothing-here.sock") }), /not running/);
});
