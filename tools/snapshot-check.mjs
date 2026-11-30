// What a page is sent of a long conversation, on a throwaway house (29 Nov: the snapshot of one
// conversation was 26 MB, and the apps were slow to load and stuck while they read it). Run on the
// Mac the house is on, with the code to check. It copies one conversation (with code mode's calls and
// the decisions kept beside it), Me/ without check-ins (so nothing wakes), the team and the wallet
// into a scratch folder, and starts a second house there on its own port with no keeper key, no
// screen, no wallpaper and no windows. Then, as a page would:
//   - the snapshot: its size, and the part of the history in it;
//   - the part before, asked for until there is none: every message once, in order;
//   - a cut message and a cut inner call asked for whole;
//   - with --message, one message sent while a second page joins mid-run: both draw the same.
// Leaves the house running with --keep (to load the page in a browser through a tunnel).
//   node tools/snapshot-check.mjs --code /tmp/gh-resp/code --scratch /tmp/gh-resp/run --conversation <name> [--message "Thanks!"] [--keep]
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
};
const H = homedir();
const CODE = opt("--code", join(H, "House"));
const R = opt("--scratch");
const CONV = opt("--conversation");
const PORT = Number(opt("--port", 4891));
const MESSAGE = opt("--message");
if (!R || !CONV) throw new Error("--scratch and --conversation are needed");
const { Conversation } = await import(join(CODE, "page/conversation.js"));

// ---------------------------------------------------------------- the scratch house
const S = join(H, "Desktop/Sessions");
rmSync(R, { recursive: true, force: true });
const d = (...p) => (mkdirSync(join(R, ...p), { recursive: true }), join(R, ...p));
const data = d("data");
const work = d("work");
const sessions = d("sessions");
d("sessions", "notes");
const me = join(R, "me");
cpSync(join(H, "Desktop/Me"), me, { recursive: true });
rmSync(join(me, "check-ins.md"), { force: true });
for (const f of ["Team", "Wallet"]) cpSync(join(H, "Desktop", f), join(work, f), { recursive: true });
for (const f of ["Mail", "Watches", "Waiting", "Diary", "Research", "Projects", "Inbox", "Outbox", "Downloads", "Library"]) d("work", f);
for (const ext of [".jsonl", ".title"]) if (existsSync(join(S, CONV + ext))) cpSync(join(S, CONV + ext), join(sessions, CONV + ext));
for (const sub of ["inner", "decisions"]) if (existsSync(join(S, sub, CONV + ".jsonl"))) (d("sessions", sub), cpSync(join(S, sub, CONV + ".jsonl"), join(sessions, sub, CONV + ".jsonl")));
// its notes and the fresh start, as the house has them, so the test house starts it small too
for (const ext of [".md", ".note.json"]) if (existsSync(join(S, "notes", CONV + ext))) cpSync(join(S, "notes", CONV + ext), join(sessions, "notes", CONV + ext));
for (const f of ["fresh.json", "recall"]) if (existsSync(join(S, "notes", f))) cpSync(join(S, "notes", f), join(sessions, "notes", f), { recursive: true });
const live = join(H, "Library/Application Support/Glass House");
cpSync(join(live, "models.resolved.json"), join(data, "models.resolved.json"));
const file = join(sessions, CONV + ".jsonl");
writeFileSync(join(data, "house.json"), JSON.stringify({ current: file, model: "mac-studio/inkling-2-mini", thinking: "auto" }));

