// Carrying on after a reply, on a throwaway house (29 Nov). Run on the Mac the house is on. The same scratch
// house as tools/on-demand-check.mjs (copies, no keeper key, no screen, no wallpaper, no windows). Two
// messages: one asks it to work in steps with keep_going (the house should start each next step itself), one
// asks for a reply that only promises (the decision model should find it unfinished and the house send it
// back). It reads the conversation file for what started each run, and the house's own lines.
//   node tools/keep-going-check.mjs --house ~/House --scratch /tmp/gh-keep-going --out result.json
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
const PORT = Number(opt("--port", 4892));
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

// ---------------------------------------------------------------- two messages, each with what follows it
const txt = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(""));
const lines = () => readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
async function idleFor(ms) {
  // idle and staying idle: a follow-on run starts within a second or two of the end
  let quiet = 0;
  for (let i = 0; i < 900 && quiet < ms; i += 1) {
    const h = await get("hello").catch(() => ({}));
    quiet = h.streaming ? 0 : quiet + 1000;
    await sleep(1000);
  }
}
// the folder named in full: told "your working folder", it wrote to the real Desktop (29 Nov)
const MESSAGES = [
  `A test of working in steps: write the word one into ${join(work, "notes", "steps.txt")} (make the folder), then call tools.keep_going saying the next step is to add the word two to that file, and end your turn with one short line. In each later run do the next step the same way, adding three, then stop after three with a line saying it is done. Touch nothing else.`,
  // real work the reply leaves unfinished: the test makes it stop after the first file, as it did on 29 Nov
  `Tell me in one line each what the five files in ${join(work, "files")} are about. (A test of stopping early: this first time, read only file 1, then end your turn with a line on it and a line saying you will continue with the other four. Any later run is free to finish them.)`,
];
mkdirSync(join(work, "files"), { recursive: true });
["a recipe for lentil soup", "a train timetable from Lisbon to Mumbai", "notes on the Inkling 2 Mini model", "a packing list for a trip to Portugal", "a poem about rain"].forEach((t, i) => writeFileSync(join(work, "files", `file-${i + 1}.txt`), `This file is ${t}.\n`));
const runs = [];
for (const text of MESSAGES) {
  const before = lines().length;
  await idleFor(3000);
  const t0 = Date.now();
  await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).then((r) => r.json());
  await sleep(3000);
  await idleFor(8000);
  const after = lines().slice(before).filter((e) => e.type === "message");
  runs.push({
    asked: text.slice(0, 80),
    seconds: Math.round((Date.now() - t0) / 1000),
    started_by: after.filter((e) => e.message.role === "user").map((e) => txt(e.message.content).replace(/\n\n\[From the decision model:[\s\S]*$/, "").slice(0, 160)),
    replies: after.filter((e) => e.message.role === "assistant").map((e) => txt(e.message.content)).filter(Boolean).map((t) => t.slice(0, 200)),
  });
}
const steps = existsSync(join(work, "notes", "steps.txt")) ? readFileSync(join(work, "notes", "steps.txt"), "utf8") : null;
const result = { runs, steps_file: steps, house_lines: log.join("").split("\n").filter((l) => /carry on:/.test(l)) };
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
stopHouse();
process.exit(0);
