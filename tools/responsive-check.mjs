#!/usr/bin/env node
// How the chat page holds up with a real, long conversation (29 Nov, Anoop: "really buggy recently
// both on mac and iPhone; slow to load fully and not responsive to touch; get stuck in screens").
// A stand-in house serves the page and one saved snapshot, then streams a run into it; a browser
// loads the page and says how long until the conversation showed, how long the page was stuck, and
// how fast taps and typing were answered while the run streamed. The real house is not touched.
//   node tools/responsive-check.mjs <snapshot file> [--page dir] [--shape] [--phone] [--cpu 4] [--net] [--seconds 20]
// <snapshot file>: the start of a page's stream, saved (curl -N -m 10 http://127.0.0.1:4870/api/stream > f).
// --shape: send it as the house shapes a snapshot now (house/relay.mjs), not as it was saved.
// --page: the page folder to serve (another copy, to compare); --cpu: CPU slowed this many times;
// --net: a phone's network (40 ms each way, 30 Mbit/s down).
import { chromium } from "playwright-core";
import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { ROOT } from "../house/config.mjs";
import { Relay, innerFor, windowed } from "../house/relay.mjs";

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i < 0 ? dflt : args.splice(i, 2)[1];
};
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 && !!args.splice(i, 1);
};
const pageDir = resolve(opt("--page", join(ROOT, "page")));
const cpu = Number(opt("--cpu", "1"));
const seconds = Number(opt("--seconds", "20"));
const shape = flag("--shape");
const phone = flag("--phone");
const net = flag("--net");
const [file] = args;
if (!file) throw new Error("usage: node tools/responsive-check.mjs <snapshot file> [--page dir] [--shape] [--phone] [--cpu n] [--net]");

const saved = JSON.parse(readFileSync(file, "utf8").split("\n\n")[0].replace(/^data: /, ""));
let snap = saved;
if (shape) {
  // the run as the relay now keeps it, the history as the snapshot now carries it
  const relay = new Relay();
  relay.beginRun();
  for (const ev of saved.run?.events || []) relay.event(ev);
  const w = windowed(saved.history, saved.notes);
  const events = saved.run ? relay.run.events : [];
  snap = { ...saved, history: w.messages, from: w.from, notes: w.notes, run: saved.run ? { ...saved.run, events } : null, inner: innerFor(saved.inner, w.messages, events) };
}
const snapText = `data: ${JSON.stringify(snap)}\n\n`;

