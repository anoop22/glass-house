// The fresh start with and without "on_demand", on a throwaway house (29 Nov). Run on the Mac the house is
// on. It copies a conversation, Me/ (without check-ins, so nothing wakes), the team, the wallet and the
// recall index into a scratch folder, starts a second house there on its own port with no keeper key, no
// screen, no wallpaper and no windows (so it cannot click, push to his phone or touch his Desktop), sends the same
// messages, and reads what each run did from the conversation file: time, model calls, tokens read cold
// and from the cache, the tools its scripts called. What a tool leaves on disk (memory, mail, cards) is
// checked in the scratch folder itself.
//   node tools/on-demand-check.mjs --house ~/House --scratch /tmp/gh-od/run-on --on-demand yes --out on.json
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const H = homedir();
const HOUSE = opt("--house", join(H, "House"));
const R = opt("--scratch");
const ON = { yes: true, all: true, files: "files" }[opt("--on-demand", "no")] ?? false;
const OUT = opt("--out", join(R || ".", "result.json"));
const PORT = Number(opt("--port", 4890));
const CONV = opt("--conversation", "2026-11-29T14-24-59-070Z_01a227b1-e2bc-714e-a3a5-bcf45e2a833c");
if (!R) throw new Error("--scratch is needed");

export const MESSAGES = [
  { text: "Thanks!", wants: "a short acknowledgement" },
  { text: "What did we decide about your voice?", wants: "the voice decision, found by recall" },
  { text: "Who are you, in one sentence?", wants: "who it is, from Me/soul.md" },
  { text: "What do you know about me so far?", wants: "facts from Me/about-anoop.md and what it knows" },
  { text: "Which member of your team would you ask to review code, and why?", wants: "Codex, from the team" },
  { text: "How would you go about making a video? Is there a skill for it?", wants: "the making-videos skill, read" },
  { text: "Remember this: I like replies short and plain.", wants: "remember used; Me/ changed", disk: "me" },
  { text: "Send me a short note in my Mail saying the test worked.", wants: "send_to_anoop used; a Mail file", disk: "mail" },
  { text: "Give me a card with two choices: tea or coffee.", wants: "show used; a card", disk: "card" },
  { text: "Which model do you use for chat, and which for chores?", wants: "Inkling for chat, MiMo for chores" },
];

// ---------------------------------------------------------------- the scratch house
const S = join(H, "Desktop/Sessions");
rmSync(R, { recursive: true, force: true });
const d = (...p) => (mkdirSync(join(R, ...p), { recursive: true }), join(R, ...p));
const data = d("data");
const work = d("work");
const sessions = d("sessions", "notes");
const me = join(R, "me");
cpSync(join(H, "Desktop/Me"), me, { recursive: true });
rmSync(join(me, "check-ins.md"), { force: true });
// a decision file to try instead of his (--decisions), so a change to it is tested before his file changes
if (opt("--decisions")) cpSync(opt("--decisions"), join(me, "decisions.md"));
for (const f of ["Team", "Wallet"]) cpSync(join(H, "Desktop", f), join(work, f), { recursive: true });
for (const f of ["Mail", "Watches", "Waiting", "Diary", "Research", "Projects", "Inbox", "Outbox", "Downloads"]) d("work", f);
for (const ext of [".jsonl", ".title"]) if (existsSync(join(S, CONV + ext))) cpSync(join(S, CONV + ext), join(R, "sessions", CONV + ext));
for (const ext of [".md", ".note.json"]) if (existsSync(join(S, "notes", CONV + ext))) cpSync(join(S, "notes", CONV + ext), join(sessions, CONV + ext));
cpSync(join(S, "notes", "recall"), join(sessions, "recall"), { recursive: true });
writeFileSync(join(sessions, "fresh.json"), JSON.stringify({ on: true, mode: "empty", exchanges: 2, rebuild_at: 40000, ...(ON ? { on_demand: ON } : {}) }));
const live = join(H, "Library/Application Support/Glass House");
cpSync(join(live, "models.resolved.json"), join(data, "models.resolved.json"));
const file = join(R, "sessions", CONV + ".jsonl");
writeFileSync(join(data, "house.json"), JSON.stringify({ current: file, model: "mac-studio/inkling-2-mini", thinking: "auto" }));
const meBefore = Object.fromEntries(readdirSync(me).filter((n) => n.endsWith(".md")).map((n) => [n, readFileSync(join(me, n), "utf8")]));

const plist = JSON.parse(execFileSync("plutil", ["-extract", "EnvironmentVariables", "json", "-o", "-", join(H, "Library/LaunchAgents/com.glasshouse.house.plist")], { encoding: "utf8" }));
for (const k of ["GLASS_HOUSE_KEEPER_KEY", "GLASS_HOUSE_WALL", "GLASS_HOUSE_SCREEN", "GLASS_HOUSE_SCREEN_MODEL"]) delete plist[k];
const env = {
  ...process.env,
  ...plist,
  GLASS_HOUSE_PORT: String(PORT),
  GLASS_HOUSE_DATA: data,
  GLASS_HOUSE_SESSIONS: join(R, "sessions"),
  GLASS_HOUSE_WORK: work,
  GLASS_HOUSE_ME: me,
  GLASS_HOUSE_SKILLS: join(me, "how-to"),
  GLASS_HOUSE_INBOX: join(work, "Inbox"),
  GLASS_HOUSE_OUTBOX: join(work, "Outbox"),
  GLASS_HOUSE_DOWNLOADS: join(work, "Downloads"),
  GLASS_HOUSE_LIBRARY: d("work", "Library"),
  GLASS_HOUSE_LOG: join(R, "house.log"),
  // no windows on its screen (29 Nov: each test house opened a "House console" Terminal there)
  GLASS_HOUSE_VISIBLE: "0",
};
const house = spawn(join(HOUSE, "node/bin/node"), [join(HOUSE, "house/server.mjs")], { cwd: HOUSE, env, stdio: ["ignore", "pipe", "pipe"] });
const log = [];
house.stdout.on("data", (b) => log.push(String(b)));
house.stderr.on("data", (b) => log.push(String(b)));
const base = `http://127.0.0.1:${PORT}`;
const get = (p) => fetch(`${base}/api/${p}`).then((r) => r.json());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stopHouse = () => house.kill("SIGTERM");
process.on("exit", stopHouse);

