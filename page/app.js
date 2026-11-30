// The chat page: one page for the Mac window and the phone. It draws only what the house sends:
// a snapshot (the conversation from pi's file plus the run so far), then pi's live events.
import { initDeep } from "./deep.js";
import { Conversation, runSpans, shortTokens, spoken } from "./conversation.js";
import { md, esc } from "./md.js";
import { paint } from "./paint.js";
import { Recording, Speaker, trace } from "./voice.js";
import { start as startLive } from "./live.js";
import { drawWatches, initWatches } from "./watches.js";
import { drawTeam, initTeam } from "./team.js";
import { initPlans, planChanged, planHtml } from "./plan.js";
import { briefChanged, briefHtml, initBriefs } from "./brief.js";

const $ = (id) => document.getElementById(id);
let snap = null;
let conv = new Conversation();
let streaming = false;
let queue = { steering: [], followUp: [] };
let told = null;
let lastError = "";
const openKeys = new Set(); // steps and thoughts opened by hand
const closedKeys = new Set(); // live thoughts closed by hand

// ---------------------------------------------------------------- the stream from the house
let es = null;
let offlineSince = 0;
let awayTimer = null;
// The house away (SP17-6): after a moment without a stream, one plain line says so; what the page
// last had stays. The line goes when the stream is back and the snapshot has filled in.
function setOffline(on) {
  document.body.classList.toggle("offline", on);
  if (on && !offlineSince) {
    offlineSince = Date.now();
    clearTimeout(awayTimer);
    awayTimer = setTimeout(() => {
      if (offlineSince) $("away").hidden = false;
    }, 1500);
  }
  if (!on) {
    offlineSince = 0;
    clearTimeout(awayTimer);
    $("away").hidden = true;
  }
  if (on) $("away").textContent = navigator.onLine === false ? "This device is offline. Showing what the house last sent." : "Can't reach the house just now. Showing what it last sent; it fills in by itself when it's back.";
}
function connect() {
  es?.close();
  es = new EventSource("/api/stream");
  es.onerror = () => {
    setOffline(true);
    // a browser gives up for good on a stream answered with an error (the keeper or the house
    // restarting), and the page would then sit stale; open a new one
    if (es.readyState === EventSource.CLOSED) setTimeout(connect, 2000);
  };
  heard = Date.now();
  es.onmessage = (m) => {
    heard = Date.now();
    const msg = JSON.parse(m.data);
    if (msg.kind === "snapshot") setOffline(false);
    if (msg.kind === "beat") return;
    if (msg.kind === "snapshot") return onSnapshot(msg);
    if (msg.kind === "tokens") return showTokens(msg.tokens);
    if (msg.kind === "research") {
      research = msg.research;
      tellResearch();
      return schedule();
    }
    if (msg.kind === "waiting") return drawWaiting(msg.waiting);
    if (msg.kind === "display") {
      if (snap?.state) snap.state.showSpend = !!msg.display.showSpend;
      tellSpend(!!msg.display.showSpend);
      if ($("sspend")) $("sspend").checked = !!msg.display.showSpend;
      return;
    }
    if (msg.kind === "team") {
      if (tab === "team") drawTeam();
      return;
    }
    if (msg.kind === "plan") return planChanged(msg.file);
    if (msg.kind === "brief") return briefChanged(msg.id);
    if (msg.kind === "watches") {
      if (tab === "watches") drawWatches({ auto: true });
      return;
    }
    if (msg.kind === "mail") {
      showMailDot(msg.mail);
      // Mail open: draw it again so a new message (or one read on the other device) shows
      if (tab === "mail") drawMail();
      return;
    }
    // the decision model's choice for the run starting now (on Auto), shown beside its clock
    if (msg.kind === "decision") {
      conv.decisions.push(msg.decision);
      if (snap?.state) snap.state = { ...snap.state, thinkingLevel: msg.decision.level || snap.state.thinkingLevel };
      $("model").textContent = modelLine(snap?.state);
      schedule();
      return;
    }
    if (msg.kind === "pi") {
      const ev = msg.ev;
      if (ev.type === "agent_start" || ev.type === "house_prompt") setStreaming(true);
      if (ev.type === "agent_start" && speakerOn) speaker.warm();
      if (ev.type === "queue_update") queue = { steering: ev.steering || [], followUp: ev.followUp || [] };
      if (ev.type === "message_start" && ev.message?.role === "system") loadTold();
      conv.apply(ev);
      // spoken as it is written: each finished sentence while the rest is still coming
      if (ev.type === "message_start" && ev.message?.role === "assistant") speaker.begin();
      if (ev.type === "message_update" && ev.assistantMessageEvent?.type === "text_delta") speakReply(conv.lastOf("assistant"), false);
      if (ev.type === "message_end" && ev.message?.role === "assistant") speakReply(ev.message, true);
      if (["tool_execution_start", "tool_execution_end", "agent_settled", "agent_start", "message_end"].includes(ev.type)) soonNow();
      schedule();
    }
  };
}

// The house beats every 15 s; nothing heard for 40 s means the stream is dead though it looks
// open (the house restarted behind a relay that didn't say so): open a fresh one.
let heard = Date.now();
setInterval(() => {
  if (Date.now() - heard > 40000) connect();
}, 5000);
// A clock that jumped means the device slept (a Mac's lid, a phone put away): the stream may be
// dead though it looks open, so open a fresh one now rather than after the 40 s above.
let ticked = Date.now();
setInterval(() => {
  if (Date.now() - ticked > 10000) connect();
  ticked = Date.now();
}, 2000);
// the apps call this when the device wakes or comes back to the front
window.glassHouseResync = () => connect();
addEventListener("online", () => connect());

// token and spend numbers show only when he turns them on in Settings (house/display.mjs)
const tellSpend = (on) => document.body.classList.toggle("nospend", !on);
// The page this house serves changed (a deploy): load the new one, unless he is typing or a sheet
// is open; then at the next snapshot. The view he was on is kept (sessionStorage).
let pageVersion = null;
function newPage(v) {
  if (!v) return false;
  if (pageVersion == null) pageVersion = v;
  if (v === pageVersion) return false;
  if ($("input").value.trim() || !$("sheet").hidden || !$("viewer").hidden) return false;
  location.reload();
  return true;
}

function onSnapshot(s) {
  if (newPage(s.page)) return;
  const switched = snap?.session?.file !== s.session?.file;
  snap = s;
  tellSpend(!!s.state?.showSpend);
  const old = conv;
  conv = Conversation.from(s);
  if (switched) {
    fullGot.clear();
    fullFailed.clear();
  } else {
    conv.keepEarlier(old);
    for (const [k, d] of fullGot) conv.fill(k, d);
  }
  queue = s.queue || { steering: [], followUp: [] };
  research = s.research || null;
  tellResearch();
  setStreaming(!!s.state?.streaming);
  $("titletext").textContent = s.session?.title || "Glass House";
  document.title = s.session?.title ? `${s.session.title} · Glass House` : "Glass House";
  $("model").textContent = modelLine(s.state);
  if (settings.open && !$("sheet").hidden) settings.redraw?.();
  showTokens(s.tokens);
  drawWaiting(s.waiting || []);
  showMailDot(s.mail);
  if (switched) {
    openKeys.clear();
    closedKeys.clear();
    told = null;
  }
  loadTold();
  loadSessions();
  render(true);
  soonNow();
  // whatever view is open fills in again (after the house was away, it may be stale)
  if (tab === "log") drawLog();
  if (tab === "mail") drawMail();
  if (tab === "watches") drawWatches({ auto: true });
  if (tab === "team") drawTeam();
  keepSoon();
}

function setStreaming(on) {
  streaming = on;
  document.body.classList.toggle("busy", on);
  tellShell();
  $("stop").hidden = !on && !research;
  if (!on) queue = { steering: [], followUp: [] };
}

function showTokens(t) {
  if (!t) return;
  $("tokens").textContent = t.total ? `${shortTokens(t.total)} tokens` : "";
  $("tokens").title = t.total
    ? `${t.input.toLocaleString()} in · ${t.output.toLocaleString()} out · ${t.cacheRead.toLocaleString()} cached · $${t.cost.toFixed(6)}${t.estimated ? " (estimate)" : ""}`
    : "";
}

// ---------------------------------------------------------------- drawing
// While it streams, pieces of its thinking and reply arrive many times a second, and each draw
// went over the whole conversation: the phone was busy 90% of the time and taps waited (29 Nov).
// A draw for the stream comes at most every DRAW_GAP ms, leaving the time between to taps and
// typing; one for something he did (a fold opened) comes at the next frame.
const DRAW_GAP = 150;
let pending = 0; // 1: a frame is asked for; 2: a timer, then a frame
let drawTimer = null;
let lastDraw = 0;
function schedule(now = false) {
  if (pending === 1 || (pending === 2 && !now)) return;
  clearTimeout(drawTimer);
  const wait = now || !streaming ? 0 : DRAW_GAP - (performance.now() - lastDraw);
  if (wait > 0) {
    pending = 2;
    drawTimer = setTimeout(drawSoon, wait);
  } else drawSoon();
}
function drawSoon() {
  pending = 1;
  requestAnimationFrame(() => {
    pending = 0;
    lastDraw = performance.now();
    render();
  });
}

// paths inside the work folder are shown relative to it, the home folder as ~
function shortPath(p) {
  const s = String(p ?? "");
  const cwd = snap?.session?.cwd;
  const home = snap?.session?.home;
  if (cwd && s.startsWith(cwd + "/")) return s.slice(cwd.length + 1);
  if (home && s.startsWith(home + "/")) return "~" + s.slice(home.length);
  return s;
}