const plist = JSON.parse(execFileSync("plutil", ["-extract", "EnvironmentVariables", "json", "-o", "-", join(H, "Library/LaunchAgents/com.glasshouse.house.plist")], { encoding: "utf8" }));
for (const k of ["GLASS_HOUSE_KEEPER_KEY", "GLASS_HOUSE_WALL", "GLASS_HOUSE_SCREEN", "GLASS_HOUSE_SCREEN_MODEL"]) delete plist[k];
const env = {
  ...process.env,
  ...plist,
  GLASS_HOUSE_PORT: String(PORT),
  GLASS_HOUSE_DATA: data,
  GLASS_HOUSE_SESSIONS: sessions,
  GLASS_HOUSE_WORK: work,
  GLASS_HOUSE_ME: me,
  GLASS_HOUSE_SKILLS: join(me, "how-to"),
  GLASS_HOUSE_INBOX: join(work, "Inbox"),
  GLASS_HOUSE_OUTBOX: join(work, "Outbox"),
  GLASS_HOUSE_DOWNLOADS: join(work, "Downloads"),
  GLASS_HOUSE_LIBRARY: join(work, "Library"),
  GLASS_HOUSE_LOG: join(R, "house.log"),
  GLASS_HOUSE_VISIBLE: "0",
};
const house = spawn(join(H, "House/node/bin/node"), [join(CODE, "house/server.mjs")], { cwd: CODE, env, stdio: ["ignore", "pipe", "pipe"] });
const log = [];
house.stdout.on("data", (b) => log.push(String(b)));
house.stderr.on("data", (b) => log.push(String(b)));
const base = `http://127.0.0.1:${PORT}`;
const get = (p) => fetch(`${base}/api/${p}`).then(async (r) => ({ status: r.status, body: await r.json() }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (!args.includes("--keep")) process.on("exit", () => house.kill("SIGTERM"));
for (let i = 0; ; i++) {
  const h = await get("hello").catch(() => null);
  if (h?.body?.piUp) break;
  if (i > 90) throw new Error(`the test house did not start:\n${log.join("").slice(-2000)}`);
  await sleep(1000);
}

// a page's stream: the snapshot, then what comes after it, until `until` says so
async function stream(until) {
  const res = await fetch(`${base}/api/stream`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  const got = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return got;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const chunk = buf.slice(0, i);
      buf = buf.slice(i + 2);
      if (!chunk.startsWith("data: ")) continue;
      got.push({ bytes: chunk.length, msg: JSON.parse(chunk.slice(6)) });
      if (await until(got.at(-1).msg, got)) {
        reader.cancel().catch(() => {});
        return got;
      }
    }
  }
}
const ok = [];
const check = (what, pass, detail = "") => {
  ok.push(pass);
  console.log(`${pass ? "ok  " : "FAIL"} ${what}${detail ? `: ${detail}` : ""}`);
};

// ---------------------------------------------------------------- the snapshot, and the parts before
const onDisk = readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.type === "message");
let t = Date.now();
const [first] = await stream((m) => m.kind === "snapshot");
const snap = first.msg;
check("snapshot", first.bytes < 2e6, `${(first.bytes / 1e6).toFixed(2)} MB in ${Date.now() - t} ms; ${snap.history.length} of ${onDisk.length} messages (from ${snap.from}); inner ${JSON.stringify(snap.inner).length} B; decisions ${snap.decisions.length}`);
check("it begins with his message", snap.history[0]?.role === "user");
const name = file.split("/").pop();
const c = Conversation.from(snap);
let rounds = 0;
t = Date.now();
while (c.from) {
  const { status, body } = await get(`history?f=${encodeURIComponent(name)}&before=${c.from}`);
  if (status !== 200) throw new Error(`history: ${status} ${JSON.stringify(body)}`);
  c.prepend(body);
  rounds++;
}
const ns = c.messages.map((m) => m.n);
check("the parts before, to the start", ns.length === onDisk.length && ns.every((n, i) => n === i), `${rounds} parts in ${Date.now() - t} ms; ${ns.length} messages`);
check("each message once, as in the file", c.messages.every((m, i) => m.entryId === onDisk[i].id && m.role === onDisk[i].message.role));
const blocks = c.blocks();
const step = blocks.find((b) => b.type === "group")?.items.find((x) => x.type === "step" && x.need.length);
const think = blocks.find((b) => b.type === "group")?.items.find((x) => x.type === "thinking" && x.need.length) || blocks.find((b) => b.type === "thinking" && b.need.length);
for (const k of [...(step?.need || []), ...(think?.need || [])]) {
  const i = k.indexOf(":");
  const { status, body } = await get(`full?f=${encodeURIComponent(name)}&${k.slice(0, i)}=${encodeURIComponent(k.slice(i + 1))}`);
  const filled = status === 200 && c.fill(k, body);
  check(`whole message for ${k.slice(0, i)}`, filled, `${JSON.stringify(body).length} B`);
}
const cutInner = snap.inner.find((r) => r.cut);
if (cutInner) {
  const { status, body } = await get(`full?f=${encodeURIComponent(name)}&inner=${encodeURIComponent(cutInner.id)}`);
  check("a script's call whole", status === 200 && body.inner.output.length >= cutInner.output.length - 1, `${body.inner?.output?.length} chars, ${cutInner.output.length} sent`);
}
check("a wrong conversation name is refused", (await get("history?f=..%2Fx.jsonl&before=3")).status === 400);

// ---------------------------------------------------------------- a run, with a page joining mid-run
if (MESSAGE) {
  let joined = null;
  const a = stream(async (m, got) => {
    if (m.kind === "snapshot" && got.length === 1) fetch(`${base}/api/prompt`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: MESSAGE }) });
    // the second page joins once the run has written something
    if (m.kind === "pi" && m.ev.type === "message_update" && !joined) joined = stream((x) => x.kind === "pi" && x.ev.type === "agent_settled");
    return m.kind === "pi" && m.ev.type === "agent_settled";
  });
  const aGot = await a;
  const bGot = await joined;
  const draw = (got) => {
    const s = got.find((g) => g.msg.kind === "snapshot").msg;
    const cv = Conversation.from(s);
    for (const g of got.slice(got.indexOf(got.find((x) => x.msg === s)) + 1)) if (g.msg.kind === "pi") cv.apply(g.msg.ev);
    return cv.messages.slice(-20).map((m) => JSON.stringify({ role: m.role, content: m.role === "toolResult" ? undefined : m.content }));
  };
  const bSnap = bGot.find((g) => g.msg.kind === "snapshot");
  check("a page joining mid-run draws what the first page drew", JSON.stringify(draw(aGot)) === JSON.stringify(draw(bGot)), `joined with ${bSnap.msg.run?.events.length} kept events, ${(bSnap.bytes / 1e6).toFixed(2)} MB`);
}
console.log(ok.every(Boolean) ? "all good" : "SOME FAILED");
if (args.includes("--keep")) console.log(`house left running on ${base} (pid ${house.pid})`);
process.exit(ok.every(Boolean) ? 0 : 1);
