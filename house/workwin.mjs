// The house's work windows (Stage 18): every piece of work it hands to a CLI runs in a Terminal on
// its screen, where Anoop can watch it, the way a person at that computer would work. This file
// opens them, gives them fixed places, brings them forward when the screen is free, and closes them.
//
// - Opening goes through LaunchServices (`open -g -a Terminal x.command`), never `osascript tell
//   Terminal`, which would raise an Automation prompt in its computer.
// - `-g` alone leaves the window behind whatever fills the screen (found in the GL-1 spike), so
//   the screen helper brings Terminal forward, but only when pi and the watches have left the screen
//   alone for a while, and it gives the screen back before pi's next action (screen/Screen.swift).
// - Each window carries a token in its title ("GH-<id>") so the helper can find it again: Claude
//   Code and Codex retitle their window, so the scripts set the token again when the CLI exits.
// - Places: the right of the screen is the work column; windows stack there, newest at the top.
//   The console (GL-7) and pi's shell (GL-6) are quiet windows lower down.
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync, openSync, readSync, closeSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { SOCKET, ask } from "./screen.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[workwin]", ...a);
const HOME = homedir();
const DATA = process.env.GLASS_HOUSE_DATA || join(HOME, "Library/Application Support/Glass House");
export const WORKWIN = process.env.GLASS_HOUSE_WORKWIN || join(DATA, "work");
// Only inside its computer, where the screen helper answers: never on the Mac, in tests, or with
// GLASS_HOUSE_VISIBLE=0 (everything then runs headless, as before Stage 18).
export const visible = () => process.env.GLASS_HOUSE_VISIBLE !== "0" && existsSync(SOCKET);
export const PATH_LINE = `export PATH="$HOME/.local/bin:$HOME/.npm-global/bin:${process.execPath.replace(/\/node$/, "")}:$PATH"`;

const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
export const shq = q;
// a window title is set with an escape sequence; the token is how the house finds the window
export const titleLine = (id, title) => `printf '\\e]0;%s\\a' ${q(`${title} · GH-${id}`)}`;

// The screen is 1024x768 points (the VM's display); the work column takes the right ~half.
const SCREEN = { w: 1024, h: 768, top: 30, bottom: 704 };
const COLUMN_X = 500;

function windows() {
  mkdirSync(WORKWIN, { recursive: true });
  const out = [];
  for (const id of readdirSync(WORKWIN)) {
    const f = join(WORKWIN, id, "window.json");
    try {
      const w = JSON.parse(readFileSync(f, "utf8"));
      if (w.state === "open") out.push(w);
    } catch {}
  }
  return out.sort((a, b) => Date.parse(b.opened) - Date.parse(a.opened));
}
export const openWindows = windows;
const save = (w) => writeFileSync(join(WORKWIN, w.id, "window.json"), JSON.stringify(w, null, 1));

// Where each open window goes: run windows stacked in the work column (at most three shown at full
// height; more share it), the quiet ones (console, pi shell) in a short strip at the bottom of it.
export function layout(list = windows()) {
  const runs = list.filter((w) => w.kind === "run");
  const quiet = list.filter((w) => w.kind !== "run");
  const places = {};
  const quietH = quiet.length ? 150 : 0;
  const runTop = SCREEN.top, runBottom = SCREEN.bottom - quietH;
  const n = Math.max(1, runs.length);
  const h = Math.floor((runBottom - runTop) / n);
  runs.forEach((w, i) => (places[w.id] = { x: COLUMN_X, y: runTop + i * h, width: SCREEN.w - COLUMN_X, height: h - 2 }));
  const qw = Math.floor((SCREEN.w - COLUMN_X) / Math.max(1, quiet.length));
  quiet.forEach((w, i) => (places[w.id] = { x: COLUMN_X + i * qw, y: SCREEN.bottom - quietH, width: qw - 2, height: quietH }));
  return places;
}

export async function helper(req) {
  try {
    return await ask({ ...req, house: true }, { timeoutMs: 8000 });
  } catch (e) {
    debug(req.cmd, e.message);
    return { ok: false, error: e.message };
  }
}

