// CH-12 check against a live house: a page that loads mid-run (a reload) must have everything the
// session file has, and keep streaming to the end. Sends a prompt, connects a fresh page after
// joinAfterMs, and compares that page's conversation (built with page/conversation.js) with the
// session file: at the moment it joined, and again when the run settles (before the page is sent
// the post-run snapshot).
//   node tools/reload-check.mjs "prompt" [joinAfterMs]
import { readFileSync } from "node:fs";
import { Conversation } from "../page/conversation.js";

const base = `http://127.0.0.1:${process.env.GLASS_HOUSE_PORT || 4870}`;
const [text, joinAfter = "6000"] = process.argv.slice(2);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fileMessages = (file) =>
  readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "message" && e.message.role !== "system").map((e) => e.message);
// what matters for "nothing missing": role, the text, thinking, tool calls and results
const essence = (m) => JSON.stringify({ role: m.role, content: m.content, toolCallId: m.toolCallId, stopReason: m.stopReason });

await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
await sleep(Number(joinAfter));

const res = await fetch(`${base}/api/stream`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = "";
let conv = null;
let file = null;
let live = 0;
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  let i;
  let settled = false;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const msg = JSON.parse(buf.slice(6, i));
    buf = buf.slice(i + 2);
    if (msg.kind === "snapshot" && !conv) {
      conv = Conversation.from(msg);
      file = msg.session.file;
      const onDisk = fileMessages(file);
      const have = new Set(conv.messages.filter((m) => m.role !== "system").map(essence));
      const missing = onDisk.filter((m) => !have.has(essence(m)));
      console.log(`joined ${joinAfter} ms into the run: the file had ${onDisk.length} messages; the page had all but ${missing.length}`);
      console.log(`  the run so far came as ${msg.run?.events.length ?? 0} events; in the file this run had written ${onDisk.length - msg.history.filter((m) => m.role !== "system").length} messages`);
      const step = conv.blocks({ streaming: true }).filter((b) => b.type === "step").at(-1);
      if (step) console.log(`  latest step on the page: ${step.name} ${step.status}`);
    } else if (msg.kind === "pi" && conv) {
      live++;
      conv.apply(msg.ev);
      if (msg.ev.type === "agent_settled") settled = true;
    }
  }
  if (settled) break;
}
await sleep(300);
const onDisk = fileMessages(file).map(essence);
const page = conv.messages.filter((m) => m.role !== "system").map(essence);
console.log(`then ${live} live events; at the end: file ${onDisk.length} messages, page ${page.length}; identical: ${JSON.stringify(onDisk) === JSON.stringify(page)}`);
process.exit(JSON.stringify(onDisk) === JSON.stringify(page) ? 0 : 1);
