// Print a session file's entries as one plain line each, for evidence: role, model, stop reason,
// tool calls and text. Usage: node tools/show-session.mjs <file> [--last N]
import { readFileSync } from "node:fs";
const [file, flag, n] = process.argv.slice(2);
let lines = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
if (flag === "--last") lines = lines.slice(-Number(n));
const short = (s, k = 300) => (s.length > k ? s.slice(0, k) + "…" : s).replace(/\n/g, "⏎");
for (const e of lines) {
  if (e.type === "session") { console.log(`session ${e.id} cwd=${e.cwd}`); continue; }
  if (e.type === "model_change") { console.log(`${e.timestamp} model_change ${e.provider}/${e.modelId}`); continue; }
  if (e.type !== "message") { console.log(`${e.timestamp} ${e.type}`); continue; }
  const m = e.message;
  if (m.role === "system") { console.log(`${e.timestamp} system (sections: ${Object.keys(m.sections || {}).join(", ")})`); continue; }
  const parts = (Array.isArray(m.content) ? m.content : [{ type: "text", text: m.content }]).map((c) =>
    c.type === "text" ? `text: ${short(c.text)}` : c.type === "thinking" ? `thinking: ${short(c.thinking, 80)}` : c.type === "toolCall" ? `call ${c.name} ${JSON.stringify(c.arguments)}` : c.type);
  const meta = m.role === "assistant" ? ` [${m.model} ${m.stopReason} tokens=${m.usage?.totalTokens}]` : m.role === "toolResult" ? ` [${m.toolName} ${m.isError ? "error" : "ok"} ${m.durationMs} ms]` : "";
  console.log(`${e.timestamp} ${m.role}${meta} ${parts.join(" | ")}`);
}
