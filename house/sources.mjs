// The pages a run reads, opened in Safari on its screen as it reads them (Stage 18, GL-3). A tab
// per page, opened without bringing Safari forward (`open -g`), and closed as the next one opens
// (through the tab's own close action, house/screen helper), so the screen moves with the work.
// Pages open only while pi and the watches have left the screen alone: a tab appearing under pi's
// own work in Safari would move what it is about to click.
import { spawn } from "node:child_process";
import { arrange, helper, visible } from "./workwin.mjs";

const DWELL_MS = 4000; // each page stays up at least this long, so it can be seen
const QUIET_MS = 12000; // pi or a watch used the screen less than this ago: no tab now

// One queue for every run on the screen (several research members read at once): the newest
// pages are shown, each for at least DWELL_MS, in one tab at a time; when no run is reading any
// more, the last tab closes.
const KEEP = 4; // pages waiting beyond this are skipped: the screen shows what is being read now
const state = { seen: new Set(), queue: [], current: null, busy: false, shownAt: 0, runs: 0, log: () => {} };

async function next() {
  const s = state;
  if (s.busy || !visible()) return;
  s.busy = true;
  try {
    while (s.queue.length) {
      const wait = DWELL_MS - (Date.now() - s.shownAt);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (s.queue.length > KEEP) s.queue.splice(0, s.queue.length - KEEP);
      const { url, shown, who } = s.queue.shift();
      const idle = await helper({ cmd: "idle" });
      if (!idle.ok || idle.idleMs < QUIET_MS) {
        s.log(`${who}: not opened in Safari (pi was using the screen): ${url}`);
        continue;
      }
      if (s.current) await helper({ cmd: "closeTab", app: "com.apple.Safari", url: s.current });
      spawn("/usr/bin/open", ["-g", "-a", "Safari", url], { stdio: "ignore", detached: true }).unref();
      // Safari puts its window on top as the page opens: the work windows go back over its right
      // half, so the page shows on the left and the run on the right
      for (const ms of [700, 1800]) setTimeout(() => arrange({ show: false }).catch(() => {}), ms);
      s.current = url;
      s.shownAt = Date.now();
      shown.push({ url, at: new Date().toISOString() });
      s.log(`${who}: opened in Safari: ${url}`);
    }
  } finally {
    s.busy = false;
  }
  if (!s.runs && s.current) closeLast();
}
async function closeLast() {
  const s = state;
  await new Promise((r) => setTimeout(r, Math.max(0, DWELL_MS - (Date.now() - s.shownAt))));
  if (s.runs || s.busy || !s.current) return;
  await helper({ cmd: "closeTab", app: "com.apple.Safari", url: s.current });
  s.current = null;
}

export function sourceShower({ who = "a run", log = () => {} } = {}) {
  state.runs++;
  state.log = log;
  const shown = [];
  let ended = false;
  return {
    shown,
    // a URL the run is reading now
    add(url) {
      if (ended || !/^https?:\/\//i.test(url || "") || state.seen.has(url)) return;
      state.seen.add(url);
      state.queue.push({ url, shown, who });
      next().catch(() => {});
    },
    // the run is over: its pages still waiting are dropped; the last run closes the last tab
    async end() {
      if (ended) return;
      ended = true;
      state.runs--;
      state.queue = state.queue.filter((q) => q.shown !== shown);
      if (!state.runs && !state.busy && state.current) await closeLast();
    },
  };
}

// The URLs a tool call reads, whatever the CLI calls it: Claude Code's WebFetch (url), agy's
// read_url_content (Url), Codex's web search opening a page (action.url), or a shell command that
// fetches a page (curl, wget).
export function urlsOf(item) {
  if (item?.k !== "tool") return [];
  const i = item.input || {};
  const cmd = typeof i.command === "string" ? i.command : typeof i.CommandLine === "string" ? i.CommandLine : "";
  if (cmd) return /\b(curl|wget|http)\b/.test(cmd) ? [...new Set(cmd.match(/https?:\/\/[^\s"'<>|)]+/g) || [])] : [];
  if (/search/i.test(item.name || "") && !i.action?.url) return []; // a search is not a page read
  const u = i.url || i.Url || i.URL || i.action?.url;
  return typeof u === "string" ? [u] : [];
}
