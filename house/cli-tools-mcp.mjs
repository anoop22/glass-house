// pi's tools, shown to a CLI model (Claude Code, agy) as an MCP server so the model calls them in
// its own native way. This server never runs a tool: pi does. The CLI provider
// (house/pi-ext/cli-provider.ts) stops the CLI as soon as the model's message asking for a tool is
// complete, and hands the call to pi; a call that reaches here is simply left unanswered.
//   node cli-tools-mcp.mjs <tools.json>      tools.json: [{name, description, parameters}]
import { readFileSync } from "node:fs";

const tools = JSON.parse(readFileSync(process.argv[2], "utf8"));
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
let buf = "";
process.stdin.on("data", (d) => {
  buf += d;
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let req;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    if (req.id === undefined) continue; // a notification
    if (req.method === "initialize")
      send({ id: req.id, result: { protocolVersion: req.params?.protocolVersion || "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "pi", version: "1" } } });
    else if (req.method === "tools/list")
      send({ id: req.id, result: { tools: tools.map((t) => ({ name: t.name, description: t.description || "", inputSchema: t.parameters || { type: "object", properties: {} } })) } });
    else if (req.method === "tools/call") {
      // left unanswered on purpose: pi runs the tool, and the CLI is stopped before it waits long
    } else if (req.method === "ping") send({ id: req.id, result: {} });
    else send({ id: req.id, error: { code: -32601, message: "not here" } });
  }
});
process.stdin.on("end", () => process.exit(0));
