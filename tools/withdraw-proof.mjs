// The Stop-withdraws-the-request proof, run against a live house: start a new conversation, ask
// for a long story, press Stop after a moment, kill pi so the conversation is resumed from its
// file by a new pi, then ask something unrelated. Prints the session file's last entries.
//   node tools/withdraw-proof.mjs [port] [stopAfterMs] [second prompt]
import { execFileSync } from "node:child_process";
const childOf = (pid) => {
  try {
    return execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim();
  } catch {
    return ""; // between pi dying and the new one starting
  }
};
const port = process.argv[2] || 4870;
const stopAfter = Number(process.argv[3] || 3000);
const second = process.argv[4] || "Without tools: what is 7 times 6?";
const base = `http://127.0.0.1:${port}`;
const post = (p, b = {}) => fetch(`${base}/api/${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function settled(t0) {
  const res = await fetch(`${base}/api/stream`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value } = await reader.read();
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const msg = JSON.parse(buf.slice(6, i));
      buf = buf.slice(i + 2);
      if (msg.kind === "pi" && msg.ev.type === "agent_settled") {
        reader.cancel();
        return { aborted: msg.ev.aborted, at: Date.now() - t0 };
      }
    }
  }
}

await post("sessions/new");
let t0 = Date.now();
let done = settled(t0);
console.log("prompt 1:", await post("prompt", { text: "Write a 600-word story about a glass house. No tools." }));
await sleep(stopAfter);
const s = Date.now();
console.log(`stop pressed at ${s - t0} ms:`, await post("stop"));
console.log(`stop answered after ${Date.now() - s} ms`);
console.log("settled:", await done);

const hello = await fetch(`${base}/api/hello`).then((r) => r.json());
const piPid = childOf(hello.pid);
console.log(`killing pi ${piPid} so the conversation is resumed from its file`);
process.kill(Number(piPid), "SIGKILL");
for (let k = 0; k < 40; k++) {
  await sleep(250);
  const h = await fetch(`${base}/api/hello`).then((r) => r.json());
  const now = childOf(hello.pid);
  if (h.piUp && now && now !== piPid) { console.log(`new pi ${now}`); break; }
}
await sleep(1000);
t0 = Date.now();
done = settled(t0);
console.log("prompt 2:", await post("prompt", { text: second }));
console.log("settled:", await done);
const st = await fetch(`${base}/api/sessions`).then((r) => r.json());
console.log("session file:", st.find((x) => x.current).file);