// Put every open window in its place, then bring Terminal forward if the screen is free.
let arranging = Promise.resolve();
export function arrange({ show = true } = {}) {
  arranging = arranging.then(async () => {
    const list = windows();
    const places = layout(list);
    for (const w of list) {
      const p = places[w.id];
      // the token, or (while a CLI has retitled it) the CLI's own words: its session id
      let r = await helper({ cmd: "place", app: "com.apple.Terminal", title: `GH-${w.id}`, ...p, raise: true });
      if (!r.ok) r = await helper({ cmd: "place", app: "com.apple.Terminal", title: `/work/${w.id}`, ...p, raise: true });
      if (r.ok && !w.placed) {
        w.placed = true;
        save(w);
      }
    }
    // brought forward once per new window, not again and again: he may be using the screen himself
    // (only for a run: the quiet windows never pull Terminal over pi's own work)
    if (show && list.some((w) => w.kind === "run" && !w.shown)) {
      const r = await helper({ cmd: "show", app: "com.apple.Terminal", quietMs: 12000 });
      if (r.shown)
        for (const w of list) {
          w.shown = true;
          save(w);
        }
    }
  });
  return arranging;
}

// A steady beat while any window is open: windows that missed their place get it, and Terminal comes
// forward once pi has been away from the screen long enough.
let beat = null;
function keepArranged() {
  if (beat) return;
  beat = setInterval(() => {
    if (!windows().length) {
      clearInterval(beat);
      beat = null;
      return;
    }
    arrange().catch(() => {});
  }, 5000);
  beat.unref?.();
}

// Open one window running `body` (lines of zsh). kind: "run" | "console" | "shell".
export function openWindow({ id, title, body, kind = "run", altTitle = null, meta = {} }) {
  const dir = join(WORKWIN, id);
  mkdirSync(dir, { recursive: true });
  const script = join(dir, "run.command");
  writeFileSync(
    script,
    [
      "#!/bin/zsh",
      `# ${title} (opened by the house, Stage 18)`,
      PATH_LINE,
      titleLine(id, title),
      // the window's document is this folder (Terminal shows it as the proxy icon): unlike the title,
      // no CLI changes it, so the helper can always find the window by it
      `printf '\\e]7;file://%s%s\\a' "$HOST" ${q(encodeURI(dir))}`,
      "clear",
      `echo $$ > ${q(join(dir, "pid"))}`,
      body,
      // the CLI may have retitled the window: give it the token back so the house can close it
      titleLine(id, `${title} · done`),
      `date +%s > ${q(join(dir, "exited"))}`,
    ].join("\n") + "\n",
    { mode: 0o755 },
  );
  const w = { id, title, kind, altTitle, state: "open", opened: new Date().toISOString(), dir, ...meta };
  save(w);
  if (visible()) {
    spawn("/usr/bin/open", ["-g", "-a", "Terminal", script], { stdio: "ignore", detached: true }).unref();
    // the window takes a moment to exist: place it as soon as it does
    setTimeout(() => arrange().catch(() => {}), 700);
    setTimeout(() => arrange().catch(() => {}), 2000);
    keepArranged();
  }
  return { dir, script };
}

export const scriptPid = (id) => {
  try {
    return Number(readFileSync(join(WORKWIN, id, "pid"), "utf8").trim()) || null;
  } catch {
    return null;
  }
};
export const exited = (id) => existsSync(join(WORKWIN, id, "exited"));

// Stop what the window runs: the CLI first (the script's children), then the script itself.
export function stopWindow(id, { all = false } = {}) {
  const pid = scriptPid(id);
  if (!pid) return false;
  try {
    execFileSync("/usr/bin/pkill", ["-TERM", "-P", String(pid)]);
  } catch {}
  if (all)
    try {
      process.kill(pid, "SIGTERM");
    } catch {}
  return true;
}

