// Talk to a running house from the shell, the way a page does: follow /api/stream, send a prompt,
// print the reply as it arrives, and return when pi settles. Used for checks.
//   node tools/ask.mjs "question" [--steer-at-tool "text"] [--stop-after ms] [--port 4870]
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const port = opt("--port") || process.env.GLASS_HOUSE_PORT || 4870;
const steer = opt("--steer-at-tool");
const stopAfter = opt("--stop-after");
const text = args.join(" ");
const base = `http://127.0.0.1:${port}`;
const post = (p, b) => fetch(`${base}/api/${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());

const res = await fetch(`${base}/api/stream`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = "";
let sent = false;
let steered = false;
const t0 = Date.now();
const out = (s) => process.stdout.write(s);
for (;;) {
  const { value, done } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const chunk = buf.slice(0, i);
    buf = buf.slice(i + 2);
    if (!chunk.startsWith("data: ")) continue;
    const msg = JSON.parse(chunk.slice(6));
    if (msg.kind === "snapshot" && !sent) {
      sent = true;
      const r = await post("prompt", { text });
      out(`[prompt] ${JSON.stringify(r)}\n`);
      if (stopAfter) setTimeout(async () => out(`\n[stop at ${Date.now() - t0} ms] ${JSON.stringify(await post("stop", {}))}\n`), Number(stopAfter));
      continue;
    }
    if (msg.kind !== "pi") continue;
    const ev = msg.ev;
    const e = ev.assistantMessageEvent;
    if (e?.type === "text_delta") out(e.delta);
    if (e?.type === "thinking_start") out("\n[thinking] ");
    if (e?.type === "thinking_delta") out(e.delta);
    if (e?.type === "thinking_end") out("\n");
    if (ev.type === "tool_execution_start") {
      out(`\n[tool ${ev.toolName}] ${JSON.stringify(ev.args)}\n`);
      if (steer && !steered) {
        steered = true;
        out(`[steer] ${JSON.stringify(await post("prompt", { text: steer }))}\n`);
      }
    }
    if (ev.type === "tool_execution_end") out(`[tool done ${ev.durationMs} ms]\n`);
    if (ev.type === "queue_update") out(`[queue] ${JSON.stringify(ev)}\n`);
    if (ev.type === "house_pi_exited") out(`\n[pi exited ${JSON.stringify(ev)}]\n`);
    if (ev.type === "message_end" && ev.message.role === "assistant") out(`\n[assistant ${ev.message.stopReason} ${ev.message.model}]\n`);
    if (ev.type === "agent_settled") {
      out(`\n[settled aborted=${ev.aborted} after ${Date.now() - t0} ms]\n`);
      process.exit(0);
    }
  }
}
