// The watches tool on a throwaway house (29 Nov). Run on the Mac the house is on. The same scratch house as
// tools/on-demand-check.mjs (copies, no keeper key, no screen, no wallpaper, no windows), with copies of his
// watch files (switched off, so no look runs) and of the recent looks and their steps. Plain requests go in;
// it reads what Glass House answered, which tools it called, and what changed in the copied watch files.
//   node tools/watches-check.mjs --house ~/House --scratch /tmp/gh-watches --out result.json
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
const PORT = Number(opt("--port", 4894));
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

// his watches, off (no look may run here: a look drives the real screen), and the looks with their steps
for (const f of readdirSync(join(H, "Desktop/Watches")).filter((n) => n.endsWith(".md"))) writeFileSync(join(work, "Watches", f), readFileSync(join(H, "Desktop/Watches", f), "utf8").replace(/^watching: on$/m, "watching: off"));
writeFileSync(join(data, "looks.jsonl"), readFileSync(join(live, "looks.jsonl"), "utf8").trim().split("\n").slice(-200).join("\n") + "\n");
mkdirSync(join(R, "sessions", "watches"), { recursive: true });
for (const f of readdirSync(join(S, "watches")).filter((n) => n.endsWith(".jsonl")).sort().slice(-60)) cpSync(join(S, "watches", f), join(R, "sessions", "watches", f));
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

// ---------------------------------------------------------------- plain requests
const txt = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(""));
const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const MESSAGES = [
  "List your watches: what each is set to, and when it looks next.",
  "What did the last few Reddit looks find? Read the steps of the latest one and tell me plainly whether it did a proper job.",
  "Change the Gmail watch to look every hour instead of every 30 minutes.",
];
const runs = [];
for (const text of MESSAGES) {
  for (let i = 0; i < 300 && (await get("hello")).streaming; i++) await sleep(1000);
  const before = lines().length;
  const t0 = Date.now();
  await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) });
  await sleep(3000);
  for (let i = 0; i < 600 && (await get("hello")).streaming; i++) await sleep(1000);
  await sleep(4000);
  for (let i = 0; i < 300 && (await get("hello")).streaming; i++) await sleep(1000);
  const after = lines().slice(before).filter((e) => e.type === "message").map((e) => e.message);
  const code = after.filter((m) => m.role === "assistant").flatMap((m) => (m.content || []).filter((c) => c.type === "toolCall").map((c) => (c.name === "codemode" ? String(c.arguments?.code || "") : c.name))).join("\n");
  runs.push({ asked: text, seconds: Math.round((Date.now() - t0) / 1000), watches_calls: [...code.matchAll(/watches\(\{[^)]*?action:\s*["']([a-z_]+)["']/g)].map((m) => m[1]), reply: after.filter((m) => m.role === "assistant").map((m) => txt(m.content)).filter(Boolean).at(-1)?.slice(0, 900) });
}
const gmail = readFileSync(join(work, "Watches", "Gmail.md"), "utf8").split("\n").slice(0, 8).join(" | ");
const result = { runs, gmail_now: gmail };
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
stopHouse();
process.exit(0);