// Close the window (after `afterMs`, so the end can be seen) and forget it. A window whose script is
// still running is stopped first, so Terminal never asks about running processes.
export function closeWindow(id, { afterMs = 6000 } = {}) {
  const f = join(WORKWIN, id, "window.json");
  let w;
  try {
    w = JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return;
  }
  setTimeout(async () => {
    // still running: end the CLI, give the script a moment to say it is done, then end the script
    for (let i = 0; !exited(id) && i < 3; i++) {
      stopWindow(id, { all: i === 2 });
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (visible()) {
      let r = await helper({ cmd: "close", app: "com.apple.Terminal", title: `GH-${id}` });
      if (!r.ok) r = await helper({ cmd: "close", app: "com.apple.Terminal", title: `/work/${id}` });
      if (!r.ok) debug("close", id, r.error);
    }
    w.state = "closed";
    w.closed = new Date().toISOString();
    try {
      save(w);
    } catch {}
    arrange({ show: false }).catch(() => {});
  }, afterMs).unref?.();
}

// Old window folders (closed a day ago or more) are removed.
export function sweep(maxAgeMs = 24 * 3600e3) {
  try {
    for (const id of readdirSync(WORKWIN)) {
      const d = join(WORKWIN, id);
      try {
        const w = JSON.parse(readFileSync(join(d, "window.json"), "utf8"));
        if (w.state === "closed" && Date.now() - Date.parse(w.closed || w.opened) > maxAgeMs) rmSync(d, { recursive: true, force: true });
      } catch {
        if (Date.now() - statSync(d).mtimeMs > maxAgeMs) rmSync(d, { recursive: true, force: true });
      }
    }
  } catch {}
}

// Follow a file that grows (a transcript, a stream): calls onLine for each whole new line.
export function follow(file, onLine, { everyMs = 300 } = {}) {
  let pos = 0;
  let rest = "";
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    try {
      const size = statSync(file).size;
      if (size > pos) {
        const fd = openSync(file, "r");
        const buf = Buffer.alloc(size - pos);
        readSync(fd, buf, 0, buf.length, pos);
        closeSync(fd);
        pos = size;
        rest += buf.toString("utf8");
        let i;
        while ((i = rest.indexOf("\n")) >= 0) {
          const line = rest.slice(0, i).trim();
          rest = rest.slice(i + 1);
          if (line) onLine(line);
        }
      }
    } catch {}
  };
  const t = setInterval(tick, everyMs);
  return {
    now: tick,
    stop() {
      tick();
      stopped = true;
      clearInterval(t);
    },
  };
}

// When the house starts (after a restart of its computer, Terminal may bring back old windows as
// bare shells): windows whose script is gone are forgotten, and of the Terminal windows that are
// the house's own (its token in the title, or its folder as the document), only the one live
// window per job is kept; the rest are closed.
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
export async function tidy() {
  if (!visible()) return { closed: 0 };
  for (const w of windows()) {
    const pid = scriptPid(w.id);
    if (!pid || !alive(pid) || exited(w.id)) {
      w.state = "closed";
      w.closed = new Date().toISOString();
      save(w);
    }
  }
  // stray copies of a window's script (an old house's, or a restored window's) are ended first:
  // Terminal asks before closing a window whose process still runs
  const live = new Map(windows().map((w) => [w.id, scriptPid(w.id)]));
  try {
    const ps = execFileSync("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8" });
    for (const line of ps.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+\/bin\/zsh .*\/work\/([^/]+)\/run\.command$/);
      if (!m || live.get(m[2]) === Number(m[1])) continue;
      try {
        execFileSync("/usr/bin/pkill", ["-TERM", "-P", m[1]]);
      } catch {}
      try {
        process.kill(Number(m[1]), "SIGTERM");
      } catch {}
    }
  } catch {}
  await new Promise((r) => setTimeout(r, 1500));
  const r = await helper({ cmd: "windows", app: "com.apple.Terminal" });
  if (!r.ok) return { closed: 0 };
  const kept = new Set();
  const close = [];
  (r.windows || []).forEach((w, i) => {
    const doc = decodeURIComponent(w.document || "");
    const id = doc.match(/\/work\/([^/]+)\/?$/)?.[1] || (w.title || "").match(/GH-([A-Za-z0-9_-]+)/)?.[1];
    if (!id) return; // not the house's
    // a live job keeps the one window still running its script ("… ◂ run.command" in its title)
    if (live.has(id) && !kept.has(id) && /run\.command/.test(w.title || "")) kept.add(id);
    else close.push(i);
  });
  for (const i of close.sort((a, b) => b - a)) await helper({ cmd: "close", app: "com.apple.Terminal", index: i });
  if (close.length) debug("tidied", close.length);
  arrange({ show: false }).catch(() => {});
  return { closed: close.length };
}
