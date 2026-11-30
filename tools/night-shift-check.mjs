// The night shift end to end, on a throwaway house (29 Nov). Run on the Mac the house is on. The same scratch
// house as tools/on-demand-check.mjs (copies, no keeper key, no screen, no wallpaper, no windows), with the
// shift's hours set to cover now and "away" cut to a minute. Anoop's kind of request goes in plain words; it
// checks that Glass House wrote the task with night_shift, that the house started it as a research run in a
// conversation of its own, that the report reached the scratch Mail named for the task, and that the chat
// went back to the conversation it was on.
//   node tools/night-shift-check.mjs --house ~/House --scratch /tmp/gh-night --out result.json
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { SEED as NIGHT_SEED } from "../house/night-shift.mjs";


const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const H = homedir();
const HOUSE = opt("--house", join(H, "House"));
const R = opt("--scratch");
const OUT = opt("--out", join(R || ".", "result.json"));
const PORT = Number(opt("--port", 4893));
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

// the shift's hours cover now (a test); the task itself is written by Glass House from his words
writeFileSync(join(me, "night-shift.md"), NIGHT_SEED.replace(/^starts: .*$/m, "starts: 0:00").replace(/^ends: .*$/m, "ends: 23:59"));
mkdirSync(join(work, "files"), { recursive: true });
["a recipe for lentil soup", "a train timetable from Lisbon to Mumbai", "notes on the Inkling 2 Mini model", "a packing list for a trip to Portugal", "a poem about rain"].forEach((t, i) => writeFileSync(join(work, "files", `file-${i + 1}.txt`), `This file is ${t}.\n`));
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
  GLASS_HOUSE_NIGHT_AWAY_MIN: "1",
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

// ---------------------------------------------------------------- his words, then the night
const txt = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(""));
const t0 = Date.now();
const ask = `Every night while I sleep, read the five files in ${join(work, "files")} and give me a short, very readable report of what each one is about, with one takeaway for my day. Make it a night shift task, 15 minutes.`;
await fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: ask }) });
for (let i = 0; i < 300 && (await get("hello")).streaming !== false; i++) await sleep(1000);
await sleep(2000);
for (let i = 0; i < 300 && (await get("hello")).streaming; i++) await sleep(1000);
const chat = JSON.parse(readFileSync(join(data, "house.json"), "utf8")).current;
const fileNow = readFileSync(join(me, "night-shift.md"), "utf8");
const replies = readFileSync(chat, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === "message" && e.message.role === "assistant").map((e) => txt(e.message.content)).filter(Boolean);
// the shift looks once a minute, a minute after his message; then the run, up to its 15 minutes and a little
const research = join(work, "Research");
let run = null;
for (let i = 0; i < 1500; i++) {
  const dirs = existsSync(research) ? readdirSync(research).filter((n) => !n.startsWith(".")) : [];
  const runs = dirs.map((n) => { try { return JSON.parse(readFileSync(join(research, n, "run.json"), "utf8")); } catch { return null; } }).filter(Boolean);
  run = runs.find((r) => r.night) || null;
  if (run && run.status === "done") break;
  await sleep(2000);
}
await sleep(90000); // the next look finds nothing left and puts the chat back
const mails = existsSync(join(work, "Mail")) ? readdirSync(join(work, "Mail")).filter((n) => n.endsWith(".md")).map((n) => readFileSync(join(work, "Mail", n), "utf8").split("\n").find((l) => /^subject:/i.test(l)) || n) : [];
const after = JSON.parse(readFileSync(join(data, "house.json"), "utf8")).current;
const state = existsSync(join(sessions, "night-shift.json")) ? JSON.parse(readFileSync(join(sessions, "night-shift.json"), "utf8")) : null;
const result = {
  minutes: Math.round((Date.now() - t0) / 60000),
  his_reply: replies.at(-1)?.slice(0, 400),
  task_written: fileNow.slice(fileNow.indexOf("## ")).trim() || null,
  run: run && { id: run.id, night: run.night, status: run.status, conversation: run.conversation ? basename(run.conversation) : null, report: run.report || null, started: run.startedAt, ended: run.endedAt },
  own_conversation: !!run?.conversation && run.conversation !== chat,
  mail_subjects: mails,
  chat_back: after === chat,
  state,
  house_lines: log.join("").split("\n").filter((l) => /night shift/i.test(l)).slice(-10),
};
writeFileSync(OUT, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
stopHouse();
process.exit(0);
