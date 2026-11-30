// The specialists (house/specialists.mjs): the one-writer lock, each app's stream read into the
// same items, and each run's ledger line. The streams are fake CLIs (small shell scripts printing
// recorded event shapes), so nothing here signs in or spends a plan.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Locks, overlaps, recordRun, runHarness, summary } from "../house/specialists.mjs";
import { ledgerRows, toCsv, readLedger, writeLedger } from "../house/wallet.mjs";
import { specialistSteps } from "../page/conversation.js";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-spec-"));

test("folders overlap when one is inside the other, not when they only share a prefix", () => {
  assert.ok(overlaps("/a/b", "/a/b"));
  assert.ok(overlaps("/a/b/c", "/a/b"));
  assert.ok(overlaps("/a/b", "/a/b/c"));
  assert.ok(!overlaps("/a/bc", "/a/b"));
  assert.ok(!overlaps("/a/x", "/a/y"));
});

test("one writer per folder: a second taker on the same or an inner folder is refused, others are not", () => {
  const d = tmp();
  const work = join(d, "app");
  mkdirSync(join(work, "src"), { recursive: true });
  mkdirSync(join(d, "other"));
  const locks = new Locks(join(d, "locks"));
  const a = locks.acquire({ id: "a", folder: work, holder: "claude-code" });
  assert.ok(a.ok);
  const b = locks.acquire({ id: "b", folder: join(work, "src"), holder: "codex" });
  assert.equal(b.ok, false);
  assert.equal(b.clash.holder, "claude-code");
  assert.ok(locks.acquire({ id: "c", folder: join(d, "other"), holder: "agy" }).ok);
  // a file inside, even one not made yet, falls under the lock; one outside does not
  assert.equal(locks.holding(join(work, "src/new.js")).id, "a");
  assert.equal(locks.holding(join(d, "elsewhere.txt")), null);
  locks.release("a");
  assert.ok(locks.acquire({ id: "d", folder: join(work, "src"), holder: "codex" }).ok);
});

test("a lock whose process is gone is stale and does not hold", () => {
  const d = tmp();
  const locks = new Locks(join(d, "locks"));
  writeFileSync(join(d, "locks", "old.json"), JSON.stringify({ id: "old", folder: d, holder: "codex", pid: 999999, since: "x" }));
  assert.equal(locks.holding(join(d, "f.txt")), null);
  assert.ok(locks.acquire({ id: "new", folder: d, holder: "agy" }).ok);
});

// a fake CLI: prints the given lines as its stdout, then exits with `code`
function fakeCli(dir, name, lines, { code = 0, stderr = "" } = {}) {
  const bin = join(dir, "bin");
  mkdirSync(bin, { recursive: true });
  const data = join(dir, `${name}.out`);
  writeFileSync(data, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  writeFileSync(join(bin, name), `#!/bin/sh\ncat '${data}'\n${stderr ? `echo '${stderr}' >&2\n` : ""}exit ${code}\n`);
  chmodSync(join(bin, name), 0o755);
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
}

test("Claude Code's stream: text deltas, a tool call and its result, usage and cost", async () => {
  const d = tmp();
  const env = fakeCli(d, "claude", [
    { type: "system", subtype: "init", session_id: "s1", model: "claude-haiku-5-5" },
    { type: "stream_event", event: { type: "message_start" } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Looking " } } },
    { type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "first." } } },
    { type: "stream_event", event: { type: "message_stop" } },
    { type: "assistant", message: { content: [{ type: "text", text: "Looking first." }, { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "a.js" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] } },
    { type: "rate_limit_event", rate_limit_info: { status: "allowed", rateLimitType: "five_hour", resetsAt: 1795461240 } },
    { type: "result", subtype: "success", is_error: false, result: "Done.", session_id: "s1", total_cost_usd: 0.0123, usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 300, cache_creation_input_tokens: 40 }, modelUsage: { "claude-haiku-5-5": {} } },
  ]);
  const updates = [];
  const run = await runHarness({ harness: "claude-code", task: "t", folder: d, env, onUpdate: (r) => updates.push(r.items.length) });
  assert.equal(run.status, "ok");
  assert.equal(run.final, "Done.");
  assert.deepEqual(run.items.map((i) => i.k), ["text", "tool"]);
  assert.equal(run.items[0].text, "Looking first.");
  assert.equal(run.items[1].status, "ok");
  assert.deepEqual(run.usage, { input: 10, output: 20, cacheRead: 300, cacheWrite: 40, cost: 0.0123 });
  assert.equal(run.limits[0].rateLimitType, "five_hour");
  assert.ok(run.log.endsWith("/s1.jsonl"));
  assert.ok(updates.length > 0);
  assert.match(summary(run), /Its own log: .*s1\.jsonl/);
});