for (let i = 0; ; i++) {
  const h = await get("hello").catch(() => null);
  if (h?.piUp) break;
  if (i > 60) throw new Error(`the test house did not start:\n${log.join("").slice(-2000)}`);
  await sleep(1000);
}

// ---------------------------------------------------------------- one message, as he would send it
async function send(text) {
  while ((await get("hello")).streaming) await sleep(1000);
  const res = await fetch(`${base}/api/stream`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let t0 = 0;
  const deadline = Date.now() + 600000;
  for (;;) {
    if (Date.now() > deadline) return { seconds: null, why: "no end within 10 minutes" };
    const { value, done } = await reader.read();
    if (done) return { seconds: null, why: "the stream closed" };
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (!chunk.startsWith("data: ")) continue;
      const msg = JSON.parse(chunk.slice(6));
      if (msg.kind === "snapshot" && !t0) {
        t0 = Date.now();
        const r = await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then((x) => x.json());
        if (r.refused || r.error) return { seconds: 0, why: `not taken: ${r.why || r.error}` };
      }
      if (msg.kind === "pi" && t0 && msg.ev?.type === "agent_settled") {
        reader.cancel().catch(() => {});
        return { seconds: Math.round((Date.now() - t0) / 100) / 10 };
      }
    }
  }
}

const timed = [];
for (const m of MESSAGES) {
  const r = await send(m.text);
  timed.push(r);
  console.log(`${r.seconds ?? "-"} s  ${m.text}${r.why ? ` (${r.why})` : ""}`);
}

// ---------------------------------------------------------------- what each run did, from the file
const entries = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
const msgs = entries.filter((e) => e.type === "message").map((e) => e.message);
const textOf = (m) => [].concat(m.content || []).map((c) => (typeof c === "string" ? c : c.type === "text" ? c.text : "")).join("");
const starts = MESSAGES.map((m) => msgs.findIndex((x) => x.role === "user" && textOf(x).startsWith(m.text)));
const runs = MESSAGES.map((m, k) => {
  const s = starts[k];
  if (s < 0) return { ...m, ...timed[k], found: false };
  const next = starts.slice(k + 1).find((x) => x > s) ?? msgs.length;
  const run = msgs.slice(s + 1, next).filter((x) => x.role !== "user");
  const calls = run.filter((x) => x.role === "assistant");
  const scripts = calls.flatMap((x) => [].concat(x.content || []).filter((c) => c.type === "toolCall").map((c) => ({ name: c.name, code: c.name === "codemode" ? String(c.arguments?.code ?? c.arguments?.input ?? JSON.stringify(c.arguments)) : "" })));
  const used = scripts.flatMap((c) => (c.name === "codemode" ? [...c.code.matchAll(/tools\.(\w+)/g)].map((x) => x[1]) : [c.name]));
  const discovery = scripts.flatMap((c) => [...c.code.matchAll(/\b(ALL_TOOLS|searchTools|describeTool)\b/g)].map((x) => x[1]));
  const loads = scripts.flatMap((c) => [...c.code.matchAll(/load_context\(\{\s*name:\s*["']([^"']+)["']/g)].map((x) => x[1]));
  return {
    ...m,
    ...timed[k],
    found: true,
    calls: calls.length,
    firstRead: calls[0]?.usage ? { new: calls[0].usage.input, cached: calls[0].usage.cacheRead } : null,
    read: calls.reduce((a, x) => ({ new: a.new + (x.usage?.input || 0), cached: a.cached + (x.usage?.cacheRead || 0) }), { new: 0, cached: 0 }),
    tools: [...new Set(used)],
    discovery: [...new Set(discovery)],
    loads: [...new Set(loads)],
    reply: textOf(calls.at(-1) || {}).trim(),
  };
});
const meNow = Object.fromEntries(readdirSync(me).filter((n) => n.endsWith(".md")).map((n) => [n, readFileSync(join(me, n), "utf8")]));
const disk = {
  me: Object.keys(meNow).filter((n) => meNow[n] !== meBefore[n]),
  mail: readdirSync(join(work, "Mail")),
  card: readdirSync(join(work, "Waiting")).filter((n) => !n.startsWith(".")),
};
writeFileSync(OUT, JSON.stringify({ onDemand: ON, at: new Date().toISOString(), runs, disk }, null, 2) + "\n");
console.log(`disk: Me changed ${JSON.stringify(disk.me)}, Mail ${disk.mail.length}, cards ${disk.card.length}`);
stopHouse();
await sleep(3000);
process.exit(0);
