// Glass, which streams the Studio's screen into the apps' screen pane, stops capturing when the display
// it captures goes away (the HDMI switcher, or the display coming back as a new display) and does not
// start again by itself. Its status still says it is capturing, and the viewers keep the last picture,
// so the pane looks alive while the mouse and keys seem to do nothing. Seen on 26 Nov at 14:00 and on
// 27 Nov at 10:06, the second time for two and a half hours; `glass restart` brought it back at once.
//
// The keeper reads Glass's own log every few seconds. When its last "capture stopped" is newer than its
// last "first frame" and has stayed so for a while, it restarts Glass, once for each stop: a display
// that is really gone gets one restart, not a loop.
import { execFile } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const STOPPED = /capture stopped/;
const FRAME = /first frame/;
const stamp = (line) => Date.parse(line.slice(0, 27)) || 0;

// The time of a capture stop that no frame has followed, or 0 when capture is fine (or never stopped).
export function stuckSince(text) {
  let stopped = 0;
  let frame = 0;
  for (const line of String(text).split("\n")) {
    if (STOPPED.test(line)) stopped = stamp(line) || stopped;
    else if (FRAME.test(line)) frame = stamp(line) || frame;
  }
  return stopped > frame ? stopped : 0;
}

// the end of a log that only grows (Glass appends to host.log), without reading all of it
function tail(file, bytes = 256 * 1024) {
  const size = statSync(file).size;
  const fd = openSync(file, "r");
  try {
    const len = Math.min(size, bytes);
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally {
    closeSync(fd);
  }
}

export function watchGlass({
  logFile = join(homedir(), "Library/Logs/Glass/host.log"),
  glass = join(homedir(), ".glass/bin/glass"),
  log = console.log,
  everyMs = 5000,
  graceMs = 20000,
  restart = (done) => execFile(glass, ["restart"], { timeout: 30000 }, done),
} = {}) {
  if (!existsSync(glass)) return null;
  // the stop last restarted for; a stop already in the log when the keeper starts counts too
  let handled = 0;
  let busy = false;
  const look = () => {
    if (busy || !existsSync(logFile)) return;
    const since = stuckSince(tail(logFile));
    if (!since || since <= handled || Date.now() - since < graceMs) return;
    handled = since;
    busy = true;
    log(`glass: its capture stopped at ${new Date(since).toISOString()} and did not come back (the display went away); restarting Glass`);
    restart((e, out) => {
      busy = false;
      log(e ? `glass: restart failed: ${e.message}` : `glass: restarted (${String(out || "").trim().split("\n").pop()})`);
    });
  };
  const timer = setInterval(look, everyMs);
  timer.unref?.();
  return { look, stop: () => clearInterval(timer) };
}
