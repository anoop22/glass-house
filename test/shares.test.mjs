// Stage 20: a link shared from the iPhone or the Mac is kept on the Mac at once and handed to the
// house when it can take it; nothing is lost while the house is away.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Shares } from "../vm/shares.mjs";

test("a share is kept at once while the house is away, and delivered once it is back", async () => {
  const got = [];
  const house = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      got.push(JSON.parse(b));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ added: true, total: got.length, link: { file: "x.md" } }));
    });
  });
  await new Promise((r) => house.listen(0, "127.0.0.1", r));
  let up = false;
  const s = new Shares({ file: join(mkdtempSync(join(tmpdir(), "gh-shares-")), "shares.jsonl"), house: () => (up ? `http://127.0.0.1:${house.address().port}` : null) });
  clearInterval(s.timer);
  const r = s.take({ url: "https://x.com/a/status/1", note: "for a video", from: "iPhone" });
  assert.equal(r.saved, true);
  assert.equal(s.pending().length, 1);
  assert.throws(() => s.take({ url: "not a link" }), /not a web address/);
  up = true;
  await s.deliver();
  assert.equal(got.length, 1);
  assert.equal(got[0].note, "for a video");
  assert.equal(got[0].from, "iPhone");
  assert.equal(s.pending().length, 0);
  await s.deliver();
  assert.equal(got.length, 1, "delivered once");
  house.closeAllConnections?.();
  house.close();
});

test("Sage's sends: its own id makes a retry a repeat, and its summary, description and save time go along", async () => {
  const got = [];
  const house = createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      got.push(JSON.parse(b));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ added: true, total: 1, link: { file: "x.md" } }));
    });
  });
  await new Promise((r) => house.listen(0, "127.0.0.1", r));
  const s = new Shares({ file: join(mkdtempSync(join(tmpdir(), "gh-shares-")), "shares.jsonl"), house: () => `http://127.0.0.1:${house.address().port}` });
  clearInterval(s.timer);
  const body = { id: "7FF91E07-D639-42CC-9A40-90614C5952AE", url: "https://x.com/a/status/9?s=12", title: "Kuroko", summary: "page says", about: "Sage says", note: "his words", savedAt: "2026-11-24T19:30:00Z", from: "Sage" };
  const first = s.take(body);
  await s.deliver();
  const again = s.take(body);
  assert.equal(again.already, true);
  assert.equal(again.id, first.id);
  await s.deliver();
  assert.equal(got.length, 1);
  assert.equal(got[0].about, "Sage says");
  assert.equal(got[0].summary, "page says");
  assert.equal(got[0].saved, "2026-11-24T19:30:00.000Z");
  assert.equal(got[0].id, body.id);
  house.closeAllConnections?.();
  house.close();
});
