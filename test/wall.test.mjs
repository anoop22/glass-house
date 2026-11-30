import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { send, receive, waiting, freeName, watchDrops } from "../house/wall.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-wall-"));

test("a file crosses in a fresh folder and lands under a free name", () => {
  const [mac, wall, desk] = [tmp(), tmp(), tmp()];
  writeFileSync(join(mac, "a.txt"), "one");
  writeFileSync(join(desk, "a.txt"), "already here");
  const folder = send(join(mac, "a.txt"), wall, "in");
  assert.ok(!existsSync(join(mac, "a.txt")));
  assert.deepEqual(waiting(wall, "in"), [folder]);
  assert.deepEqual(waiting(wall, "out"), []);
  assert.deepEqual(receive(wall, folder, desk), ["a 2.txt"]);
  assert.equal(readFileSync(join(desk, "a 2.txt"), "utf8"), "one");
  assert.deepEqual(readdirSync(wall), []);
});

test("only wall folders are received", () => {
  assert.throws(() => receive(tmp(), "../etc", tmp()));
  assert.equal(freeName(tmp(), "x"), "x");
});

test("a drop is handed over once it stops growing, including one made before watching", async () => {
  const dir = tmp();
  mkdirSync(join(dir, "folder"));
  writeFileSync(join(dir, "folder", "b.txt"), "b");
  writeFileSync(join(dir, ".DS_Store"), "");
  const seen = [];
  const w = watchDrops(dir, (p) => seen.push(p.split("/").pop()), { settleMs: 50 });
  // macOS starts delivering file events a moment after the watch begins
  await new Promise((r) => setTimeout(r, 300));
  writeFileSync(join(dir, "c.txt"), "c");
  await new Promise((r) => setTimeout(r, 1200));
  w.close();
  assert.deepEqual(seen.sort(), ["c.txt", "folder"]);
});
