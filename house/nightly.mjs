// The nightly pass inside its computer, run by launchd (com.glasshouse.nightly: at 02:30, and at
// every login so a night it was off is caught up):
//   1. roll-ups: Diary/<day>-day.md for each day that is over, then its week (Diary/2026-W48.md)
//      and month (Diary/2026-11.md), made by a cheap model from the Diary;
//   2. dreaming (see dream.mjs), once a day;
//   3. the decision file learning from the day's messages (see learn.mjs).
// Every model call goes through pi in print mode (pi holds the sign-in; this file never reads it)
// and is logged with its tokens and cost to ~/Library/Logs/glass-house-nightly.log.
//   node house/nightly.mjs [--only rollups|dream|learn] [--dry]   (--dry: learn without changing his file)
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appendDiary, clock, day, dayRollupsIn, dueRollups, isoWeek, monthOf } from "./memory.mjs";
import { mayRun, recordOther } from "./wallet.mjs";
import { chosen } from "./models-file.mjs";
import { consoleLine } from "./console.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = process.env.GLASS_HOUSE_WORK || join(homedir(), "Desktop");
function nightlyChoice() {
  return chosen(process.env.GLASS_HOUSE_MODELS_RESOLVED || join(process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House"), "models.resolved.json"), "nightly");
}
export const env = {
  diary: process.env.GLASS_HOUSE_DIARY || join(WORK, "Diary"),
  me: process.env.GLASS_HOUSE_ME || join(WORK, "Me"),
  sessions: process.env.GLASS_HOUSE_SESSIONS || join(WORK, "Sessions"),
  skills: process.env.GLASS_HOUSE_SKILLS || join(WORK, "Me/how-to"),
  // the "nightly" line of Anoop's models file as the house last settled it, read as each pass starts
  model: nightlyChoice()?.model || process.env.GLASS_HOUSE_NIGHTLY_MODEL || "openrouter/z-ai/glm-5.3-flash",
  // priced at nothing (a model on his own Mac): counted, not held to an allowance
  free: !!nightlyChoice()?.model && !!nightlyChoice()?.free,
  // only for checks: pretend it is this time (ISO), e.g. to see a week roll-up on a copy of the Diary
  now: process.env.GLASS_HOUSE_NIGHTLY_NOW ? new Date(process.env.GLASS_HOUSE_NIGHTLY_NOW) : null,
  log: process.env.GLASS_HOUSE_NIGHTLY_LOG || join(homedir(), "Library/Logs/glass-house-nightly.log"),
  piCli: process.env.GLASS_HOUSE_PI_CLI || join(ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
  piAgentDir: process.env.GLASS_HOUSE_PI_AGENT_DIR || join(homedir(), ".pi/agent"),
  // these calls keep no session file, so each one's usage goes in the wallet as it happens
  wallet: process.env.GLASS_HOUSE_WALLET || join(WORK, "Wallet"),
  waiting: process.env.GLASS_HOUSE_WAITING || join(WORK, "Waiting"),
  mail: process.env.GLASS_HOUSE_MAIL || join(WORK, "Mail"),
};

// The daily allowance holds for the nightly pass as for any run (house/wallet.mjs).
export function mayCall() {
  const w = mayRun({ sessions: env.sessions, wallet: env.wallet, plan: env.model.split("/")[0], free: env.free });
  if (!w.ok) throw new Error(w.why);
}
export function charge(what, message) {
  if (!message?.usage) return;
  recordOther(env.wallet, { what, provider: message.provider || env.model.split("/")[0], model: message.model || env.model.split("/").slice(1).join("/"), usage: message.usage });
}

export function log(rec) {
  mkdirSync(dirname(env.log), { recursive: true });
  appendFileSync(env.log, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
  // the same line, in words, in the house console (Stage 18)
  const { what, ...rest } = rec;
  consoleLine(`nightly: ${what} ${Object.entries(rest).filter(([, v]) => v != null && typeof v !== "object").map(([k, v]) => `${k} ${String(v).slice(0, 60)}`).join(", ")}`);
  if (DEBUG) console.error(rec);
}

export const spent = { calls: 0, input: 0, output: 0, cost: 0 };

// One model call: no tools, no session, nothing of its own computer loaded. Returns the text.
export function ask(prompt, { what = "ask", thinking = "low", timeoutMs = 300000 } = {}) {
  return new Promise((resolve, reject) => {
    try {
      mayCall();
    } catch (e) {
      log({ what, refused: e.message });
      return reject(e);
    }
    const args = [env.piCli, "-p", "--mode", "json", "--no-session", "--no-tools", "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp", "--model", env.model, "--thinking", thinking, prompt];
    const child = spawn(process.execPath, args, {
      cwd: homedir(),
      env: { ...process.env, PI_CODING_AGENT_DIR: env.piAgentDir, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(t);
      let msg = null;
      for (const l of out.split("\n")) {
        try {
          const r = JSON.parse(l);
          if (r.type === "message_end" && r.message?.role === "assistant") {
            msg = r.message;
            charge(`nightly: ${what}`, msg);
          }
        } catch {}
      }
      const u = msg?.usage || {};
      const rec = { what, model: env.model, input: u.input || 0, output: u.output || 0, cost: u.cost?.total || 0, stop: msg?.stopReason, code };
      spent.calls++;
      spent.input += rec.input;
      spent.output += rec.output;
      spent.cost += rec.cost;
      log(rec);
      const text = (msg?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
      if (!msg || msg.stopReason === "error" || !text) return reject(new Error(msg?.errorMessage || err.slice(-400) || `pi exited ${code} with no answer`));
      resolve(text);
    });
  });
}

const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const MONTH = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric" });
const parseDay = (s) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};
const stamp = () => `${day()} ${clock()}`;
const bullets = (t) =>
  t
    .replace(/^```[a-z]*\n?|```$/gm, "")
    .split("\n")
    .filter((l) => !/^#/.test(l.trim()))
    .join("\n")
    .trim();

// A long day is cut down to what was asked, said and decided, with the steps counted, so a cheap
// model gets the whole day rather than its first part.
export function fitDiary(text, max = 60000) {
  if (text.length <= max) return text;
  const lines = text.split("\n");
  let steps = 0;
  const kept = lines.filter((l) => (/^- \d\d:\d\d (did|failed):/.test(l) ? (steps++, /failed:/.test(l)) : true));
  const out = kept.join("\n") + `\n\n(${steps} steps not shown; the failed ones are kept above.)\n`;
  return out.length <= max ? out : out.slice(0, max) + "\n(cut here: the day goes on)\n";
}

const WHO =
  "You are the agent who lives in this computer, a Mac Anoop gave you to work on; Anoop is the person you work for. " +
  "Your Diary is written as you work: what Anoop asked, each step you took, what you said.";

async function rollDay(d) {
  const src = read(d.src);
  const text = await ask(
    `${WHO}\n\nWrite the roll-up of this day from your Diary (Diary/${d.day}.md, below). At most 12 markdown bullets: ` +
      `what Anoop asked for, what you did and found, decisions and facts that came up, what failed or is still open. ` +
      `Start each bullet with the time or time range it covers in bold (like **19:54-20:28**). Keep names, numbers ` +
      `and file paths exact. Use only what is in the Diary. No heading, no closing remarks.\n\n<diary>\n${fitDiary(src)}\n</diary>`,
    { what: `day ${d.day}` },
  );
  writeFileSync(d.out, `# ${LONG.format(parseDay(d.day))}: the day\n\nRoll-up of Diary/${d.day}.md, written ${stamp()} by ${env.model}.\n\n${bullets(text)}\n`);
  return d.out;
}

async function rollSpan(label, title, days, over) {
  const body = days.map((x) => `## ${x.day}\n${read(x.file).split("\n").slice(4).join("\n").trim()}`).join("\n\n");
  const text = await ask(
    `${WHO}\n\nWrite the roll-up of ${title} from your day roll-ups below. At most 10 markdown bullets: the work ` +
      `that mattered, decisions, facts that came up or changed, what went wrong, what is still open. Start each bullet ` +
      `with the day or days it covers in bold (like **Sun 22**). Keep names and numbers exact. Use only what is below. ` +
      `No heading, no closing remarks.\n\n${body}`,
    { what: label },
  );
  const span = `${days[0].day} to ${days[days.length - 1].day}`;
  const file = join(env.diary, `${label}.md`);
  writeFileSync(file, `# ${title[0].toUpperCase()}${title.slice(1)}\n\nRoll-up of the day roll-ups ${span}${over ? "" : " (so far; rewritten each night until it is over)"}, written ${stamp()} by ${env.model}.\n\n${bullets(text)}\n`);
  return file;
}

export async function rollups(now = env.now || new Date()) {
  const due = dueRollups(env.diary, now);
  const wrote = [];
  for (const d of due.days) wrote.push(await rollDay(d));
  for (const w of due.weeks) {
    const days = dayRollupsIn(env.diary, (x) => isoWeek(x) === w);
    if (!days.length) continue;
    const sunday = parseDay(days[0].day);
    sunday.setDate(sunday.getDate() + (7 - ((sunday.getDay() + 6) % 7) - 1));
    wrote.push(await rollSpan(w, `week ${w.split("-W")[1]} of ${w.split("-")[0]}`, days, day(sunday) < day(now)));
  }
  for (const m of due.months) {
    const days = dayRollupsIn(env.diary, (x) => monthOf(x) === m);
    if (!days.length) continue;
    const next = parseDay(`${m}-01`);
    next.setMonth(next.getMonth() + 1);
    wrote.push(await rollSpan(m, MONTH.format(parseDay(`${m}-01`)), days, day(next) <= day(now)));
  }
  return wrote;
}

// One pass at a time: the 02:30 run and a login run can meet.
function lock() {
  const dir = join(env.diary, "..", ".nightly.lock");
  try {
    if (existsSync(dir) && Date.now() - statSync(dir).mtimeMs > 3600000) rmSync(dir, { recursive: true });
    mkdirSync(dir);
  } catch {
    return null;
  }
  return () => rmSync(dir, { recursive: true, force: true });
}

async function main() {
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
  const unlock = lock();
  if (!unlock) return log({ what: "skipped", why: "another pass is running" });
  const started = Date.now();
  log({ what: "start", only });
  const done = { rollups: [], dream: null, learned: null, errors: [] };
  try {
    if (!only || only === "rollups")
      try {
        done.rollups = await rollups();
      } catch (e) {
        done.errors.push(`roll-ups: ${e.message}`);
      }
    if (!only || only === "dream")
      try {
        const { dream } = await import("./dream.mjs");
        done.dream = await dream();
      } catch (e) {
        if (e.code !== "ERR_MODULE_NOT_FOUND") done.errors.push(`dream: ${e.message}`);
      }
    // last: the decision file tried against the day's messages, and kept better (Anoop, 29 Nov)
    if (!only || only === "learn")
      try {
        const { learn } = await import("./learn.mjs");
        const { deliver } = await import("./mailbox.mjs");
        done.learned = await learn({ me: env.me, sessions: env.sessions, diary: env.diary, mail: env.mail, askModel: (p, o) => ask(p, o), deliver, appendDiary, dry: process.argv.includes("--dry") });
        log({ what: "learned", ...done.learned });
      } catch (e) {
        done.errors.push(`learning: ${e.message}`);
      }
  } finally {
    unlock();
  }
  const names = done.rollups.map((f) => f.split("/").pop());
  log({ what: "end", seconds: Math.round((Date.now() - started) / 1000), wrote: names, dream: done.dream, errors: done.errors, ...spent });
  if (names.length || done.dream?.wrote || (done.learned?.kept?.length && !process.argv.includes("--dry")) || done.errors.length)
    appendDiary(
      env.diary,
      `nightly pass: ${names.length ? `roll-ups ${names.join(", ")}` : "no roll-ups due"}` +
        `${done.dream?.wrote ? `; dreamt (${done.dream.summary})` : ""}` +
        `${done.learned?.kept?.length && !process.argv.includes("--dry") ? `; the decision file learned ${done.learned.kept.length} thing${done.learned.kept.length > 1 ? "s" : ""}` : ""}` +
        `${done.errors.length ? `; problems: ${done.errors.join("; ")}` : ""}` +
        ` (${spent.calls} model calls, $${spent.cost.toFixed(4)})`,
    );
}

if (import.meta.url === `file://${process.argv[1]}`) main();
