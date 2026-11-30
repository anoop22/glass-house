// Stage 18: reading the CLIs' own records of an interactive run, and where work windows go.
import { test } from "node:test";
import assert from "node:assert/strict";
import { claudeTranscriptReader, codexRolloutReader } from "../house/visible.mjs";
import { readers } from "../house/specialists.mjs";
import { layout } from "../house/workwin.mjs";

const fresh = () => ({ items: [], limits: [], final: "", usage: null });

test("Claude Code's transcript: tools, answer, usage counted once per message, sub-agents left out", () => {
  const run = fresh();
  const read = claudeTranscriptReader(readers["claude-code"]);
  const usage = { input_tokens: 3, output_tokens: 10, cache_read_input_tokens: 100, cache_creation_input_tokens: 5 };
  read(run, { type: "user", message: { content: "do it" } });
  read(run, { type: "assistant", message: { id: "m1", model: "claude-haiku-5-5", usage, content: [{ type: "tool_use", id: "t1", name: "WebSearch", input: { query: "x" } }] } });
  read(run, { type: "assistant", isSidechain: true, message: { id: "s1", usage, content: [{ type: "tool_use", id: "t9", name: "WebFetch", input: {} }] } });
  read(run, { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "found" }] } });
  read(run, { type: "assistant", message: { id: "m2", usage, content: [{ type: "text", text: "Done." }] } });
  read(run, { type: "assistant", message: { id: "m2", usage, content: [{ type: "text", text: "Done." }] } });
  assert.equal(run.items.filter((i) => i.k === "tool").length, 1);
  assert.equal(run.items[0].status, "ok");
  assert.equal(run.final, "Done.");
  assert.equal(run.model, "claude-haiku-5-5");
  assert.deepEqual(run.usage, { input: 6, output: 20, cacheRead: 200, cacheWrite: 10, cost: 0 });
});

test("Claude Code's transcript: an error it gives up on ends the turn", () => {
  const run = fresh();
  claudeTranscriptReader(readers["claude-code"])(run, { type: "assistant", isApiErrorMessage: true, error: "model_not_found", message: { model: "<synthetic>", content: [{ type: "text", text: "There's an issue with the selected model" }] } });
  assert.ok(run.turnDone);
  assert.match(run.error, /selected model/);
});

test("Codex's rollout: messages, tool calls and results, usage, the end of the turn", () => {
  const run = fresh();
  const read = codexRolloutReader();
  read(run, { type: "session_meta", payload: { id: "th1", cwd: "/x" } });
  read(run, { type: "turn_context", payload: { model: "gpt-6.2-sol" } });
  read(run, { type: "response_item", payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: 'text(await tools.exec_command({cmd:"ls -1","workdir":"/x"}))' } });
  read(run, { type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "a\nb" }] } });
  read(run, { type: "response_item", payload: { type: "message", role: "assistant", id: "m1", phase: "final_answer", content: [{ type: "output_text", text: "Two files." }] } });
  read(run, { type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 60, output_tokens: 7 } } } });
  read(run, { type: "event_msg", payload: { type: "task_complete", last_agent_message: "Two files." } });
  assert.equal(run.sessionId, "th1");
  assert.equal(run.model, "gpt-6.2-sol");
  const t = run.items.find((i) => i.k === "tool");
  assert.equal(t.input.command, "ls -1");
  assert.equal(t.status, "ok");
  assert.equal(run.final, "Two files.");
  assert.deepEqual(run.usage, { input: 40, output: 7, cacheRead: 60, cacheWrite: 0, cost: 0 });
  assert.ok(run.turnDone);
});

test("work windows: runs share the right-hand column, quiet windows sit under them, nothing overlaps", () => {
  const ws = [
    { id: "a", kind: "run", opened: "2026-11-24T10:00:00Z" },
    { id: "b", kind: "run", opened: "2026-11-24T10:01:00Z" },
    { id: "c", kind: "console", opened: "2026-11-24T09:00:00Z" },
  ];
  const p = layout(ws);
  for (const k of Object.keys(p)) assert.ok(p[k].x >= 480 && p[k].x + p[k].width <= 1024, k);
  assert.ok(p.a.y + p.a.height <= p.b.y || p.b.y + p.b.height <= p.a.y);
  assert.ok(p.c.y >= Math.max(p.a.y + p.a.height, p.b.y + p.b.height));
});

test("the pages a run reads: fetch tools and fetching shell commands, not searches", async () => {
  const { urlsOf } = await import("../house/sources.mjs");
  assert.deepEqual(urlsOf({ k: "tool", name: "WebFetch", input: { url: "https://a.org/x", prompt: "p" } }), ["https://a.org/x"]);
  assert.deepEqual(urlsOf({ k: "tool", name: "read_url_content", input: { Url: "https://b.org" } }), ["https://b.org"]);
  assert.deepEqual(urlsOf({ k: "tool", name: "Bash", input: { command: 'curl -sL "https://c.org/p" | sed 1d' } }), ["https://c.org/p"]);
  assert.deepEqual(urlsOf({ k: "tool", name: "Bash", input: { command: "echo https://d.org > f" } }), []);
  assert.deepEqual(urlsOf({ k: "tool", name: "WebSearch", input: { query: "x" } }), []);
  assert.deepEqual(urlsOf({ k: "tool", name: "web_search", input: { action: { type: "open_page", url: "https://e.org" } } }), ["https://e.org"]);
});