test("Codex's stream: a command, a file change, the answer and usage (cached input apart)", async () => {
  const d = tmp();
  const env = fakeCli(d, "codex", [
    { type: "thread.started", thread_id: "th1" },
    { type: "item.started", item: { id: "i1", type: "command_execution", command: "ls", status: "in_progress" } },
    { type: "item.completed", item: { id: "i1", type: "command_execution", command: "ls", aggregated_output: "a.js\n", exit_code: 0, status: "completed" } },
    { type: "item.completed", item: { id: "i2", type: "file_change", changes: [{ path: "a.js", kind: "update" }], status: "completed" } },
    { type: "item.completed", item: { id: "i3", type: "agent_message", text: "Changed a.js." } },
    { type: "turn.completed", usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 50 } },
  ]);
  const run = await runHarness({ harness: "codex", task: "t", folder: d, env });
  assert.equal(run.status, "ok");
  assert.equal(run.final, "Changed a.js.");
  assert.deepEqual(run.items.map((i) => `${i.k}:${i.name || ""}`), ["tool:command_execution", "tool:file_change", "text:"]);
  assert.deepEqual(run.usage, { input: 200, output: 50, cacheRead: 800, cacheWrite: 0, cost: 0 });
});

test("agy's stream (as recorded in SP-3): a tool step, the answer, usage", async () => {
  const d = tmp();
  const lines = readFileSync(new URL("../docs/evidence/stage-10/sp-3/stream-json-a8-b4.jsonl", import.meta.url), "utf8").trim().split("\n").slice(0, 8).map((l) => JSON.parse(l));
  const env = fakeCli(d, "agy", lines);
  const run = await runHarness({ harness: "agy", task: "t", folder: d, env });
  assert.equal(run.status, "ok");
  assert.equal(run.final, "done\n");
  const tool = run.items.find((i) => i.k === "tool");
  assert.equal(tool.name, "run_command");
  assert.equal(tool.input.CommandLine, "date > when.txt");
  assert.match(tool.output, /exited with code 0/);
  assert.equal(run.usage.input, 10877);
  assert.ok(run.log.endsWith("cbb5f423-2318-446e-91ae-099a961c084b.db"));
});

test("agy denied a permission: exit 0, nothing on stdout, a message on stderr, counts as a failure", async () => {
  const d = tmp();
  const env = fakeCli(d, "agy", [], { stderr: 'jetski: no output produced - a tool required the "command" permission' });
  const run = await runHarness({ harness: "agy", task: "t", folder: d, env });
  assert.equal(run.status, "error");
  assert.match(run.error, /permission/);
});

test("each run is one ledger line under its app's plan, with the limits it reported", () => {
  const d = tmp();
  const wallet = join(d, "Wallet");
  mkdirSync(join(d, "Sessions"));
  recordRun(wallet, { at: "2026-11-23T15:00:00.000Z", harness: "codex", plan: "chatgpt", model: "gpt-reserve", status: "ok", usage: { input: 200, output: 50, cacheRead: 800, cacheWrite: 0, cost: 0 }, limitsText: "0% of the 5-hour limit used; 37% of the 7-day limit used" });
  recordRun(wallet, { at: "2026-11-23T15:01:00.000Z", harness: "claude-code", plan: "claude", model: "claude-haiku-5-5", status: "ok", usage: { input: 10, output: 20, cacheRead: 300, cacheWrite: 40, cost: 0.0123 } });
  const rows = ledgerRows({ sessions: join(d, "Sessions"), wallet });
  assert.deepEqual(rows.map((r) => [r.source, r.plan, r.totals.total]), [["specialist:codex", "chatgpt", 1050], ["specialist:claude-code", "claude", 370]]);
  writeLedger({ sessions: join(d, "Sessions"), wallet });
  const back = readLedger(wallet);
  assert.match(back[0].note, /37% of the 7-day limit/);
  assert.equal(back[1].cost, 0.0123);
  assert.match(back[1].note, /API prices/);
  assert.match(toCsv(rows).split("\n")[0], /,note$/);
});

test("the page draws a run as nested steps: its tool calls and what it said", () => {
  const steps = specialistSteps({ sessionId: "s", items: [{ k: "text", text: "Hi" }, { k: "tool", id: "t1", name: "Edit", input: { file_path: "a" }, output: "ok", status: "ok" }, { k: "text", text: " " }] });
  assert.deepEqual(steps.map((s) => s.type), ["said", "step"]);
  assert.equal(steps[1].name, "Edit");
});