// the running clock: 0:42, 2:05, 1:02:10
const clockOf = (ms) => {
  const t = Math.max(0, Math.floor(ms / 1000));
  const p = (n) => String(n).padStart(2, "0");
  return t < 3600 ? `${Math.floor(t / 60)}:${p(t % 60)}` : `${Math.floor(t / 3600)}:${p(Math.floor(t / 60) % 60)}:${p(t % 60)}`;
};
// What the decision model decided for a run (on Auto): its level beside the clock and under the reply,
// and, tapped, every answer it gave. Shown so a decision is never hidden.
const openWhy = new Set();
function decided(d, key) {
  if (!d) return "";
  const what = d.fallback ? "no decision" : d.level ? `${d.level} thinking` : "decided";
  const open = openWhy.has(key);
  return ` · <button class="why${open ? " open" : ""}" data-why="${esc(key)}" title="what the decision model decided">${esc(what)}</button>${open ? `<div class="whyline">${esc(d.words)}</div>` : ""}`;
}
// one timer moves the clock; nothing else is drawn again for it
setInterval(() => {
  for (const el of document.querySelectorAll(".tick[data-since]")) el.textContent = clockOf(Date.now() - Number(el.dataset.since));
}, 1000);
const dur = (ms) => (ms == null ? "" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s`);
const firstLine = (s) => String(s).trim().split("\n")[0];

function argLine(name, args, typing) {
  if (!args || !Object.keys(args).length) return typing ? typing.slice(-120) : "";
  if (name === "bash") return args.command;
  // a script: its first line (often a comment saying what it does)
  if (name === "codemode") return String(args.code || "").trim().split("\n")[0];
  // a specialist's run: which app, and the task's first line
  if (name === "hand_over") return `${args.harness || ""} · ${String(args.task || "").trim().split("\n")[0]}`;
  // the screen tools: where, or what
  if (args.x != null && args.y != null) return `(${Math.round(args.x)}, ${Math.round(args.y)})` + (args.toX != null ? ` → (${Math.round(args.toX)}, ${Math.round(args.toY)})` : "");
  if (name === "type") return JSON.stringify(args.text);
  if (name === "key") return args.keys;
  if (name === "press") return args.name + (args.text != null ? ` ← ${JSON.stringify(args.text)}` : "");
  if (name === "look" || name === "read_screen") return args.app || "";
  for (const k of ["path", "file_path", "pattern", "query", "url"]) if (args[k]) return shortPath(args[k]) + (k === "pattern" && args.path ? `  ${shortPath(args.path)}` : "");
  return JSON.stringify(args);
}

// what a specialist said between its tool calls
function saidHtml(b) {
  return `<div class="said ${b.kind}">${b.kind === "note" ? "! " : ""}${esc(b.text.trim())}</div>`;
}

// a specialist's run: which app, model and folder, and where its own log is in its computer
const shortNum = (n) => (n < 1000 ? String(n) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);
function specialistHead(r) {
  if (!r) return "";
  const lim = (r.limits || [])
    .filter((l) => l.window)
    .map((l) => `${l.usedPercent}% of ${l.minutes >= 1440 ? Math.round(l.minutes / 1440) + "-day" : Math.round(l.minutes / 60) + "-hour"} limit`)
    .join(", ");
  const u = r.usage ? `${shortNum(r.usage.input + r.usage.cacheRead + (r.usage.cacheWrite || 0))} in, ${shortNum(r.usage.output)} out${r.usage.cost ? ` · $${r.usage.cost.toFixed(3)} at API prices` : ""}` : "";
  const head = [r.harness, r.model, shortPath(r.folder)].filter(Boolean).join(" · ");
  return `<div class="spec">${esc(head)}${u ? `<span class="spendnum"><br>${esc(u)}${lim ? ` · ${esc(lim)}` : ""}</span>` : ""}${r.log ? `<br>its log: <code>${esc(shortPath(r.log))}</code>` : ""}</div>`;
}

// while a specialist works, its step's line says what it is doing now
function liveLine(b) {
  const last = (b.children || []).at(-1);
  if (!last) return `${b.args?.harness || ""} · starting`;
  const now = last.type === "said" ? firstLine(last.text) : `${last.name} ${argLine(last.name, last.args)}`;
  return `${b.args?.harness || b.specialist?.harness || ""} · ${now}`;
}

// A fold's insides are drawn only while it is open: drawn closed, every tool's output and code was
// in the page (12.9 MB of it, 33,735 elements, in one conversation on 29 Nov) for nothing.
function stepHtml(b) {
  if (b.type === "said") return saidHtml(b);
  const key = `s:${b.id}`;
  const open = openKeys.has(key);
  const mark = { ok: "✓", error: "✕", running: "", waiting: "" }[b.status] ?? "";
  const head = `<summary><span class="mark ${b.status}">${mark}</span><span class="sname">${esc(b.name)}</span><span class="sarg">${esc(b.specialist && b.status === "running" ? liveLine(b) : argLine(b.name, b.args, b.typing))}</span><span class="stime">${dur(b.durationMs)}</span></summary>`;
  if (!open) return `<details class="step" data-key="${esc(key)}">${head}</details>`;
  wantFull(b.need);
  const given = b.name === "codemode" && b.args?.code ? b.args.code : b.name === "hand_over" && b.args?.task ? b.args.task : b.args && Object.keys(b.args).length ? JSON.stringify(b.args, null, 2) : b.typing || "";
  const back = b.output || (b.status === "running" ? "" : "(nothing)");
  return `<details class="step" data-key="${esc(key)}" open>${head}
    <div class="io">${b.specialist ? specialistHead(b.specialist) : ""}<h5>Given</h5><pre>${esc(given)}</pre><h5>Returned</h5><pre class="${b.status === "error" ? "err" : ""}">${esc(back)}</pre>${(b.pictures || []).map((src) => `<img class="shot" src="${esc(src)}" alt="">`).join("")}</div>
    ${b.children?.length ? `<div class="kids">${b.children.map(stepHtml).join("")}</div>` : ""}
  </details>`;
}

function blockHtml(b) {
  switch (b.type) {
    case "user":
      return `<div class="me${b.pending ? " pending" : ""}${b.research ? " deep" : ""}"><div class="bub">${esc(b.text)}</div></div>`;
    case "rnote":
      return `<div class="rnote">${b.at ? `<time>${esc(clock(b.at))}</time> ` : ""}${esc(b.text)}</div>`;
    case "research":
      return researchHtml(b.r);
    case "rdone":
      return b.d.status === "stopped"
        ? `<div class="rdone">stopped · ${b.d.read} read</div>`
        : `<button class="rdone" data-mailopen="${esc(b.d.mail || "")}">Report · ${b.d.read} read · ${b.d.minutes} min</button>`;
    case "woke": {
      // a run it began itself: a small time label ("8:00 morning check-in") that opens why it woke
      const key = `w:${b.key}`;
      const open = openKeys.has(key);
      return `<details class="woke" data-key="${esc(key)}"${open ? " open" : ""}><summary>${b.at ? `<time>${esc(clock(b.at))}</time> ` : ""}${esc(wokeLabel(b.reason))}</summary>${open ? `<div class="body">${esc(b.reason)}\n\n${esc(b.text.replace(/^\[woke:[^\]]*\]\s*/, ""))}</div>` : ""}</details>`;
    }
    case "group":
      return groupHtml(b);
    case "thinking": {
      const key = `t:${b.key}`;
      const open = openKeys.has(key) || (b.live && !closedKeys.has(key));
      if (open) wantFull(b.need);
      return `<details class="think${b.live ? " live" : ""}" data-key="${esc(key)}" data-live="${b.live ? 1 : 0}"${open ? " open" : ""}><summary>${esc(firstLine(b.text))}</summary>${open ? `<div class="body">${esc(b.text)}</div>` : ""}</details>`;
    }
    case "text":
      return `<div class="reply${b.live && streaming ? " live-caret-host" : ""}">${md(b.text)}</div>`;
    case "step":
      return `<div class="steps">${stepHtml(b)}</div>`;
    case "files":
      return `<div class="files">${b.files.map((f) => `<span class="${f.kind}" title="${esc(f.path)}: ${f.kind === "changed" ? "changed" : "read"}${f.failed ? " (failed)" : ""}">${f.kind === "changed" ? "✎ " : ""}${esc(shortPath(f.path))}</span>`).join("")}</div>`;
    case "stopped":
      return `<div class="stopped">Stopped</div>`;
    case "error":
      return `<div class="errline">${esc(b.text)}${b.times > 1 ? ` <span class="times">×${b.times}</span>` : ""}</div>`;
    case "note":
      return `<div class="note">${esc(b.text)}</div>`;
    case "told":
      return `<button class="told" data-told>${esc(b.text)}</button>`;
    case "earlier":
      return `<button class="earlier" data-earlier>Earlier</button>`;
    case "queued":
      return `<div class="me pending"><div class="bub">${esc(b.text)}</div></div>`;
    case "waiting":
      return `<div class="waiting"><i></i><i></i><i></i></div>`;
    case "tick":
      return `<div class="tickline"><span class="tick" data-since="${b.since}">${clockOf(Date.now() - b.since)}</span>${decided(b.decision, b.key || "tick")}</div>`;
    case "took":
      return `<div class="took"><span title="from your message to its last step">${esc(spoken(b.ms))}</span>${decided(b.decision, b.key)}</div>`;
    case "lasterror":
      return `<div class="errline">${esc(b.text)}</div>`;
    case "plan":
      return planHtml(b.file);
    case "brief":
      return briefHtml(b.id);
    case "card":
      cardData.set(b.id, b.card);
      return `<div class="cardui${b.answered ? " answered" : ""}" data-card="${esc(b.id)}"${b.answered ? " inert" : ""}></div>`;
  }
  return "";
}

// Deep research while it works (DR-3): one folded line, angles · read · time left, that opens to
// the angles and what it read last; the minutes count down on this device from the house's end
// time. Its own steps fold below as any run's do.
let research = null;
function researchHtml(r) {
  const key = `r:${r.id}`;
  const left = Math.max(0, Date.parse(r.endAt) - Date.now());
  const mins = Math.ceil(left / 60000);
  const share = Math.max(0, Math.min(1, left / (r.minutes * 60000)));
  const line = `${r.angles.length} angle${r.angles.length === 1 ? "" : "s"} · ${r.sources} read · ${r.status === "reporting" ? "writing the report" : `${mins} min`}`;
  return `<details class="rprog" data-key="${esc(key)}"${openKeys.has(key) ? " open" : ""} style="--left:${share.toFixed(3)}"><summary><span class="rline"></span>${esc(line)}</summary>
    <div class="body">${r.angles.map((a) => `<div class="rangle">${esc(a.text.replace(/^a\d+:\s*/, ""))}</div>`).join("")}${r.recent.map((x) => `<div class="rread">${x.kind === "search" ? "searched " : "read "}${x.link ? `<a href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.text)}</a>` : esc(x.text)}</div>`).join("")}</div></details>`;
}
// the minutes left change on their own
setInterval(() => research && schedule(), 15000);
// the message box knows when research is going (the toggle's working state)
function tellResearch() {
  document.body.classList.toggle("researching", !!research);
  $("stop").hidden = !streaming && !research;
  $("composer").style.setProperty("--left", research ? Math.max(0, Math.min(1, (Date.parse(research.endAt) - Date.now()) / (research.minutes * 60000))).toFixed(3) : "1");
}
setInterval(() => research && tellResearch(), 5000);

function toldLine() {
  if (!told?.at) return null;
  const files = told.contextFiles.map((f) => f.path.split("/").pop());
  const skills = told.skills.map((s) => s.name);
  return { type: "told", text: ["Instructions", ...files, ...skills].join(" · ") };
}

// The clock on this device: "8:00", "13:20".
function clock(at) {
  const d = new Date(typeof at === "number" ? at : Date.parse(at));
  return isNaN(d) ? "" : `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`;
}

// What woke it, in a word or two, for the label on a run it began itself (OL-8). The whole reason
// (which file landed, how long he was away) is in the Log and inside the label.
export function wokeLabel(reason) {
  const s = String(reason || "");
  let m;
  if (/morning check-in/i.test(s)) return "morning check-in";
  if (/\barrived\b/i.test(s)) return "welcome back";
  if (/landed in my Inbox/i.test(s)) return "from your Inbox";
  if ((m = s.match(/my (\S+) watch found/i))) return `${m[1]} update`;
  if ((m = s.match(/time to look at (\S+)/i))) return `${m[1]} look`;
  if (/card is waiting/i.test(s)) return "waiting for you";
  if (/long run finished/i.test(s)) return "a long run finished";
  return s.length > 40 ? s.slice(0, 39) + "…" : s;
}

// Its tool steps fold into one grey line, "3 steps · 12 s", that opens on tap (OL-6). Thinking
// between them and the files the run touched go inside; a thought still being written stays out,
// so it shows as it comes.
export function fold(blocks) {
  const out = [];
  let g = null;
  const end = () => {
    if (!g) return;
    if (g.items.some((b) => b.type === "step")) out.push(g);
    else out.push(...g.items);
    g = null;
  };
  for (const b of blocks) {
    if (b.type === "files" && !g) {
      // the files a run read or changed go into that run's last fold
      const last = [...out].reverse().find((x) => x.type === "group" || x.type === "user" || x.type === "woke");
      if (last?.type === "group") {
        last.items.push(b);
        continue;
      }
    }
    const foldable = b.type === "step" || b.type === "files" || (b.type === "thinking" && !b.live);
    if (foldable) {
      g ??= { type: "group", items: [], key: `g:${b.key || b.id}` };
      g.items.push(b);
    } else {
      end();
      out.push(b);
    }
  }
  end();
  return out;
}

function groupHtml(g) {
  const steps = g.items.filter((b) => b.type === "step");
  const running = steps.find((s) => s.status === "running" || s.status === "waiting");
  // how long the steps took, from the first being asked for to the last answer (the model's time
  // between them included); without those times (a run still being drawn live), the tools' own
  const starts = steps.map((s) => s.startAt).filter(Boolean);
  const ends = steps.map((s) => s.endAt).filter(Boolean);
  const span = starts.length && ends.length === steps.length ? Math.max(...ends) - Math.min(...starts) : null;
  const ms = span != null && span >= 0 ? span : steps.reduce((t, s) => t + (s.durationMs || 0), 0);
  const n = `${steps.length} step${steps.length === 1 ? "" : "s"}`;
  const line = running ? `${n} · ${running.name} ${running.specialist ? liveLine(running) : argLine(running.name, running.args, running.typing)}` : `${n}${ms ? ` · ${dur(ms)}` : ""}`;
  const failed = steps.some((s) => s.status === "error");
  const open = openKeys.has(g.key);
  return `<details class="group${running ? " running" : ""}${failed ? " failed" : ""}" data-key="${esc(g.key)}"${open ? " open" : ""}><summary><span class="gl">${esc(line)}</span><svg class="gchev" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 4.5l3 3 3-3"/></svg></summary>${open ? `<div class="inside">${g.items.map(blockHtml).join("")}</div>` : ""}</details>`;
}

