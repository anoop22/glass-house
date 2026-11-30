import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync, cpSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SESSIONS, NEEDS_RECORDING } from "./helpers.mjs";
import { readEntries, tokenTotals } from "../house/sessions.mjs";
import { ledgerRows, localDay, mayRun, readAllowance, readLedger, recordOther, spentOn, writeLedger } from "../house/wallet.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-wallet-"));

test("the ledger's totals equal the session files' totals", { skip: NEEDS_RECORDING }, () => {
  const wallet = tmp();
  const rows = writeLedger({ sessions: SESSIONS, wallet });
  const files = readdirSync(SESSIONS).filter((n) => n.endsWith(".jsonl"));
  const want = files.map((n) => tokenTotals(readEntries(join(SESSIONS, n)))).reduce((a, t) => ({ total: a.total + t.total, cost: a.cost + t.cost, records: a.records + t.records }), { total: 0, cost: 0, records: 0 });
  const back = readLedger(wallet);
  assert.equal(back.length, rows.length);
  assert.equal(back.reduce((a, r) => a + r.total, 0), want.total);
  assert.equal(back.reduce((a, r) => a + r.calls, 0), want.records);
  assert.ok(Math.abs(back.reduce((a, r) => a + r.cost, 0) - want.cost) < 1e-6);
});

test("runs are split at each request, not at a message sent while it worked", () => {
  const dir = tmp();
  const at = (s) => `2026-11-23T10:00:${String(s).padStart(2, "0")}.000Z`;
  const u = (c) => ({ input: 10, output: 5, totalTokens: 15, cost: { total: c } });
  const lines = [
    { type: "session", id: "s", timestamp: at(0) },
    { type: "model_change", provider: "openrouter", modelId: "a/b" },
    { type: "message", timestamp: at(1), message: { role: "user", content: "one" } },
    { type: "message", timestamp: at(2), message: { role: "assistant", provider: "openrouter", model: "a/b", usage: u(0.01) } },
    { type: "message", timestamp: at(3), message: { role: "toolResult" } },
    { type: "message", timestamp: at(4), message: { role: "user", content: "steer" } },
    { type: "message", timestamp: at(5), message: { role: "assistant", provider: "openrouter", model: "a/b", usage: u(0.02) } },
    { type: "message", timestamp: at(6), message: { role: "user", content: "two" } },
    { type: "message", timestamp: at(7), message: { role: "assistant", provider: "openrouter", model: "c/d", usage: u(0.04) } },
  ];
  writeFileSync(join(dir, "x.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const rows = ledgerRows({ sessions: dir });
  assert.deepEqual(rows.map((r) => [r.started, r.model, r.totals.calls, +r.totals.cost.toFixed(2)]), [
    [at(1), "a/b", 2, 0.03],
    [at(6), "c/d", 1, 0.04],
  ]);
});

test("calls with no session (the nightly pass) are in the ledger too", () => {
  const wallet = tmp();
  recordOther(wallet, { what: "nightly: dream", provider: "openrouter", model: "z", usage: { input: 1, output: 2, totalTokens: 3, cost: { total: 0.5 } }, at: new Date().toISOString() });
  const rows = writeLedger({ sessions: tmp(), wallet });
  assert.equal(rows.length, 1);
  assert.equal(spentOn(readLedger(wallet), localDay(new Date())).openrouter.cost, 0.5);
});

test("the allowance file is seeded at $2 for openrouter and read back as numbers", () => {
  const wallet = tmp();
  assert.deepEqual(readAllowance(wallet), { openrouter: 2 });
  writeFileSync(join(wallet, "allowance.md"), "# words\nsome words: here\nopenrouter: $0.25\n- claude: 5\n");
  assert.deepEqual(readAllowance(wallet), { openrouter: 0.25, claude: 5 });
});

test("a run may not start once today's allowance is spent, nor on a plan with none", () => {
  const wallet = tmp();
  const sessions = tmp();
  writeFileSync(join(wallet, "allowance.md"), "openrouter: 0.01\n");
  assert.equal(mayRun({ sessions, wallet, plan: "openrouter" }).ok, true);
  recordOther(wallet, { what: "t", provider: "openrouter", model: "z", usage: { input: 1, cost: { total: 0.011 } } });
  const r = mayRun({ sessions, wallet, plan: "openrouter" });
  assert.equal(r.ok, false);
  assert.match(r.why, /allowance for openrouter is spent/);
  assert.equal(mayRun({ sessions, wallet, plan: "anthropic" }).ok, false);
  // yesterday's spend does not count today
  const tomorrow = new Date(Date.now() + 86400000);
  assert.equal(mayRun({ sessions, wallet, plan: "openrouter", now: tomorrow }).ok, true);
});

test("a model priced at nothing (a local one) runs with no allowance line, and is not held to one", () => {
  const wallet = tmp();
  const sessions = tmp();
  writeFileSync(join(wallet, "allowance.md"), "openrouter: 2.00\n");
  assert.equal(mayRun({ sessions, wallet, plan: "mac-studio" }).ok, false);
  const r = mayRun({ sessions, wallet, plan: "mac-studio", free: true });
  assert.equal(r.ok, true);
  assert.equal(r.free, true);
});

test("a cell with a comma survives the CSV round trip", () => {
  const wallet = tmp();
  recordOther(wallet, { what: 'check, "quoted"', provider: "openrouter", model: "m", usage: { input: 1, cost: { total: 0.1 } } });
  writeLedger({ sessions: tmp(), wallet });
  assert.equal(readLedger(wallet)[0].source, 'check, "quoted"');
});
