import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { listSessions, readEntries, branch, tokenTotals, told, filesTouched } from "../house/sessions.mjs";
import { SESSIONS, STREAM_SESSION, TOKENS_SESSION, CODEMODE_SESSION, NEEDS_RECORDING } from "./helpers.mjs";

test("the list is every session file in the folder, newest activity first, titled by name", { skip: NEEDS_RECORDING }, () => {
  const list = listSessions(SESSIONS);
  assert.deepEqual(list.map((s) => s.file.split("/").pop()).sort(), readdirSync(SESSIONS).filter((n) => n.endsWith(".jsonl")).sort());
  assert.deepEqual(list.map((s) => s.title), ["pi-6 tokens", "pi-5 codemode", "pi-4 rpc stream"]);
  for (let i = 1; i < list.length; i++) assert.ok(list[i - 1].last >= list[i].last);
});

test("token totals from the file match the PI-6 spike's three-way check (7299 tokens, $0.00060021)", { skip: NEEDS_RECORDING }, () => {
  const t = tokenTotals(readEntries(TOKENS_SESSION));
  assert.equal(t.input, 2593);
  assert.equal(t.output, 162);
  assert.equal(t.cacheRead, 4544);
  assert.equal(t.cacheWrite, 0);
  assert.equal(t.total, 7299);
  assert.equal(t.cost.toFixed(8), "0.00060021");
  assert.equal(t.records, 4); // three answers and the aborted one (zero usage)
  assert.equal(t.estimated, false); // every cost is OpenRouter's billed figure
});

test("usage outside assistant messages counts too: usage entries, compaction, tool results", () => {
  const u = (n, total, fromProvider = true) => ({ input: n, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: n, cost: { total, totalFromProvider: fromProvider } });
  const t = tokenTotals([
    { type: "message", message: { role: "assistant", usage: u(10, 0.1) } },
    { type: "message", message: { role: "toolResult", usage: u(5, 0.05) } },
    { type: "usage", usage: u(3, 0.03, false) },
    { type: "compaction", usage: u(2, 0.02) },
    { type: "message", message: { role: "user" } },
  ]);
  assert.equal(t.total, 20);
  assert.equal(t.cost.toFixed(2), "0.20");
  assert.equal(t.estimated, true);
});

test("the branch follows parentId back from the last entry", { skip: NEEDS_RECORDING }, () => {
  const b = branch(readEntries(STREAM_SESSION));
  assert.equal(b[0].type, "session_info");
  for (let i = 1; i < b.length; i++) assert.equal(b[i].parentId, b[i - 1].id);
});

test("what it was told: pi's sections, the context file by path, skills", { skip: NEEDS_RECORDING }, () => {
  const t = told(readEntries(STREAM_SESSION));
  assert.ok(t.sections.preamble.startsWith("You are a coding assistant"));
  // pi walked up from the spike's work folder and loaded two AGENTS.md files, home's first
  assert.deepEqual(t.contextFiles.map((f) => f.path.replace(/^\/Users\/[^/]+/, "~")), ["~/AGENTS.md", "~/Desktop/claude-code/AGENTS.md"]);
  assert.ok(t.contextFiles[0].content.includes("Repository Guidelines"));
  // the later system message (tools turned off for the story) patched the tools section
  assert.ok(t.sections.tools.includes("(none)"));
  assert.deepEqual(t.skills, []);
  const skilled = told([
    {
      type: "message",
      id: "s",
      message: { role: "system", sections: { skills: "<skills>\n<available_skills>\n  <skill>\n    <name>glass</name>\n    <description>Greets.</description>\n    <location>/x/glass/SKILL.md</location>\n  </skill>\n</available_skills>\n</skills>" } },
    },
  ]);
  assert.deepEqual(skilled.skills, [{ name: "glass", description: "Greets.", location: "/x/glass/SKILL.md" }]);
});

test("files touched: read and changed, from the calls in the file", () => {
  const messages = branch(readEntries(CODEMODE_SESSION)).filter((e) => e.type === "message").map((e) => e.message);
  assert.deepEqual(filesTouched(messages), []); // codemode's inner reads are not top-level calls
  const call = (id, name, path) => ({ type: "toolCall", id, name, arguments: { path } });
  const files = filesTouched([
    { role: "assistant", content: [call("1", "read", "a.md"), call("2", "write", "b.md"), call("3", "edit", "c.md")] },
    { role: "toolResult", toolCallId: "3", isError: true },
    { role: "assistant", content: [call("4", "edit", "a.md"), call("5", "bash", "x")] },
  ]);
  assert.deepEqual(files, [
    { path: "a.md", kind: "changed", failed: false },
    { path: "b.md", kind: "changed", failed: false },
    { path: "c.md", kind: "changed", failed: true },
  ]);
});
