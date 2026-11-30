// Stage 13: the CLI providers file, plans, and subscription runs in the wallet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, planOf, subscriptionPlans, SEED } from "../house/cli-providers.mjs";
import { mayRun, ledgerRows } from "../house/wallet.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-cli-"));

test("the seed lists Claude Code ready to try and agy held back with its reason", () => {
  const { entries, problems } = parse(readFileSync(SEED, "utf8"));
  assert.deepEqual(problems, []);
  assert.deepEqual(entries.map((e) => e.id), ["claude-code", "agy"]);
  assert.equal(entries[0].plan, "claude");
  assert.equal(entries[0].speaks, "claude");
  assert.equal(entries[0].readyWhen, '"loggedIn": true');
  assert.match(entries[1].held, /Google refuses/);
});

test("a new CLI is one more entry, no code", () => {
  const text = readFileSync(SEED, "utf8") + "\nmy-cli\n  name: My CLI\n  plan: mine\n  speaks: claude\n  run: mycli\n  models: mycli models\n  signed in: mycli whoami\n";
  const { entries } = parse(text);
  const e = entries.find((x) => x.id === "my-cli");
  assert.equal(e.name, "My CLI");
  assert.equal(e.run, "mycli");
  assert.equal(planOf("my-cli", entries), "mine");
  assert.ok(subscriptionPlans(entries).has("mine"));
});

test("an entry missing what it needs is said, not guessed", () => {
  const { entries, problems } = parse("half\n  name: Half\n");
  assert.equal(entries.length, 0);
  assert.ok(problems.some((p) => /half: it needs a "plan:"/.test(p)));
});

test("plans: a CLI's plan, ChatGPT through pi, and a pay-per-use provider stays itself", () => {
  const { entries } = parse(readFileSync(SEED, "utf8"));
  assert.equal(planOf("claude-code", entries), "claude");
  assert.equal(planOf("openai-codex", entries), "chatgpt");
  assert.equal(planOf("openrouter", entries), "openrouter");
  // anthropic can take a pay-per-use key, so it is never treated as a subscription
  assert.equal(planOf("anthropic", entries), "anthropic");
  assert.ok(!subscriptionPlans(entries).has("anthropic"));
});

test("a run on a subscription starts without a dollar allowance; a run on anthropic does not", () => {
  const wallet = tmp();
  writeFileSync(join(wallet, "allowance.md"), "openrouter: 2.00\n");
  const r = mayRun({ sessions: tmp(), wallet, plan: "claude-code" });
  assert.equal(r.ok, true);
  assert.equal(r.plan, "claude");
  assert.equal(r.subscription, true);
  assert.equal(mayRun({ sessions: tmp(), wallet, plan: "openai-codex" }).ok, true);
  assert.equal(mayRun({ sessions: tmp(), wallet, plan: "anthropic" }).ok, false);
});

test("a chat run through Claude Code is a ledger line under the claude plan, with the limits it reported", () => {
  const sessions = tmp();
  const wallet = tmp();
  const t = "2026-11-23T20:00:00.000Z";
  const lines = [
    { type: "session", timestamp: t },
    { type: "model_change", provider: "claude-code", modelId: "claude-sonnet-5-5" },
    { type: "message", timestamp: t, message: { role: "user", content: "hi" } },
    { type: "message", timestamp: t, message: { role: "assistant", provider: "claude-code", model: "claude-sonnet-5-5", usage: { input: 2, output: 20, cacheRead: 2500, cacheWrite: 400, totalTokens: 2922, cost: { total: 0 } } } },
  ];
  writeFileSync(join(sessions, "a.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  mkdirSync(wallet, { recursive: true });
  appendFileSync(join(wallet, "cli-calls.jsonl"), JSON.stringify({ at: "2026-11-23T20:00:01.000Z", provider: "claude-code", plan: "claude", model: "claude-sonnet-5-5", limits: { status: "allowed", rateLimitType: "five_hour", utilization: 0.15, resetsAt: 1795476000 } }) + "\n");
  const rows = ledgerRows({ sessions, wallet });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].plan, "claude");
  assert.equal(rows[0].totals.total, 2922);
  assert.equal(rows[0].totals.cost, 0);
  assert.match(rows[0].note, /through claude-code, on his plan; 5-hour limit: allowed, 15% used/);
});

test("openai counts as his ChatGPT plan only while pi says it is signed in on the plan", () => {
  const { entries } = parse(readFileSync(SEED, "utf8"));
  assert.equal(planOf("openai", entries, {}), "openai");
  assert.ok(!subscriptionPlans(entries, {}).has("openai"));
  assert.equal(planOf("openai", entries, { openai: "chatgpt" }), "chatgpt");
  assert.ok(subscriptionPlans(entries, { openai: "chatgpt" }).has("chatgpt"));
});

test("a run on his ChatGPT plan costs $0 in the ledger, with pi's catalog price in the note", () => {
  const sessions = tmp();
  const t = "2026-11-23T20:40:00.000Z";
  const lines = [
    { type: "session", timestamp: t },
    { type: "message", timestamp: t, message: { role: "user", content: "hi" } },
    { type: "message", timestamp: t, message: { role: "assistant", provider: "openai-codex", model: "gpt-6.2-sol", usage: { input: 100, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 110, cost: { total: 0.04 } } } },
  ];
  writeFileSync(join(sessions, "b.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  const rows = ledgerRows({ sessions, wallet: tmp() });
  assert.equal(rows[0].plan, "chatgpt");
  assert.equal(rows[0].totals.cost, 0);
  assert.match(rows[0].note, /catalog price it would be \$0\.0400/);
});
