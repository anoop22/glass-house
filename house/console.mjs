// The house console (Stage 18, GL-7): one quiet window on its screen that follows every small call
// the house makes, one plain line each (the wake decider, the act-as-him judge, conversation names,
// a watch's thinking, report writing, file writes, sign-in checks, the nightly roll-ups, pages
// opened for a run). It is a Terminal following a plain file, so the file is the record and the
// window only shows it. pi's own shell (GL-6) is the same kind of window, on its own file.
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, renameSync } from "node:fs";
import { join } from "node:path";
import { WORKWIN, openWindow, shq, visible } from "./workwin.mjs";

const MAX = 2_000_000; // a log past this is kept as .1 and started again

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

// A quiet window following `file`, opened once (and again only if its window has gone).
function ensure(id, title, file, intro) {
  const dir = join(WORKWIN, id);
  try {
    const w = JSON.parse(readFileSync(join(dir, "window.json"), "utf8"));
    const pid = Number(readFileSync(join(dir, "pid"), "utf8").trim());
    if (w.state === "open" && pid && alive(pid) && !existsSync(join(dir, "exited"))) return;
  } catch {}
  try {
    for (const f of ["pid", "exited"]) if (existsSync(join(dir, f))) renameSync(join(dir, f), join(dir, `${f}.old`));
  } catch {}
  openWindow({ id, title, kind: "quiet", body: `echo ${shq(intro)}\ntail -n 30 -F ${shq(file)}` });
}

function writeLine(file, line) {
  mkdirSync(WORKWIN, { recursive: true });
  try {
    if (statSync(file).size > MAX) renameSync(file, file + ".1");
  } catch {}
  appendFileSync(file, line + "\n");
}

const time = () => new Date().toTimeString().slice(0, 8);
export const CONSOLE_FILE = () => join(WORKWIN, "console.log");
export const SHELL_FILE = () => join(WORKWIN, "pi-shell.log");

// One line in the console: what the house did, in plain words. Never secrets: callers pass words,
// not values.
export function consoleLine(text) {
  if (!visible()) return;
  const t = String(text).replace(/\s+/g, " ").trim().slice(0, 400);
  if (!t) return;
  try {
    writeLine(CONSOLE_FILE(), `\x1b[2m${time()}\x1b[0m ${t}`);
    ensure("console", "House console", CONSOLE_FILE(), "The house's small calls, one line each.");
  } catch {}
}

// pi's own shell (GL-6): the command as typed, then what it printed.
export function shellCommand(command, cwd) {
  if (!visible()) return;
  try {
    writeLine(SHELL_FILE(), `\n\x1b[2m${time()} ${cwd || ""}\x1b[0m\n\x1b[1m$ ${String(command).trim()}\x1b[0m`);
    ensure("pi-shell", "pi shell", SHELL_FILE(), "Commands pi runs with its own shell, and what they print.");
  } catch {}
}
export function shellOutput(text, { error = false, ms } = {}) {
  if (!visible()) return;
  let t = String(text ?? "").replace(/\r/g, "");
  if (t.length > 6000) t = t.slice(0, 3000) + `\n… (${t.length - 6000} characters left out) …\n` + t.slice(-3000);
  try {
    writeLine(SHELL_FILE(), `${t.trimEnd()}${error ? "\n\x1b[31m(it failed)\x1b[0m" : ""}${ms != null ? `\n\x1b[2m(${(ms / 1000).toFixed(1)} s)\x1b[0m` : ""}`);
  } catch {}
}

// Music and narration made on the Mac (GL-5): the keeper passes the job's lines over the wall with
// its updates; each make gets a Terminal here following them, closed a little after it is done.
export function makeWindow(m, lines = [], state) {
  if (!visible() || !m?.id) return;
  const id = `make-${String(m.id).replace(/[^A-Za-z0-9_-]/g, "_")}`;
  const dir = join(WORKWIN, id);
  const file = join(dir, "log.txt");
  try {
    mkdirSync(dir, { recursive: true });
    const fresh = !existsSync(file);
    if (fresh) appendFileSync(file, `\x1b[1m${m.kind === "music" ? "Music" : "Narration"} on the Mac, for ${m.file}\x1b[0m\n`);
    for (const l of lines) appendFileSync(file, `\x1b[2m${time()}\x1b[0m ${String(l).replace(/[\r\n]+/g, " ").slice(0, 400)}\n`);
    if (fresh) openWindow({ id, title: `${m.kind === "music" ? "Making music" : "Narrating"} on the Mac · ${m.file}`, kind: "run", body: `tail -n 200 -F ${shq(file)}` });
    if (state === "done" || state === "failed") closeWindowLater(id);
  } catch {}
}
function closeWindowLater(id) {
  import("./workwin.mjs").then((w) => w.closeWindow(id, { afterMs: 10000 })).catch(() => {});
}