function allBlocks() {
  const blocks = fold(conv.blocks({ streaming }));
  // deep research going: where it is, under his question (the last one that started research)
  if (research) {
    let i = -1;
    blocks.forEach((b, j) => b.type === "user" && b.research && (i = j));
    if (i >= 0) blocks.splice(i + 1, 0, { type: "research", r: research });
  }
  // research that is over: a quiet line under its question that opens the report in Mail
  const done = [...(snap?.researchDone || [])];
  for (let j = blocks.length - 1; j >= 0; j--) {
    const b = blocks[j];
    if (b.type !== "user" || !b.research) continue;
    const k = done.findLastIndex((d) => d.question === b.text);
    if (k < 0) continue;
    blocks.splice(j + 1, 0, { type: "rdone", d: done[k] });
    done.splice(k, 1);
  }
  const t = toldLine();
  if (t && !conv.from) blocks.unshift(t);
  if (conv.from) blocks.unshift({ type: "earlier" });
  for (const s of queue.steering) blocks.push({ type: "queued", text: s });
  for (const s of queue.followUp) blocks.push({ type: "queued", text: s });
  if (streaming) {
    const last = blocks.at(-1);
    const busy = last && ((last.type === "text" && last.live) || (last.type === "thinking" && last.live) || (last.type === "step" && last.status === "running"));
    if (!busy) blocks.push({ type: "waiting" });
    // how long this run has been going (TT-1), from his message's time in pi's record
    const span = runSpans(conv.messages).at(-1);
    if (span?.start) blocks.push({ type: "tick", since: span.start, decision: conv.decisionFor(conv.messages[span.from]) });
  }
  if (lastError) blocks.push({ type: "lasterror", text: lastError });
  return blocks;
}

// Each block is its own element; only blocks whose markup changed are replaced, so an open step,
// a text selection or a scroll position in the rest of the conversation is left alone.
let drawn = [];
// Whether the conversation is showing its end. Kept from scrolling, because a resize (a phone's
// keyboard coming and going, the window changing) moves the view without the reader asking.
let atEndNow = true;
const logAtEnd = (log) => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
$("log").addEventListener("scroll", () => (atEndNow = logAtEnd($("log"))), { passive: true });
new ResizeObserver(() => atEndNow && toEnd()).observe($("log"));
function toEnd() {
  const log = $("log");
  log.scrollTop = log.scrollHeight;
  atEndNow = true;
}

function render(all = false, fromBottom = null) {
  const log = $("log");
  const atEnd = atEndNow || logAtEnd(log);
  const host = $("hist");
  const html = allBlocks().map(blockHtml);
  if (all) {
    host.innerHTML = "";
    drawn = [];
  }
  html.forEach((h, i) => {
    if (drawn[i] === h) return;
    const el = document.createElement("div");
    el.className = "blk";
    el.innerHTML = h;
    if (host.children[i]) host.replaceChild(el, host.children[i]);
    else host.appendChild(el);
    drawn[i] = h;
  });
  while (host.children.length > html.length) host.lastChild.remove();
  drawn.length = html.length;
  // the caret sits after the last word of the text being written
  host.querySelectorAll(".live-caret").forEach((e) => e.classList.remove("live-caret"));
  const lastLive = [...host.querySelectorAll(".live-caret-host")].pop();
  const tail = lastLive && [...lastLive.querySelectorAll("p, li, pre")].pop();
  if (tail) tail.classList.add("live-caret");
  mountCards(host);
  if (fromBottom != null) {
    log.scrollTop = log.scrollHeight - fromBottom;
    atEndNow = logAtEnd(log);
  } else if (atEnd || all) toEnd();
  const eb = host.querySelector("[data-earlier]");
  if (eb !== watchedEarlier) {
    earlierSeen.disconnect();
    if (eb) earlierSeen.observe(eb);
    watchedEarlier = eb;
  }
}

// The part of the conversation before the one the house sent (it sends the latest part only,
// house/relay.mjs windowed): fetched when he scrolls up to it, a little before he reaches the top,
// and put in above without moving what he is reading.
let earlierBusy = false;
let watchedEarlier = null;
const earlierSeen = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && loadEarlier(), { root: $("log"), rootMargin: "800px 0px 0px 0px" });
async function loadEarlier() {
  if (earlierBusy || !conv.from || !snap?.session?.file) return;
  earlierBusy = true;
  const file = snap.session.file;
  const before = conv.from;
  try {
    const part = await api(`history?f=${encodeURIComponent(file.split("/").pop())}&before=${before}`);
    if (snap?.session?.file !== file || conv.from !== before) return;
    const log = $("log");
    const fromBottom = log.scrollHeight - log.scrollTop;
    conv.prepend(part);
    render(true, fromBottom);
  } catch (e) {
    fail(e);
  } finally {
    earlierBusy = false;
  }
}