// ---------------------------------------------------------------- the stand-in house
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png" };
const send = (res, body, status = 200) => {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
};
// a run streaming as pi streams one: thinking, a tool call and its result, again and again
function streamRun(res) {
  let n = 0;
  const ev = (e) => res.write(`data: ${JSON.stringify({ kind: "pi", ev: e })}\n\n`);
  const words = "Looking at what the page did there, the next step is to read the file again and check the numbers. ".split(" ");
  const step = () => {
    const id = `bench-${n++}`;
    ev({ type: "message_start", message: { role: "assistant", content: [] } });
    ev({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    let k = 0;
    let thought = "";
    const t = setInterval(() => {
      const w = `${words[k++ % words.length]} `;
      thought += w;
      ev({ type: "message_update", usage: { input: 1000 + k, output: k }, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: w } });
      if (k < 150) return;
      clearInterval(t);
      const call = { type: "toolCall", id, name: "bash", arguments: { command: `echo step ${n}` } };
      ev({ type: "message_update", assistantMessageEvent: { type: "thinking_end", contentIndex: 0, content: thought } });
      ev({ type: "message_update", assistantMessageEvent: { type: "toolcall_start", contentIndex: 1, id, toolName: "bash" } });
      ev({ type: "message_update", assistantMessageEvent: { type: "toolcall_end", contentIndex: 1, toolCall: call } });
      ev({ type: "message_end", message: { role: "assistant", content: [{ type: "thinking", thinking: thought }, call], stopReason: "toolUse", timestamp: Date.now() } });
      ev({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: call.arguments });
      setTimeout(() => {
        const result = { content: [{ type: "text", text: `step ${n}\n`.repeat(40) }] };
        ev({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result, isError: false, durationMs: 300 });
        const m = { role: "toolResult", toolCallId: id, toolName: "bash", content: result.content, isError: false, timestamp: Date.now() };
        ev({ type: "message_start", message: m });
        ev({ type: "message_end", message: m });
        if (!res.destroyed) step();
      }, 300);
    }, 20);
    res.on("close", () => clearInterval(t));
  };
  // it was working when the snapshot was taken: its run carries on
  if (!snap.state?.streaming) ev({ type: "agent_start" });
  step();
}
const server = createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  const p = u.pathname;
  if (p === "/api/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    res.write(snapText);
    const beat = setInterval(() => res.write(`data: {"kind":"beat"}\n\n`), 15000);
    res.on("close", () => clearInterval(beat));
    return setTimeout(() => !res.destroyed && streamRun(res), 1500);
  }
  if (p === "/api/history") {
    // as the house answers it: the window before the one the page has
    const before = Number(u.searchParams.get("before"));
    const w = windowed(saved.history.slice(0, before), saved.notes);
    return send(res, { messages: w.messages, from: w.from, notes: w.notes, inner: innerFor(saved.inner, w.messages, []) });
  }
  if (p === "/api/full") {
    const e = u.searchParams.get("e");
    const call = u.searchParams.get("call");
    const m = saved.history.find((x) => (e && x.entryId === e) || (call && x.role === "toolResult" && x.toolCallId === call));
    const inner = u.searchParams.get("inner") && saved.inner.find((r) => r.id === u.searchParams.get("inner"));
    return send(res, m ? { message: m } : inner ? { inner } : { error: "not found" }, m || inner ? 200 : 404);
  }
  if (p === "/api/list") return send(res, { items: [], unread: 0 });
  if (p === "/api/sessions") return send(res, []);
  if (p.startsWith("/api/")) return send(res, {});
  const rel = p === "/" ? "index.html" : p.slice(1);
  const f = normalize(join(pageDir, rel));
  if (!f.startsWith(pageDir + "/") || !existsSync(f) || !statSync(f).isFile()) return send(res, { error: "not found" }, 404);
  res.writeHead(200, { "Content-Type": TYPES[extname(f)] || "application/octet-stream", "Cache-Control": "no-store" });
  createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

// ---------------------------------------------------------------- the browser
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const ctx = await browser.newContext(
  phone
    ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" }
    : { viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 },
);
await ctx.addInitScript(() => {
  const m = (window.__m = { long: [], inputs: [], firstMsg: null, snapDone: null, snapBytes: 0 });
  new PerformanceObserver((l) => l.getEntries().forEach((e) => m.long.push({ at: Math.round(e.startTime), ms: Math.round(e.duration) }))).observe({ type: "longtask", buffered: true });
  const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, (e) => frame().then(() => m.inputs.push({ type, ms: Math.round(performance.now() - e.timeStamp) })), { capture: true });
  const Real = window.EventSource;
  window.EventSource = function (url) {
    const es = new Real(url);
    es.addEventListener("message", (e) => {
      if (m.snapDone || !e.data.includes('"kind":"snapshot"')) return;
      m.firstMsg = Math.round(performance.now());
      m.snapBytes = e.data.length;
      // after the page's own handler has run, and the frame it drew
      frame().then(() => (m.snapDone = Math.round(performance.now())));
    });
    return es;
  };
  Object.assign(window.EventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
});
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const cdp = await ctx.newCDPSession(page);
if (cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
if (net) {
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: (30e6 / 8) | 0, uploadThroughput: (10e6 / 8) | 0 });
}
const t0 = Date.now();
await page.goto(base + "/");
await page.waitForFunction(() => window.__m.snapDone, null, { timeout: 180000, polling: 100 });
await page.waitForTimeout(1500);
const load = await page.evaluate(() => {
  const m = window.__m;
  const until = m.snapDone + 1500;
  const during = m.long.filter((l) => l.at <= until);
  return {
    snapshotBytes: m.snapBytes,
    snapshotArrivedMs: m.firstMsg,
    shownMs: m.snapDone,
    stuckMs: during.reduce((t, l) => t + l.ms, 0),
    longestMs: Math.max(0, ...during.map((l) => l.ms)),
    blocks: document.getElementById("hist").children.length,
    domNodes: document.getElementsByTagName("*").length,
    histHtml: document.getElementById("hist").innerHTML.length,
  };
});
// while the run streams: taps on the view switch and letters typed, one every 600 ms
const tabs = phone ? "#tabs" : "#switch";
const markAt = await page.evaluate(() => performance.now());
await page.evaluate(() => (window.__m.inputs = []));
const end = Date.now() + seconds * 1000;
let i = 0;
while (Date.now() < end) {
  const t = ["log", "chat", "mail", "chat"][i % 4];
  if (i % 2 === 0) await page.click(`${tabs} [data-tab="${t}"]`, { timeout: 30000 }).catch(() => {});
  else {
    await page.click(`${tabs} [data-tab="chat"]`, { timeout: 30000 }).catch(() => {});
    await page.focus("#input").catch(() => {});
    await page.keyboard.type("ab", { delay: 30 });
  }
  i++;
  await page.waitForTimeout(600);
}
// a fold opened by hand (its steps drawn now)
await page.click(`${tabs} [data-tab="chat"]`).catch(() => {});
const fold = await page.evaluate(async () => {
  const s = [...document.querySelectorAll("#hist details.group > summary")].at(-2);
  if (!s) return null;
  const key = s.closest("details").dataset.key;
  const t = performance.now();
  s.click();
  // the fold drawn open (the page may draw it again, as a new element)
  const shown = () => document.querySelector(`#hist details.group[data-key="${CSS.escape(key)}"][open] .inside :is(.step, .think)`);
  while (!shown() && performance.now() - t < 3000) await new Promise((r) => requestAnimationFrame(r));
  return { ms: Math.round(performance.now() - t), shown: !!shown() };
});
const live = await page.evaluate((from) => {
  const m = window.__m;
  const lt = m.long.filter((l) => l.at > from);
  const ms = m.inputs.map((x) => x.ms).sort((a, b) => a - b);
  const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))] ?? null;
  return {
    inputs: ms.length,
    inputMedianMs: q(0.5),
    input90Ms: q(0.9),
    inputWorstMs: ms.at(-1) ?? null,
    stuckShare: +(lt.reduce((t, l) => t + l.ms, 0) / (performance.now() - from)).toFixed(3),
    longestMs: Math.max(0, ...lt.map((l) => l.ms)),
    kept: (localStorage.getItem("glasshouse.last.v1") || "").length,
  };
}, markAt);
console.log(JSON.stringify({ page: pageDir, shape, phone, cpu, net, load, live, fold, errors: errors.slice(0, 5), wallMs: Date.now() - t0 }, null, 2));
await browser.close();
server.close();
process.exit(0);
