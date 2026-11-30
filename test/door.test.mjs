import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Door, presented, COOKIE } from "../vm/door.mjs";

const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), "door-"));
  let t = 1_000_000;
  const door = new Door(join(dir, "phone-token"), () => t);
  return { dir, door, file: join(dir, "phone-token"), later: (ms) => (t += ms) };
};

test("no token file: nothing is let in", () => {
  const { door, dir } = fresh();
  assert.equal(door.allowed({}), false);
  assert.equal(door.allowed({ authorization: "Bearer x" }), false);
  rmSync(dir, { recursive: true });
});

test("a code pairs once, gives the token, and the token lets in by header or cookie", () => {
  const { door, dir, file } = fresh();
  const { code } = door.newCode();
  assert.match(code, /^\d{6}$/);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  const token = door.pair(code);
  assert.ok(token.length >= 32);
  assert.equal(door.pair(code), null, "a code works once");
  assert.equal(door.allowed({ authorization: `Bearer ${token}` }), true);
  assert.equal(door.allowed({ cookie: `a=1; ${COOKIE}=${token}` }), true);
  assert.equal(door.allowed({ cookie: `${COOKIE}=${token}x` }), false);
  assert.equal(door.allowed({}), false);
  rmSync(file);
  assert.equal(door.allowed({ authorization: `Bearer ${token}` }), false, "deleting the file un-pairs");
  rmSync(dir, { recursive: true });
});

test("wrong codes use up the code; old codes stop working", () => {
  const { door, dir, later } = fresh();
  const { code } = door.newCode();
  const wrong = code === "000000" ? "000001" : "000000";
  for (let i = 0; i < 5; i++) assert.equal(door.pair(wrong), null);
  assert.equal(door.pair(code), null, "five wrong tries void the code");
  const a = door.newCode().code;
  const b = door.newCode().code;
  if (a !== b) assert.equal(door.pair(a), null, "a newer code replaces the older");
  const c = door.newCode().code;
  later(5 * 60 * 1000 + 1);
  assert.equal(door.pair(c), null, "codes run out after five minutes");
  rmSync(dir, { recursive: true });
});

test("presented reads the header first, then the cookie", () => {
  assert.equal(presented({ authorization: "bearer abc", cookie: `${COOKIE}=def` }), "abc");
  assert.equal(presented({ cookie: `x=1;${COOKIE}=d%3Dd` }), "d=d");
  assert.equal(presented({}), null);
});