// Long texts the house cut short (house/relay.mjs slim), asked for whole when their fold is opened,
// and kept for this conversation, so a new snapshot does not cut them again.
const fullGot = new Map(); // "e:<entry id>" | "call:<tool call id>" | "inner:<id>" -> what the house sent
const fullAsking = new Set();
const fullFailed = new Map(); // key -> when it failed (tried again a little later: a result not yet written)
function wantFull(need) {
  for (const k of need || []) {
    if (fullGot.has(k) || fullAsking.has(k) || Date.now() - (fullFailed.get(k) || 0) < 5000) continue;
    fullAsking.add(k);
    const i = k.indexOf(":");
    const by = { e: "e", call: "call", inner: "inner" }[k.slice(0, i)];
    const f = encodeURIComponent(String(snap?.session?.file || "").split("/").pop());
    fetch(`/api/full?f=${f}&${by}=${encodeURIComponent(k.slice(i + 1))}`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .then((d) => {
        fullAsking.delete(k);
        if (!d || !conv.fill(k, d)) return fullFailed.set(k, Date.now());
        fullGot.set(k, d);
        schedule(true);
      });
  }
}

// ---------------------------------------------------------------- the last known state (SP17-2)
// What the page last showed is kept on this device, so opening the app shows it at once, before the
// house has answered (or when it can't), and each view shows what it had while it fills in again.
// Kept a few seconds after things settle; every view is replaced as soon as the house sends it.
const KEEP = "glasshouse.last.v2";
// the first one kept the whole conversation, megabytes of it, read back at every opening
try {
  localStorage.removeItem("glasshouse.last.v1");
} catch {}
// of the conversation, its latest blocks: what shows first, at its end
const KEEP_BLOCKS = 40;
const keptViews = { hist: "chat", mailview: "mail", logitems: "log", watchview: "watches", teamview: "team" };
let keepTimer = null;
function keepSoon() {
  clearTimeout(keepTimer);
  keepTimer = setTimeout(keepNow, streaming ? 10000 : 2500);
}
function keepNow() {
  if (!snap) return; // only what the house itself sent
  const views = {};
  for (const id of Object.keys(keptViews)) {
    const el = $(id);
    // a view is kept only while it shows the house's answer (not an open message or a search)
    if (el.children.length && !(id === "mailview" && mailOpen) && !(id === "logitems" && logQ) && !el.innerHTML.includes("Can't reach the house"))
      views[id] = id === "hist" ? [...el.children].slice(-KEEP_BLOCKS).map((c) => c.outerHTML).join("") : el.innerHTML;
  }
  const kept = { at: Date.now(), title: $("titletext").textContent, model: $("model").textContent, views };
  try {
    localStorage.setItem(KEEP, JSON.stringify(kept));
  } catch {
    // too big for this device's storage: keep the lists, not the conversation
    delete kept.views.hist;
    try {
      localStorage.setItem(KEEP, JSON.stringify(kept));
    } catch {}
  }
}
function showKept() {
  let kept = null;
  try {
    kept = JSON.parse(localStorage.getItem(KEEP) || "null");
  } catch {}
  if (!kept) return;
  if (kept.title) $("titletext").textContent = kept.title;
  if (kept.model) $("model").textContent = kept.model;
  for (const [id, html] of Object.entries(kept.views || {})) if (!$(id).children.length) $(id).innerHTML = html;
  // the conversation shows its end, as it does once the house answers
  requestAnimationFrame(toEnd);
}
for (const id of Object.keys(keptViews)) new MutationObserver(() => snap && keepSoon()).observe($(id), { childList: true });

// ---------------------------------------------------------------- cards
// A card pi showed (its show tool) is drawn by A2UI's own renderer (page/vendor/a2ui.js, loaded
// the first time a card appears). A tapped button becomes the next message, sent from whichever
// page was tapped, so the Mac and the phone both see it as any message.
const cardData = new Map();
let a2ui = null;
async function mountCards(host) {
  const todo = [...host.querySelectorAll(".cardui[data-card]:not([data-drawn])")];
  if (!todo.length) return;
  a2ui ??= import("./vendor/a2ui.js");
  const { drawCard } = await a2ui;
  for (const el of todo) {
    if (el.dataset.drawn) continue;
    el.dataset.drawn = "1";
    const card = cardData.get(el.dataset.card);
    if (!card) continue;
    const r = drawCard(el, tappable(card), (a) => answerCard(a));
    if (r.problems?.length) el.textContent = `This card could not be drawn: ${r.problems.join("; ")}`;
  }
  if (atEndNow) toEnd();
}
// A2UI draws a "borderless" button as bare link text, which in these cards read as plain words
// (24 Nov: eight choices looked like a list, white on white). Every button here is something to
// tap, so a borderless one is drawn as an ordinary button; primary stays primary.
export function tappable(card) {
  const fix = (list) => (Array.isArray(list) ? list.map((c) => (c?.component === "Button" && c.variant === "borderless" ? { ...c, variant: "default" } : c)) : list);
  if (Array.isArray(card)) return fix(card);
  if (card && Array.isArray(card.components)) return { ...card, components: fix(card.components) };
  return card;
}
const plain = (v) => (Array.isArray(v) ? v.map(plain).join(", ") : v === true ? "yes" : v === false ? "no" : v == null ? "-" : typeof v === "object" ? JSON.stringify(v) : String(v));
export function cardAnswer({ name, context }) {
  const values = Object.entries(context || {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}: ${plain(v)}`);
  return `[${name}${values.length ? ` - ${values.join(", ")}` : ""}]`;
}
// Waiting for you: each open item in Desktop/Waiting/ as a card above the message box, built by
// the house from the file. A tap answers the file (POST /api/waiting/answer), not the chat; once
// answered the file no longer counts as open, and the house tells every page.
const shownWaiting = new Map(); // id -> element
const from = location.port === "4873" ? "phone" : "mac";
async function drawWaiting(list) {
  const host = $("waiting");
  const open = new Set(list.map((w) => w.item.id));
  for (const [id, el] of shownWaiting) if (!open.has(id)) (el.remove(), shownWaiting.delete(id));
  const fresh = list.filter((w) => !shownWaiting.has(w.item.id));
  if (!fresh.length) return;
  a2ui ??= import("./vendor/a2ui.js");
  const { drawCard } = await a2ui;
  for (const w of fresh) {
    if (shownWaiting.has(w.item.id)) continue;
    const el = document.createElement("div");
    el.className = "cardui waitcard";
    el.dataset.waiting = w.item.id;
    shownWaiting.set(w.item.id, el);
    host.appendChild(el);
    const r = drawCard(el, tappable(w.card), (a) => answerWaiting(el, a.context));
    if (r.problems?.length) el.textContent = `${w.item.title} (this card could not be drawn: ${r.problems.join("; ")})`;
  }
}
async function answerWaiting(el, { id, value }) {
  el.setAttribute("inert", "");
  try {
    await api("waiting/answer", { id, value, from });
  } catch (e) {
    el.removeAttribute("inert");
    fail(e);
  }
}

async function answerCard(action) {
  toEnd();
  try {
    await api("prompt", { text: cardAnswer(action) });
  } catch (e) {
    fail(e);
  }
}

// What is open follows clicks only. (The browser also fires "toggle" for an element created open,
// so toggle events can't tell a click from a redraw.) An open thought hides its one-line summary,
// so a click on its text folds it again.
$("hist").addEventListener("click", (e) => {
  if (e.target.closest("[data-told]")) return openTold();
  if (e.target.closest("[data-earlier]")) return loadEarlier();
  const why = e.target.closest("[data-why]");
  if (why) {
    const k = why.dataset.why;
    openWhy.has(k) ? openWhy.delete(k) : openWhy.add(k);
    return schedule(true);
  }
  const rep = e.target.closest("[data-mailopen]");
  if (rep?.dataset.mailopen) return setTab("mail", rep.dataset.mailopen);
  const summary = e.target.closest("summary");
  const thought = !summary && e.target.closest("details.think[open] .body");
  if (!summary && !thought) return;
  if (window.getSelection()?.toString()) return; // selecting text is not a click to fold
  const d = (summary || thought).closest("details");
  const key = d.dataset.key;
  const opening = !d.open;
  if (thought) {
    e.preventDefault();
    d.open = false;
  }
  if (opening) {
    openKeys.add(key);
    closedKeys.delete(key);
  } else {
    openKeys.delete(key);
    if (d.dataset.live === "1") closedKeys.add(key);
  }
  // the stored markup no longer matches the element; drawn again from the sets now (a fold's insides
  // are drawn only while it is open)
  const i = [...$("hist").children].indexOf(d.closest(".blk"));
  if (i >= 0) drawn[i] = null;
  schedule(true);
});

// ---------------------------------------------------------------- sending, steering, stopping
async function api(path, body) {
  const r = await fetch(`/api/${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}

function fail(e) {
  lastError = e.message;
  render();
  setTimeout(() => {
    if (lastError === e.message) {
      lastError = "";
      render();
    }
  }, 6000);
}

async function send() {
  const text = $("input").value.trim();
  if (!text) return;
  $("input").value = "";
  grow();
  toEnd(); // what you just sent, and what comes back, are what you want to see
  try {
    const r = await api("prompt", { text });
    // not started (the day's allowance is spent): the house said why in the chat; keep the words
    if (r.refused) {
      $("input").value = text;
      grow();
    }
  } catch (e) {
    $("input").value = text;
    grow();
    fail(e);
  }
}

function grow() {
  const t = $("input");
  t.style.height = "auto";
  // Measured only while it is laid out. In a hidden view (the page reloaded on Mail or Watches, as a house
  // restart does) scrollHeight is 0: the box was set to 0px, stayed so when Chat came back, and took no
  // clicks or typing (29 Nov, the Mac app). Left at auto, it has its one-line height until shown.
  if (t.scrollHeight) t.style.height = `${Math.min(t.scrollHeight, 200)}px`;
  $("send").disabled = !t.value.trim();
  $("deeprow").classList.toggle("ready", !!t.value.trim());
}

$("input").addEventListener("input", grow);
// The whole rounded box is the place to type, not only its line of text: a click anywhere in it but on
// its buttons puts the cursor in it.
$("composer").addEventListener("click", (e) => {
  if (!e.target.closest("button, textarea")) $("input").focus();
});
$("input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!deep.claim()) send();
  }
  if (e.key === "Escape" && streaming) api("stop", {}).catch(fail);
});
// holding send opens the deep research slider; send then starts it (page/deep.js)
async function startDeep(text, { minutes, effort }) {
    $("input").value = "";
    grow();
    toEnd();
    try {
      const r = await api("research", { text, minutes, effort });
      if (r.refused) {
        $("input").value = text;
        grow();
        lastError = r.why || "";
        render();
      }
    } catch (e) {
      $("input").value = text;
      grow();
      fail(e);
    }
}
const deep = initDeep({
  $,
  start: startDeep,
  ask: () => api("research/report", {}).catch(fail),
});
// the visible way in (DR-10, his word: "not hidden and visible"): a quiet row under the box. With
// words in the box, a time starts deep research on them; exhaustive, pressed first, makes it so.
$("deeprow").addEventListener("click", (e) => {
  const ex = e.target.closest(".dex");
  if (ex) return ex.setAttribute("aria-pressed", String(ex.getAttribute("aria-pressed") !== "true"));
  const b = e.target.closest("[data-dmin]");
  if (!b) return;
  const text = $("input").value.trim();
  if (!text) return $("input").focus();
  const exhaustive = $("deeprow").querySelector(".dex").getAttribute("aria-pressed") === "true";
  $("deeprow").querySelector(".dex").setAttribute("aria-pressed", "false");
  startDeep(text, { minutes: Number(b.dataset.dmin), effort: exhaustive ? "exhaustive" : "deep" });
});
$("send").onclick = () => {
  if (!deep.claim({ click: true })) send();
};
$("stop").onclick = () => {
  speaker.hush();
  api("stop", {}).catch(fail);
};

// ---------------------------------------------------------------- talking
// Tap the mic and speak; the words so far show faintly in the message box; tap again and the
// whole thing is sent as one message. A test may put a recorded file in the mic's place
// (window.glassHouseVoice.useFile); the live mic is opened only by a tap with no file set.
let recording = null;
let nextFile = null;
let typedBefore = "";
function drawWave(data, seconds) {
  const c = $("wave");
  const w = (c.width = c.clientWidth * devicePixelRatio);
  const h = (c.height = c.clientHeight * devicePixelRatio);
  const g = c.getContext("2d");
  g.strokeStyle = "rgba(29, 53, 87, .55)";
  g.lineWidth = 1.2 * devicePixelRatio;
  g.beginPath();
  for (let i = 0; i < w; i++) {
    const v = (data[Math.floor((i / w) * data.length)] - 128) / 128;
    g[i ? "lineTo" : "moveTo"](i, h / 2 + Math.max(-0.48, Math.min(0.48, v * 1.4)) * h);
  }
  g.stroke();
  const s = Math.floor(seconds);
  $("clock").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
function heardSoFar(text) {
  $("input").value = [typedBefore, text].filter(Boolean).join(" ");
  grow();
}
async function toggleMic() {
  const mic = $("mic");
  if (!recording) {
    typedBefore = $("input").value.trim();
    recording = new Recording({ onWords: heardSoFar, onLevel: drawWave });
    mic.setAttribute("aria-pressed", "true");
    $("composer").classList.add("hearing");
    $("input").readOnly = true;
    const file = nextFile;
    nextFile = null;
    try {
      await recording.start(file);
    } catch (e) {
      endMic(typedBefore);
      return fail(e);
    }
    return;
  }
  const r = recording;
  recording = null;
  mic.setAttribute("aria-pressed", "false");
  mic.disabled = true;
  try {
    const text = await r.stop();
    endMic([typedBefore, text].filter(Boolean).join(" "));
    if (text) send();
  } catch (e) {
    endMic(typedBefore);
    fail(e);
  }
}
function endMic(text) {
  $("mic").disabled = false;
  $("mic").setAttribute("aria-pressed", "false");
  $("composer").classList.remove("hearing");
  $("clock").textContent = "";
  $("input").readOnly = false;
  $("input").value = text;
  grow();
}
$("mic").onclick = toggleMic;

// The speaker: replies are always written; with it on they are also spoken. Kept per device.
const speaker = new Speaker({ onSpeaking: (on) => $("speaker").classList.toggle("speaking", on) });
let speakerOn = localStorage.getItem("glasshouse.speaker") === "on";
function showSpeaker() {
  $("speaker").setAttribute("aria-pressed", String(speakerOn));
}
$("speaker").onclick = () => {
  speakerOn = !speakerOn;
  localStorage.setItem("glasshouse.speaker", speakerOn ? "on" : "off");
  if (speakerOn) {
    speaker.unlock();
    speaker.warm();
  }
  else speaker.hush();
  showSpeaker();
};
// a remembered "on" can play only once the page has been touched (browsers' rule)
addEventListener("pointerdown", () => speakerOn && speaker.unlock(), { once: true });
showSpeaker();
function speakReply(message, done) {
  if (!speakerOn || !message) return;
  const text = (message.content || []).filter((c) => c.type === "text").map((c) => c.text).join("");
  if (text.trim() || done) speaker.follow(text, done);
}
window.glassHouseVoice = {
  trace,
  useFile(url) {
    nextFile = url;
  },
};

// ---------------------------------------------------------------- conversations
const ago = (iso) => {
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (!isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

async function loadSessions() {
  const list = await api("sessions").catch(() => []);
  $("convs").innerHTML =
    list.map((s) => `<button class="conv${s.current ? " cur" : ""}" data-file="${esc(s.file)}"><div class="t">${esc(s.title)}</div><div class="w">${ago(s.last)}</div></button>`).join("") ||
    `<div class="empty" style="padding:8px 10px">None yet</div>`;
}

$("convs").addEventListener("click", async (e) => {
  const b = e.target.closest("[data-file]");
  if (!b) return;
  document.body.classList.remove("lists");
  if (b.classList.contains("cur")) return;
  try {
    await api("sessions/open", { file: b.dataset.file });
  } catch (err) {
    fail(err);
  }
});
const newConv = async () => {
  document.body.classList.remove("lists");
  try {
    await api("sessions/new", {});
    $("input").focus();
  } catch (e) {
    fail(e);
  }
};
$("new").onclick = newConv;
$("new2").onclick = newConv;
$("title").onclick = () => {
  if (matchMedia("(max-width: 899px)").matches) document.body.classList.toggle("lists");
};
document.addEventListener("click", (e) => {
  if (document.body.classList.contains("lists") && !e.target.closest("#list, #title")) document.body.classList.remove("lists");
});

// ---------------------------------------------------------------- the live view, as cards
// The glass-house icon in the header turns the chat into the live view's cards and back, as the
// icon in its computer's menu bar does for its wallpaper. While shown it reads /api/live every
// few seconds; hidden, it reads nothing.
let stopLive = null;
function showLive(on) {
  $("livepanel").style.top = `${$("top").offsetHeight}px`;
  $("livepanel").hidden = !on;
  $("liveopen").setAttribute("aria-pressed", String(on));
  stopLive?.();
  stopLive = on ? startLive($("livepanel"), "cards") : null;
}
$("liveopen").onclick = () => showLive($("livepanel").hidden);
document.addEventListener("keydown", (e) => e.key === "Escape" && $("sheet").hidden && $("viewer").hidden && !$("livepanel").hidden && showLive(false));


// ---------------------------------------------------------------- Chat · Mail · Log (Stage 12)
// One page, three views over the one list in the house (house/onelist.mjs): Chat is the
// conversation (pi's file and its live events), Mail its messages to him, Log what happened around
// it. On the Mac they are a quiet switch at the top; on the phone, a tab bar at the bottom.
const isPhone = /iPhone|iPod/.test(navigator.userAgent);
document.body.classList.toggle("phone", isPhone);
const shell = window.webkit?.messageHandlers?.shell;
document.body.classList.toggle("noshell", !shell);
let tab = "chat";
function setTab(t, mailId = null) {
  tab = t;
  // kept across a reload (the house restarting reloads the page): the view he chose stays
  try {
    sessionStorage.setItem("tab", t);
  } catch {}
  document.body.dataset.tab = t;
  for (const b of document.querySelectorAll("#switch [data-tab], #tabs [data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === t));
  $("chatview").hidden = t !== "chat";
  $("mailview").hidden = t !== "mail";
  $("logview").hidden = t !== "log";
  $("watchview").hidden = t !== "watches";
  $("teamview").hidden = t !== "team";
  if (!$("livepanel").hidden) showLive(false);
  document.body.classList.remove("lists");
  if (t === "mail") {
    mailOpen = mailId;
    drawMail();
  }
  if (t === "log") drawLog();
  if (t === "watches") drawWatches();
  if (t === "team") drawTeam();
  if (t === "chat") {
    grow();
    requestAnimationFrame(toEnd);
  }
  tellShell();
}
document.addEventListener("click", (e) => {
  const b = e.target.closest("#switch [data-tab], #tabs [data-tab]");
  if (b) setTab(b.dataset.tab);
});
document.body.dataset.tab = tab;
initWatches((path, body) => api(path, body));
initTeam((path, body) => api(path, body));
// a plan card redraws when its file changes (house/plans.mjs; page/plan.js)
initPlans((path, body) => api(path, body), () => {
  drawn = drawn.map(() => null);
  schedule();
});
// a question card before a deep run redraws when he (or the other device) answers it
initBriefs((path, body) => api(path, body), () => {
  drawn = drawn.map(() => null);
  schedule();
});
// the next-look times move with the clock: draw again now and then while the watches show
setInterval(() => tab === "watches" && !document.hidden && drawWatches({ auto: true }), 30000);

// ---------------------------------------------------------------- Mail (OL-3)
// Each message is a card: a bold title, two lines of it, and its files as small chips that open the
// file. Unread is counted from the files; opening a message (or one of its files) marks it read,
// on every page at once (the house tells them all).
let unreadNow = 0;
let mailOpen = null;
let backTo = 0;
let listAt = null; // where the list was when a message was opened, for coming back to it
const when = (iso) => new Date(iso).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const FILE = `<svg viewBox="0 0 12 14" aria-hidden="true"><path d="M2 1h5l3 3v9H2z"/><path d="M7 1v3h3"/></svg>`;
function showMailDot(m) {
  unreadNow = m?.unread || 0;
  for (const c of document.querySelectorAll(".count")) {
    c.textContent = unreadNow ? String(unreadNow) : "";
    c.hidden = !unreadNow;
  }
  tellShell();
}
const PDF = `<svg viewBox="0 0 24 28" aria-hidden="true"><path d="M3 1h12l6 6v20H3z"/><path d="M15 1v6h6"/><path d="M7 14h10M7 18h10M7 22h6"/></svg>`;
const chip = (id, n) => `<button class="chip" data-of="${esc(id)}" data-file="${esc(n)}">${FILE}<span>${esc(n)}</span></button>`;
const doc = (id, n) => `<button class="chip doc" data-of="${esc(id)}" data-file="${esc(n)}">${PDF}<span><b>${esc(n.replace(/\.pdf$/i, ""))}</b><small>PDF · opens in the viewer</small></span></button>`;
const chips = (id, files) => {
  if (!files.length) return "";
  const pdfs = files.filter((n) => /\.pdf$/i.test(n));
  const rest = files.filter((n) => !/\.pdf$/i.test(n));
  return `<div class="chips">${pdfs.map((n) => doc(id, n)).join("")}${rest.map((n) => chip(id, n)).join("")}</div>`;
};
async function drawMail() {
  if (mailOpen) return openMail(mailOpen);
  const r = await api("list?kind=mail").catch(() => null);
  if (!r && tab === "mail" && !mailOpen && !$("mailview").children.length) $("mailview").innerHTML = `<div class="none">Can't reach the house just now. Mail shows here when it's back.</div>`;
  if (!r || tab !== "mail" || mailOpen) return;
  showMailDot({ unread: r.unread });
  // drawn again when a message is read or arrives: where he was in the list stays put, and coming
  // back from a message returns to where he opened it
  const back = listAt;
  listAt = null;
  paint(
    $("mailview"),
    r.items.length
      ? r.items.map((m) => `<article class="mcard${m.read ? "" : " unread"}" data-mail="${esc(m.id)}"><div class="mh"><b>${esc(m.subject)}</b><time>${esc(when(m.at))}</time></div><p>${esc(m.text)}</p>${chips(m.id, m.files)}</article>`).join("")
      : `<div class="none">Nothing yet</div>`,
  );
  if (back != null) $("mailview").scrollTop = back;
}
async function openMail(id) {
  mailOpen = id;
  const m = await fetch(`/api/mail/item?id=${encodeURIComponent(id)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  if (!m) {
    mailOpen = null;
    return drawMail();
  }
  if (tab !== "mail" || mailOpen !== id) return;
  // the message he is reading, drawn again (mail arriving, the house back): it stays as it is unless
  // it changed, and he stays where he was in it; a message just opened starts at its top
  const view = $("mailview");
  const again = view.querySelector(".open")?.dataset.message === id;
  paint(view, `<div class="open" data-message="${esc(id)}"><button class="back" data-mailback aria-label="Back">‹</button><h2>${esc(m.subject)}</h2><time>${esc(when(m.at))}</time>${chips(m.id, m.files)}<div class="body reply">${md(m.body)}</div></div>`);
  if (!again) view.scrollTop = 0;
}
$("mailview").onclick = (e) => {
  const f = e.target.closest("[data-file]");
  if (f) return openFile(f.dataset.of, f.dataset.file, f);
  if (e.target.closest("[data-mailback]")) {
    mailOpen = null;
    listAt = backTo;
    return drawMail();
  }
  const m = e.target.closest("[data-mail]");
  if (m) {
    backTo = $("mailview").scrollTop;
    openMail(m.dataset.mail);
  }
};

// A file sent with a message (Stage 19). In the Mac and iPhone apps a report (PDF), a video, a
// sound or a picture opens in the system's own viewer and player: the page hands the app the
// file's address and the app fetches it through the same door (the phone's token stays in the
// app). Text opens here, formatted. In a plain browser everything opens here, each kind in its
// own element. Opening a file counts as reading the message. A file that can't be fetched says
// so: nothing opens empty.
const KINDS = [
  ["text", /\.(md|txt|csv|log|json)$/i],
  ["pdf", /\.pdf$/i],
  ["video", /\.(mp4|m4v|mov|webm)$/i],
  ["audio", /\.(mp3|m4a|aac|wav|aiff?|flac|ogg)$/i],
  ["image", /\.(png|jpe?g|gif|webp|heic|svg)$/i],
];
const fileKind = (name) => KINDS.find(([, re]) => re.test(name))?.[0] || "file";
const nativeOpen = window.webkit?.messageHandlers?.open;
function toast(text) {
  document.querySelector(".toast")?.remove();
  document.body.insertAdjacentHTML("beforeend", `<div class="toast" role="status">${esc(text)}</div>`);
  setTimeout(() => document.querySelector(".toast")?.remove(), 5000);
}
// the app says how opening went: a chip shows it is fetching, and a failure is said plainly
window.glassHouseOpened = (r) => {
  for (const c of document.querySelectorAll(".chip.busy")) c.classList.remove("busy");
  if (r && r.ok === false) toast(`Couldn't open ${r.name || "that file"}: ${r.error || "the house didn't answer"}`);
};
async function openFile(id, name, chip) {
  const url = `/api/mail/file?id=${encodeURIComponent(id)}&name=${encodeURIComponent(name)}`;
  fetch(`/api/mail/item?id=${encodeURIComponent(id)}`).catch(() => {});
  const kind = fileKind(name);
  if (nativeOpen && kind !== "text") {
    chip?.classList.add("busy");
    nativeOpen.postMessage({ path: url, name, kind });
    return;
  }
  $("viewname").textContent = name;
  const frame = $("viewframe");
  const box = $("viewer").querySelector(".viewbox");
  box.querySelector(".viewtext")?.remove();
  frame.hidden = true;
  frame.src = "about:blank";
  if (kind === "text") {
    const text = await fetch(url).then((r) => (r.ok ? r.text() : null)).catch(() => null);
    const inner = text == null ? `<p class="none">Couldn't fetch ${esc(name)} just now. Try again in a moment.</p>` : /\.md$/i.test(name) ? md(text) : `<pre>${esc(text)}</pre>`;
    box.insertAdjacentHTML("beforeend", `<div class="viewtext reply">${inner}</div>`);
  } else if (kind === "video" || kind === "audio" || kind === "image") {
    const el = kind === "image" ? `<img src="${esc(url)}" alt="${esc(name)}">` : `<${kind} src="${esc(url)}" controls playsinline preload="metadata"></${kind}>`;
    box.insertAdjacentHTML("beforeend", `<div class="viewtext viewmedia ${kind}">${el}</div>`);
  } else {
    frame.hidden = false;
    frame.src = url;
  }
  $("viewer").hidden = false;
}
const closeViewer = () => {
  $("viewer").hidden = true;
  $("viewframe").src = "about:blank";
  $("viewer").querySelector(".viewtext")?.remove();
};
$("viewclose").onclick = closeViewer;
$("viewer").addEventListener("click", (e) => e.target.id === "viewer" && closeViewer());
document.addEventListener("keydown", (e) => e.key === "Escape" && !$("viewer").hidden && closeViewer());

// ---------------------------------------------------------------- Log (OL-7, OL-10)
// The step-by-step record with its times, newest first: every Diary line and the house's own log
// of arrivals and Inbox landings, read from disk each time it is drawn. One plain search field.
let logQ = "";
let logBusy = false;
const dayLabel = (d) => {
  const today = new Date();
  const y = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "long", day: "numeric", month: "short" });
};
// paths in its computer, short: its Desktop is where it works
function shortAll(s) {
  let t = String(s ?? "");
  const cwd = snap?.session?.cwd;
  const home = snap?.session?.home;
  if (cwd) t = t.split(cwd + "/").join("");
  if (home) t = t.split(home + "/").join("~/");
  return t;
}
async function drawLog() {
  if (logBusy) return;
  logBusy = true;
  const q = logQ;
  const r = await api(`list?kind=log&limit=400${q ? `&q=${encodeURIComponent(q)}` : ""}`).catch(() => null);
  logBusy = false;
  if (q !== logQ) return drawLog();
  if (!r && tab === "log" && !$("logitems").children.length) $("logitems").innerHTML = `<div class="none">Can't reach the house just now. The log shows here when it's back.</div>`;
  if (!r || tab !== "log") return;
  let day = "";
  // drawn every 10 s: written only when a line came or went, so a scroll through it isn't stopped
  paint(
    $("logitems"),
    r.items
      .map((it) => {
        const d = new Date(it.at);
        const head = d.toDateString() !== day ? ((day = d.toDateString()), `<h6>${esc(dayLabel(d))}</h6>`) : "";
        return `${head}<div class="ll ${esc(it.what)}" title="${esc(it.from)}"><time>${esc(clock(it.at))}</time><span>${esc(shortAll(it.text))}</span></div>`;
      })
      .join("") || `<div class="none">${q ? "No match" : "Nothing yet"}</div>`,
  );
}
let logTimer = null;
$("logsearch").addEventListener("input", (e) => {
  clearTimeout(logTimer);
  logTimer = setTimeout(() => {
    logQ = e.target.value.trim();
    drawLog();
  }, 180);
});
setInterval(() => tab === "log" && !document.hidden && !logQ && drawLog(), 10000);

// ---------------------------------------------------------------- now (OL-2, OL-5)
// What it is doing now, from the newest session file (the live view's own reading, GET /api/now):
// a strip under the screen on the Mac (the app draws it from what this page says), a quiet line
// under the screen strip on the phone.
let nowInfo = null;
let nowTimer = null;
function soonNow() {
  if (nowTimer) return;
  nowTimer = setTimeout(async () => {
    nowTimer = null;
    nowInfo = await api("now").catch(() => nowInfo);
    drawNow();
  }, 700);
}
setInterval(() => !document.hidden && soonNow(), 15000);
export function nowText(n, working) {
  if (!n?.session) return "";
  const step = n.step?.line ? shortAll(n.step.line) : "";
  if (working) return `Now: ${step || (n.request?.text ? `thinking about “${n.request.text}”` : "thinking")}`;
  const last = step || n.request?.text || "";
  return last ? `Last: ${last}` : "";
}
function drawNow() {
  const t = nowText(nowInfo, streaming);
  $("now").textContent = t;
  $("now").title = t;
  tellShell();
}

// ---------------------------------------------------------------- the app around the page
// The Mac and phone apps hear which view is showing, whether it is working, what it is doing now,
// how much mail is unread and, on the phone, where to lay the live strip of its screen. They tell
// the page their shape back (glassHouseShell).
const shellState = { wide: false, aspect: null };
let shellSaid = "";
let typingNow = false;
function stripRect() {
  if (!isPhone || tab !== "chat" || shellState.wide || typingNow) return null;
  if (!$("livepanel").hidden || !$("sheet").hidden || !$("viewer").hidden || document.body.classList.contains("lists")) return null;
  const b = $("stripbox").getBoundingClientRect();
  if (b.width < 20 || b.height < 20) return null;
  return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) };
}
function tellShell() {
  if (!shell) return;
  // "fresh" on the first word after a load: the app then says its shape again
  const msg = { tab, busy: streaming, now: nowText(nowInfo, streaming), unread: unreadNow, strip: stripRect(), fresh: !shellSaid };
  const said = JSON.stringify(msg);
  if (said === shellSaid) return;
  shellSaid = said;
  shell.postMessage(msg);
}
window.glassHouseShell = (s) => {
  Object.assign(shellState, s || {});
  document.body.classList.toggle("wide", !!shellState.wide);
  if (shellState.aspect) document.documentElement.style.setProperty("--aspect", String(shellState.aspect));
  requestAnimationFrame(tellShell);
};
// while typing on the phone the strip folds away, so the conversation has the room
$("input").addEventListener("focus", () => {
  typingNow = true;
  document.body.classList.add("typing");
  tellShell();
});
$("input").addEventListener("blur", () => {
  typingNow = false;
  document.body.classList.remove("typing");
  requestAnimationFrame(tellShell);
});
new ResizeObserver(() => tellShell()).observe($("stripbox"));
const shellLater = new MutationObserver(() => requestAnimationFrame(tellShell));
shellLater.observe(document.body, { attributes: true, attributeFilter: ["class"] });
for (const id of ["sheet", "viewer", "livepanel"]) shellLater.observe($(id), { attributes: true, attributeFilter: ["hidden"] });
addEventListener("resize", () => tellShell());

// ---------------------------------------------------------------- sheets: model, what it was told
function sheet(title, html) {
  if (title !== "Settings") settings.open = false;
  $("sheettitle").textContent = title;
  $("sheetbody").innerHTML = html;
  $("sheet").hidden = false;
}
const closeSheet = () => {
  $("sheet").hidden = true;
  settings.open = false;
  settings.redraw = null;
};
$("sheetclose").onclick = closeSheet;
$("sheet").addEventListener("click", (e) => e.target.id === "sheet" && closeSheet());
document.addEventListener("keydown", (e) => e.key === "Escape" && !$("sheet").hidden && closeSheet());

async function loadTold() {
  told = await api("told").catch(() => null);
  render();
}

function openTold() {
  if (!told) return;
  const s = told.sections;
  const parts = Object.entries(s)
    .filter(([k]) => k !== "project_context" && k !== "skills")
    .map(([k, v]) => `<div class="sect"><h4>${esc(k)}</h4><pre>${esc(v)}</pre></div>`);
  const files = told.contextFiles.map((f) => `<div class="sect"><h4 title="${esc(f.path)}">${esc(shortPath(f.path))}</h4><pre>${esc(f.content)}</pre></div>`);
  const skills = told.skills.map((k) => `<div class="sect"><h4 title="${esc(k.location)}">skill ${esc(k.name)}</h4><pre>${esc(k.description)}\n\n${esc(shortPath(k.location))}</pre></div>`);
  sheet("What it was told", [...files, ...skills, ...parts].join("") || `<p class="empty">Nothing yet.</p>`);
}

// Settings: which job (the chat first), then a provider, then its models, then how much the chosen
// one reasons. Every tap applies at once (from the next run). Each job writes its line in his models
// file (Me/models.txt); the chat's choice also shows in the line under the chat on every page. "+"
// lists what can be added: a tap starts that provider's own sign-in, on this page.
let models = null;
const WORDS = { auto: "Auto", off: "Off", minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };
const JOB_WORDS = { chat: "Chat", screen: "Screen", nightly: "Nightly", wake: "Wake", watch: "Watch", chores: "Chores", "claude-code": "Claude Code", codex: "Codex", agy: "agy", judge: "Judge" };
const settings = { open: false, job: "chat", provider: null, typed: "", view: "models", redraw: null, jobs: null, prov: null, note: "" };

function modelLine(st) {
  const m = st?.model;
  if (!m) return "";
  const name = m.name || m.id;
  const level = st.thinkingLevel ? (WORDS[st.thinkingLevel] || st.thinkingLevel).toLowerCase() : "";
  // on Auto, the level the decision model picked for the latest run
  if (m.reasoning && st.choice?.thinking === "auto") return `${name} · auto${level ? `: ${level}` : ""}`;
  return m.reasoning && level ? `${name} · ${level}` : name;
}

const loadJobs = async () => {
  settings.jobs = await api("jobs");
  models = settings.jobs.lists.pi;
};

async function openSettings() {
  settings.open = true;
  settings.job = "chat";
  settings.view = "models";
  settings.provider = snap?.state?.model?.provider || null;
  settings.typed = "";
  settings.note = "";
  sheet("Settings", `<p class="empty">Loading…</p>`);
  try {
    await loadJobs();
  } catch (e) {
    return sheet("Settings", `<p class="empty">${esc(e.message)}</p>`);
  }
  if (!settings.open) return;
  $("sheetbody").innerHTML = `<label class="sopt"><span>Show tokens and spend</span><small>counts, costs, estimates and plan limits, everywhere; counted either way</small><input type="checkbox" id="sspend"${snap?.state?.showSpend ? " checked" : ""}></label><div class="seg jobs" id="sjob"></div><div id="sview"></div>`;
  $("sspend").onchange = async (e) => {
    try {
      tellSpend((await api("display", { showSpend: e.target.checked, from })).showSpend);
    } catch (err) {
      e.target.checked = !e.target.checked;
      fail(err);
    }
  };
  // a new snapshot (another page chose, pi restarted) redraws the list only, so typing is kept
  settings.redraw = () => settings.view === "models" && $("mlist") && drawList();
  drawSettings();
  centerCurrent();
  $("sheetbody").onclick = settingsTap;
  $("sheetbody").oninput = (e) => {
    if (e.target.id !== "msearch") return;
    settings.typed = e.target.value;
    drawList();
  };
}

// the chosen model in view inside its list, not 300 rows down (the jobs above stay where they are)
function centerCurrent() {
  const list = $("mlist");
  const cur = list?.querySelector(".cur");
  if (cur) list.scrollTop = cur.offsetTop - list.offsetTop - list.clientHeight / 2 + cur.clientHeight / 2;
}

// what a job uses now: the chat as pi has it, the others as the house last settled his file
function jobNow(job) {
  if (job === "chat") {
    const m = snap?.state?.model;
    // on Auto, pi's level is the one the decision model picked for the last run; the choice is Auto
    const auto = snap.state.choice?.thinking === "auto";
    return m ? { model: `${m.provider}/${m.id}`, thinking: auto ? "auto" : snap.state.thinkingLevel || null } : null;
  }
  if (job === "judge") return { model: settings.jobs.judge };
  return settings.jobs.jobs.find((j) => j.job === job)?.now || null;
}
const kindOf = (job) => (job === "judge" ? "judge" : settings.jobs.jobs.find((j) => j.job === job)?.kind || "pi");
const price = (m) => (m.cost && (m.cost.input || m.cost.output) ? `$${m.cost.input} / $${m.cost.output}` : m.cost ? "" : "");

function drawSettings() {
  if (!settings.jobs || !$("sjob")) return;
  const jobs = [...settings.jobs.jobs.map((j) => j.job), "judge"];
  $("sjob").innerHTML = jobs.map((j) => `<button data-job="${esc(j)}"${j === settings.job ? ' class="on"' : ""}>${esc(JOB_WORDS[j] || j)}</button>`).join("");
  if (settings.view === "add") return drawAdd();
  if (settings.view === "flow") return drawFlow();
  const kind = kindOf(settings.job);
  const now = jobNow(settings.job);
  if (kind === "judge") {
    $("sview").innerHTML = `<div class="mrow cur ro"><span>${esc(now?.model || "")}</span><small>set on your Mac</small></div>`;
    return;
  }
  const head = kind === "pi" ? `<div class="seg" id="sprov"></div>` : "";
  $("sview").innerHTML = `${head}<input class="search" id="msearch" placeholder="Search" autocomplete="off" value="${esc(settings.typed)}"><div id="mlist"></div><p class="snote" id="snote"${settings.note ? "" : " hidden"}>${esc(settings.note)}</p><div class="seg levels" id="slevels"></div>`;
  if (kind === "pi") {
    const providers = [...new Set(models.map((m) => m.provider))];
    const nowProv = now?.model?.split("/")[0];
    if (!providers.includes(settings.provider)) settings.provider = providers.includes(nowProv) ? nowProv : providers[0];
    $("sprov").innerHTML = providers.map((p) => `<button data-prov="${esc(p)}"${p === settings.provider ? ' class="on"' : ""}>${esc(p)}</button>`).join("") + `<button data-add="1" aria-label="Add a provider">+</button>`;
  }
  drawList();
}

function drawList() {
  const kind = kindOf(settings.job);
  const now = jobNow(settings.job);
  const words = settings.typed.toLowerCase().split(" ").filter(Boolean);
  const match = (m) => words.every((w) => `${m.id} ${m.name || ""}`.toLowerCase().includes(w));
  let rows;
  let current;
  if (kind === "pi") {
    const isCur = (m) => now && now.model === `${m.provider}/${m.id}`;
    rows = models.filter((m) => m.provider === settings.provider && match(m));
    $("mlist").innerHTML =
      rows.map((m) => `<button class="mrow${isCur(m) ? " cur" : ""}" data-pick="${esc(`${m.provider}/${m.id}`)}"><span>${esc(m.name || m.id)}</span><small>${esc(price(m))}</small></button>`).join("") || `<p class="empty">No match</p>`;
    current = models.find(isCur);
  } else {
    const list = settings.jobs.lists[kind] || [];
    rows = list.filter(match);
    $("mlist").innerHTML =
      rows.map((m) => `<button class="mrow${now?.model === m.id ? " cur" : ""}" data-pick="${esc(m.id)}"><span>${esc(m.id)}</span><small>${esc(m.name && m.name !== m.id ? m.name : "")}</small></button>`).join("") || `<p class="empty">No match</p>`;
  }
  // the levels pi takes for the chosen model; none for a model that does not reason
  // the chat may also be on Auto: the decision model picks each run's level among these (Me/decisions.md)
  const levels = kind === "pi" && current?.reasoning ? (settings.job === "chat" && current.levels.length > 1 ? ["auto", ...current.levels] : current.levels) : [];
  $("slevels").hidden = !levels.length;
  $("slevels").innerHTML = levels.map((l) => `<button data-level="${l}"${l === now?.thinking ? ' class="on"' : ""}>${esc(WORDS[l] || l)}</button>`).join("");
}

async function pickFor(job, model, thinking) {
  settings.note = "";
  try {
    if (job === "chat") {
      const slash = model.indexOf("/");
      const body = thinking ? { level: thinking } : { provider: model.slice(0, slash), id: model.slice(slash + 1) };
      const r = await api("model", body);
      // the house's snapshot follows on the stream; draw the answer now so the tap shows at once
      const rs = r.model.indexOf("/");
      const m = models.find((x) => x.provider === r.model.slice(0, rs) && x.id === r.model.slice(rs + 1));
      if (m) snap.state = { ...snap.state, model: { provider: m.provider, id: m.id, name: m.name, reasoning: m.reasoning } };
      snap.state = { ...snap.state, thinkingLevel: r.thinkingLevel, ...(thinking ? { choice: { ...snap.state.choice, thinking } } : {}) };
      $("model").textContent = modelLine(snap.state);
    } else {
      const r = await api("job", { job, model, ...(thinking ? { thinking } : {}) });
      if (r.problem) settings.note = r.problem;
    }
    await loadJobs();
  } catch (err) {
    settings.note = err.message;
  }
  drawSettings();
}

function settingsTap(e) {
  const j = e.target.closest("[data-job]");
  if (j) {
    settings.job = j.dataset.job;
    settings.view = "models";
    settings.typed = "";
    settings.note = "";
    settings.provider = null;
    drawSettings();
    return centerCurrent();
  }
  if (e.target.closest("[data-add]")) return openAdd();
  if (e.target.closest("[data-back]")) {
    settings.view = "models";
    settings.typed = "";
    return loadJobs().then(drawSettings, drawSettings);
  }
  const p = e.target.closest("[data-prov]");
  if (p) {
    settings.provider = p.dataset.prov;
    drawSettings();
    return centerCurrent();
  }
  const pick = e.target.closest("[data-pick]");
  if (pick) return pickFor(settings.job, pick.dataset.pick);
  const l = e.target.closest("[data-level]");
  if (l) {
    const now = jobNow(settings.job);
    return pickFor(settings.job, now?.model, l.dataset.level);
  }
  const way = e.target.closest("[data-way]");
  if (way) return startSignIn(way.dataset.provider, way.dataset.way, way.dataset.name);
  const opt = e.target.closest("[data-opt]");
  if (opt) return answerSignIn(opt.dataset.ask, opt.dataset.opt);
  if (e.target.closest("[data-send]")) {
    const f = $("sanswer");
    // an empty field is not an answer: pi's sign-in would end on it
    if (!f.value.trim()) return f.focus();
    return answerSignIn(f.dataset.ask, f.value);
  }
  const again = e.target.closest("[data-again]");
  if (again) return startSignIn(again.dataset.provider, again.dataset.type, again.dataset.name);
  if (e.target.closest("[data-stop]")) return api("signin/cancel", {}).then(drawFlow);
}

// ---- adding a provider
async function openAdd() {
  settings.view = "add";
  settings.typed = "";
  $("sview").innerHTML = `<p class="empty">Looking…</p>`;
  try {
    settings.prov = await api("providers?fresh=1");
  } catch (e) {
    $("sview").innerHTML = `<p class="empty">${esc(e.message)}</p>`;
    return;
  }
  drawSettings();
}

function drawAdd() {
  const words = settings.typed.toLowerCase().split(" ").filter(Boolean);
  const add = (settings.prov?.add || []).filter((p) => words.every((w) => `${p.id} ${p.name}`.toLowerCase().includes(w)));
  const row = (p) =>
    `<div class="prow"><div><span>${esc(p.name)}</span>${p.why || p.note ? `<small class="pwhy">${esc(p.why || p.note)}</small>` : ""}</div><div class="pways">${p.ways
      .map((w) => `<button data-way="${esc(w.type)}" data-provider="${esc(p.id)}" data-name="${esc(p.name)}">${esc(w.label)}</button>`)
      .join("")}</div></div>`;
  const ready = (settings.prov?.ready || []).map((p) => esc(p.name)).join(" · ");
  $("sview").innerHTML = `<div class="seg"><button data-back="1" aria-label="Back">‹</button></div><p class="snote">${ready}</p><input class="search" id="asearch" placeholder="Search" autocomplete="off" value="${esc(settings.typed)}"><div id="alist">${add.map(row).join("") || `<p class="empty">No match</p>`}</div>`;
  $("asearch").oninput = (e) => {
    settings.typed = e.target.value;
    const keep = e.target.selectionStart;
    drawAdd();
    $("asearch").focus();
    $("asearch").setSelectionRange(keep, keep);
  };
}

// ---- a sign-in, on this page: its link or code, its questions, how it ended
let flowTimer = null;
async function startSignIn(provider, type, name) {
  settings.view = "flow";
  try {
    await api("providers/add", { provider, type, name });
  } catch (e) {
    settings.note = e.message;
  }
  drawFlow();
}
async function answerSignIn(id, text) {
  await api("signin/answer", { id, text }).catch(() => {});
  drawFlow();
}
async function drawFlow() {
  clearTimeout(flowTimer);
  if (!settings.open || settings.view !== "flow") return;
  let st;
  try {
    st = (await api("signin")).flow;
  } catch (e) {
    st = { status: "failed", message: e.message };
  }
  if (!settings.open || settings.view !== "flow") return;
  const parts = [`<div class="seg"><button data-back="1" aria-label="Back">‹</button></div><h4 class="fname">${esc(st?.name || "")}</h4>`];
  if (st?.code) parts.push(`<p class="fcode">${esc(st.code.code)}</p><p><a href="${esc(st.code.url)}" target="_blank" rel="noopener">${esc(st.code.url)}</a></p>`);
  if (st?.link && !st.code) parts.push(`<p><a class="flink" href="${esc(st.link.url)}" target="_blank" rel="noopener">Open the sign-in page</a></p>${st.link.instructions ? `<p class="snote">${esc(st.link.instructions)}</p>` : ""}`);
  if (st?.ask) {
    const a = st.ask;
    parts.push(`<p>${esc(a.message)}</p>`);
    if (a.options) parts.push(`<div class="seg">${a.options.map((o) => `<button data-ask="${esc(a.id)}" data-opt="${esc(o.id)}">${esc(o.label)}</button>`).join("")}</div>`);
    else parts.push(`<div class="fask"><input class="search" id="sanswer" data-ask="${esc(a.id)}" type="${a.kind === "secret" ? "password" : "text"}" placeholder="${esc(a.placeholder || "")}" autocomplete="off" autocapitalize="off" spellcheck="false"><button data-send="1">${a.kind === "secret" ? "Save" : "Send"}</button></div>`);
  }
  for (const m of st?.progress || []) parts.push(`<p class="snote">${esc(m)}</p>`);
  if (st?.status === "working") parts.push(`<div class="seg"><button data-stop="1">Stop</button></div>`);
  if (st?.message) parts.push(`<p class="${st.status === "failed" ? "fbad" : "fgood"}">${esc(st.message)}</p>`);
  if (st?.status === "failed" && st.provider) parts.push(`<div class="seg"><button data-again="1" data-provider="${esc(st.provider)}" data-type="${esc(st.type)}" data-name="${esc(st.name)}">Try again</button></div>`);
  // keep what he is typing: redraw around the field only when the question changed
  const typing = $("sanswer");
  if (typing && st?.ask && typing.dataset.ask === st.ask.id) {
    flowTimer = setTimeout(drawFlow, 1500);
    return;
  }
  $("sview").innerHTML = parts.join("");
  if (st?.ask && !st.ask.options) $("sanswer")?.focus();
  if (st?.status === "working") flowTimer = setTimeout(drawFlow, 1500);
  else if (st?.status === "done") setTimeout(() => loadJobs().catch(() => {}), 8000);
}

$("model").onclick = openSettings;
$("settingsopen").onclick = openSettings;
// the Mac app's Settings… (Cmd-comma) calls this
window.glassHouseSettings = openSettings;

// A phone app put away and brought back may hold a stream that died quietly (iOS suspends it).
// Coming back after a while opens a fresh one, so the page gets a new snapshot: the live run as
// it is now, not as it was when the page was put away.
let hiddenAt = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (es.readyState !== EventSource.OPEN || Date.now() - hiddenAt > 5000) connect();
});

// ---------------------------------------------------------------- is he here? (SF-2)
// The page tells the house whether it is open and in front: on opening, on coming to the front or
// going away, and every 30 s while in front (the house counts a page as looking only while it keeps
// saying so). The Mac app says when it is the front app (glassHouseFront); a page in a browser or
// the phone goes by its own visibility and focus.
const device = /iPhone|iPad|iPod/.test(navigator.userAgent) ? "phone" : "mac";
let appFront = null; // set by the Mac app; null until it says
let lookingSent = null;
const lookingNow = () => document.visibilityState === "visible" && (appFront ?? (device === "phone" || document.hasFocus()));
function tellHere(again = false) {
  const looking = lookingNow();
  if (!again && looking === lookingSent) return;
  if (again && !looking) return;
  lookingSent = looking;
  fetch("/api/here", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ device, looking }), keepalive: true }).catch(() => (lookingSent = null));
}
window.glassHouseFront = (on) => {
  appFront = !!on;
  tellHere();
};
for (const ev of ["visibilitychange", "focus", "blur", "pageshow", "pagehide"]) window.addEventListener(ev, () => setTimeout(() => tellHere(), 50));
document.addEventListener("visibilitychange", () => setTimeout(() => tellHere(), 50));
setInterval(() => tellHere(true), 30000);
tellHere();

// A notice on the phone opens what it is about: a message in its mailbox (?mail=<id>), or a
// conversation (?open=<file>).
const opening = new URLSearchParams(location.search).get("open");
const mailing = new URLSearchParams(location.search).get("mail");
if (mailing) {
  history.replaceState(null, "", location.pathname);
  setTab("mail", mailing);
} else if (!opening && ["mail", "log", "watches", "team"].includes(sessionStorage.getItem("tab") || "")) {
  setTab(sessionStorage.getItem("tab"));
} else if (opening) {
  history.replaceState(null, "", location.pathname);
  fetch("/api/sessions/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: opening }) }).catch(() => {});
}

grow();
showKept();
connect();
tellShell();
