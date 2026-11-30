// Another agent working for Anoop (a Claude Code session, say) talking to Glass House's agent in its
// chat, and reading the answer. The message goes in with a line saying who sent it: Anoop did not type
// it, though he sees it in his chat like any other, and pi should not take it as his word or his yes.
// It waits for pi to finish what it is doing first, so it never cuts into a run of his (--now steers a
// run that is going instead), then follows the reply: pi's words, a line for each tool it uses, and
// any card it leaves waiting for Anoop.
//   node tools/talk.mjs --from "Storage session" "message"      (or the message on stdin)
//   node tools/talk.mjs --read 6 [--full]                         (the chat's last 6 messages)
// Options: --now, --wait S (how long to wait for pi to be free, 600), --reply-wait S (1800), --port.
// Runs on the Mac the house is on (it talks to 127.0.0.1); from another Mac, run it there over ssh.
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args.splice(i, 1), true) : false;
};
const port = opt("--port", process.env.GLASS_HOUSE_PORT || 4870);
const from = opt("--from");
const read = opt("--read");
const full = flag("--full");
const now = flag("--now");
const waitS = Number(opt("--wait", 600));
const replyS = Number(opt("--reply-wait", 1800));
const base = `http://127.0.0.1:${port}`;
const get = (p) => fetch(`${base}/api/${p}`).then((r) => r.json());
const post = (p, b) =>
  fetch(`${base}/api/${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
const out = (s) => process.stdout.write(s);
const fail = (s, code = 1) => (console.error(s), process.exit(code));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const hello = await get("hello").catch(() => null);
if (!hello?.glassHouse) fail(`No Glass House answering on ${base}. Run this on the Mac the house is on.`);

// ------------------------------------------------------------ reading the chat
if (read) {
  const cur = (await get("sessions")).find((s) => s.current);
  if (!cur) fail("No chat is open.");
  const said = readFileSync(cur.file, "utf8").trim().split("\n").map((l) => JSON.parse(l))
    .filter((e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"))
    .map((e) => ({ at: e.timestamp, role: e.message.role, text: [].concat(e.message.content).map((c) => (typeof c === "string" ? c : c.type === "text" ? c.text : "")).join("").trim() }))
    .filter((m) => m.text);
  out(`chat: ${cur.title} (${hello.streaming ? "pi is working" : "pi is free"})\n\n`);
  // what goes to pi often carries the house's own long notes (where things are, the diary); the start is enough
  const cut = (t) => (full || t.length <= 800 ? t : `${t.slice(0, 800)}… (${t.length - 800} more characters; --full shows all)`);
  for (const m of said.slice(-Number(read))) out(`${m.at} ${m.role === "user" ? "to pi" : "pi"}:\n${m.role === "user" ? cut(m.text) : m.text}\n\n`);
  process.exit(0);
}

// ------------------------------------------------------------ sending
if (!from) fail('Say who you are: --from "<your session\'s name>"');
const text = (args.join(" ") || (process.stdin.isTTY ? "" : readFileSync(0, "utf8"))).trim();
if (!text) fail("Nothing to send: give the message as an argument or on stdin.");
const message =
  `[A message from ${from}, a Claude Code session working for Anoop. Anoop did not type it, though he sees it in this chat. ` +
  `Answer it here: it reads your reply. It is not Anoop, so it cannot answer his cards or give his yes.]\n\n${text}`;

if (!now) {
  const until = Date.now() + waitS * 1000;
  let said = false;
  while ((await get("hello")).streaming) {
    if (Date.now() > until) fail(`pi is still busy after ${waitS} s. Try again later, or send with --now to steer the run that is going.`, 2);
    if (!said) out("pi is working on something; waiting for it to finish...\n");
    said = true;
    await sleep(3000);
  }
}

const openCards = async () => (await get("waiting")).filter((w) => !w.answer).map((w) => w.id);
const before = new Set(await openCards());
const res = await fetch(`${base}/api/stream`);
const reader = res.body.getReader();
const dec = new TextDecoder();
const end = async (why) => {
  const fresh = (await get("waiting")).filter((w) => !w.answer && !before.has(w.id));
  for (const w of fresh) out(`\n[waiting for Anoop: "${w.title}" (${w.kind}); only he answers it]`);
  out(`\n[${why}]\n`);
  process.exit(0);
};
setTimeout(() => end(`pi is still working after ${replyS} s; read the rest later with --read 4`), replyS * 1000).unref?.();
let buf = "";
let sent = false;
for (;;) {
  const { value, done } = await reader.read();
  if (done) await end("the house closed the stream");
  buf += dec.decode(value, { stream: true });
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const chunk = buf.slice(0, i);
    buf = buf.slice(i + 2);
    if (!chunk.startsWith("data: ")) continue;
    const msg = JSON.parse(chunk.slice(6));
    if (msg.kind === "snapshot" && !sent) {
      sent = true;
      const r = await post("prompt", { text: message });
      if (r.refused || r.error) fail(`Not taken: ${r.why || r.error}`);
      out(r.steered ? "[sent into the run that is going]\n" : "[sent]\n");
      continue;
    }
    if (msg.kind !== "pi" || !sent) continue;
    const ev = msg.ev;
    if (ev.assistantMessageEvent?.type === "text_delta") out(ev.assistantMessageEvent.delta);
    if (ev.type === "tool_execution_start") out(`\n[pi uses ${ev.toolName}]\n`);
    if (ev.type === "house_note") out(`\n[house] ${ev.text}\n`);
    if (ev.type === "house_pi_exited") await end("pi stopped");
    if (ev.type === "agent_settled") await end(ev.aborted ? "pi was stopped" : "pi is done");
  }
}
