// A deep research run starts with its own context, on a throwaway house (29 Nov). Run on the Mac the house
// is on. The same scratch house as tools/on-demand-check.mjs (copies, no keeper key, no screen, no
// wallpaper, no windows), with a conversation in it; it asks for a research run, reads what the run's first
// model call starts with (the house's load for it, the message pi was sent, the request's size in
// Inkling's log), and stops the run before its first step can act, so nothing is handed to the team.
//   node tools/research-check.mjs --house ~/House --scratch /tmp/gh-research-check --out result.json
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
const OUT = opt("--out", join(R || ".", "result.json"));
const PORT = Number(opt("--port", 4891));
const CONV = opt("--conversation", "2026-11-29T14-24-59-070Z_01a227b1-e2bc-714e-a3a5-bcf45e2a833c");
const ON = { yes: true, all: true, files: "files" }[opt("--on-demand", "all")] ?? false;
if (!R) throw new Error("--scratch is needed");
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

// ---------------------------------------------------------------- one research run, stopped at its first call
// asked for as soon as pi is up (--settle seconds later, 0 by default): until 29 Nov the start's own "resume a
// run cut off by a restart" took a run asked for in that moment for one and sent it a second, resumed brief
await sleep(Number(opt("--settle", 0)) * 1000);
const INKLING_LOG = "/opt/homebrew/var/log/inference-inkling.log";
const logSize = () => (existsSync(INKLING_LOG) ? readFileSync(INKLING_LOG).length : 0);
const from = logSize();
const question = "Which movers ship a small household from Oregon to Portugal, and what do they cost?";
const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const before = lines().length;
const asked = await fetch(`${base}/api/research`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: question, effort: "quick", minutes: 15 }) }).then((r) => r.json());
let sent = null;
for (let i = 0; i < 120 && !sent; i++) {
  await sleep(500);
  sent = lines().slice(before).find((e) => e.type === "message" && e.message.role === "user")?.message || null;
}
// the request reaches Inkling: its log says so
let request = "";
for (let i = 0; i < 60 && !request; i++) {
  await sleep(500);
  request = readFileSync(INKLING_LOG).subarray(from).toString().split("\n").find((l) => /POST/.test(l)) || "";
}
const stopped = await fetch(`${base}/api/stop`, { method: "POST" }).then((r) => r.json()).catch((e) => ({ error: e.message }));
await sleep(3000);
const loads = JSON.parse(readFileSync(join(sessions, "load-now.json"), "utf8")).loads;
const load = loads[0];
const text = (sent?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
const steps = lines().slice(before).filter((e) => e.type === "message" && e.message.role === "assistant").flatMap((e) => (e.message.content || []).filter((c) => c.type === "toolCall").map((c) => c.name));
const result = {
  asked,
  stopped,
  load: { for: load?.for?.slice(0, 120), loaded: load?.loaded, chars: load?.block?.length, starts: load?.block?.slice(0, 400), has: { skill: /## Your method: the deep-research skill/.test(load?.block || ""), exchanges: /last \d* ?exchange/i.test(load?.block || ""), note: /Where this conversation stands/.test(load?.block || ""), wake: /# How I wake/.test(load?.block || "") } },
  message: { chars: text.length, starts: text.slice(0, 200), hint: /\[From the decision model:/.test(text) },
  request: request.trim(),
  tools_run_before_stop: steps,
  resumed_briefs: lines().slice(before).filter((e) => e.type === "message" && e.message.role === "user" && /^\[deep research:[^\]]*resumed\]/.test((e.message.content || []).map((c) => c.text || "").join(""))).length,
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
writeFileSync(join(R, "house-output.log"), log.join(""));
console.log(JSON.stringify(result, null, 2));
stopHouse();
process.exit(0);
