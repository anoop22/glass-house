#!/usr/bin/env node
// Pictures of its computer's screen, taken from outside it: a headless browser opens the keeper's
// own screen page (noVNC, the viewer the window uses) and saves what the canvas shows.
// `screencapture` over SSH inside the VM cannot see the display, and evidence should not come
// from the program being checked. (A hand-made VNC client is not an option: lume 0.5.3 crashes on
// a client that asks only for raw pictures; see docs/evidence/stage-3/lume-crash.md.)
//
//   node tools/screen-shot.mjs out.png
//       one picture
//   node tools/screen-shot.mjs --events DIR [--seconds N]
//       stays connected and listens to the house's stream through the keeper; takes a picture
//       0.6 s into each kind of moment (thinking, writing, tools, the reply settling, rest; writing
//       0.3 s in, as replies are often written in about a second) and
//       logs every event with its time to DIR/events.log
//   node tools/screen-shot.mjs --every SECONDS DIR [--seconds N]
//       a picture every SECONDS for N seconds, and how much each differs from the one before
//       (DIR/series.log: time, file, changed pixels in percent), to measure how long it sits still
import { chromium } from "playwright-core";
import { mkdirSync, appendFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEEPER = process.env.GLASS_HOUSE_KEEPER || "http://127.0.0.1:4871";
const RELAY = process.env.GLASS_HOUSE_RELAY || "http://127.0.0.1:4872";

function chromiumPath() {
  const cache = join(homedir(), "Library/Caches/ms-playwright");
  const d = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
  return join(cache, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
}

async function openScreen() {
  const browser = await chromium.launch({ executablePath: chromiumPath(), headless: true });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  await page.goto(`${KEEPER}/screen/`);
  await page.waitForFunction(() => window.rfb && window.rfb._rfbConnectionState === "connected", null, { timeout: 30000 });
  await page.waitForTimeout(1500); // first full picture
  return { browser, page };
}

// The canvas at the VM's own size, not scaled to the page.
async function grab(page, file) {
  const url = await page.evaluate(() => document.querySelector("#screen canvas").toDataURL("image/png"));
  const { writeFileSync } = await import("node:fs");
  writeFileSync(file, Buffer.from(url.split(",")[1], "base64"));
  return new Date().toISOString();
}

const args = process.argv.slice(2);
if (args[0] === "--every") {
  const every = Number(args[1]) * 1000;
  const dir = args[2];
  const seconds = Number(args.includes("--seconds") ? args[args.indexOf("--seconds") + 1] : 120);
  mkdirSync(dir, { recursive: true });
  const { browser, page } = await openScreen();
  const end = Date.now() + seconds * 1000;
  let n = 0;
  while (Date.now() < end) {
    const t0 = Date.now();
    // the changed share of pixels against the last picture, measured in the page from the canvas
    const r = await page.evaluate(() => {
      const c = document.querySelector("#screen canvas");
      const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
      const prev = window.__prev;
      let diff = 0;
      if (prev) for (let i = 0; i < d.length; i += 16) if (Math.abs(d[i] - prev[i]) + Math.abs(d[i + 1] - prev[i + 1]) + Math.abs(d[i + 2] - prev[i + 2]) > 24) diff++;
      window.__prev = d;
      return { png: c.toDataURL("image/png"), changed: prev ? (diff / (d.length / 16)) * 100 : 100 };
    });
    const f = join(dir, `${String(++n).padStart(4, "0")}.png`);
    const { writeFileSync } = await import("node:fs");
    writeFileSync(f, Buffer.from(r.png.split(",")[1], "base64"));
    appendFileSync(join(dir, "series.log"), `${new Date().toISOString()} ${f.split("/").pop()} ${r.changed.toFixed(3)}\n`);
    await new Promise((ok) => setTimeout(ok, Math.max(0, every - (Date.now() - t0))));
  }
  await browser.close();
  process.exit(0);
}
if (args[0] !== "--events") {
  if (!args[0]) {
    console.error("usage: screen-shot.mjs out.png | --events DIR [--seconds N]");
    process.exit(2);
  }
  const { browser, page } = await openScreen();
  console.log(`${args[0]} ${await grab(page, args[0])}`);
  await browser.close();
  process.exit(0);
}

const dir = args[1];
const seconds = Number(args[args.indexOf("--seconds") + 1] || 120);
mkdirSync(dir, { recursive: true });
const log = (line) => appendFileSync(join(dir, "events.log"), `${new Date().toISOString()} ${line}\n`);
const { browser, page } = await openScreen();
log(`screen connected; listening for ${seconds} s`);

// what kind of moment an event starts (null: not a new moment)
const moment = (ev) =>
  ev.type === "message_update"
    ? { thinking_delta: "thinking", text_start: "writing" }[ev.assistantMessageEvent?.type] ?? null
    : ev.type === "agent_start" ? "thinking"
    : ev.type === "tool_execution_start" ? "tools"
    : ev.type === "agent_settled" || ev.type === "agent_end" ? "settled" : null;

let n = 0;
let last = null;
const shoot = (name, delay) =>
  setTimeout(async () => {
    const f = join(dir, `${String(++n).padStart(2, "0")}-${name}.png`);
    log(`picture ${f} at ${await grab(page, f)}`);
  }, delay);

const res = await fetch(`${RELAY}/api/stream`);
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = "";
const end = Date.now() + seconds * 1000;
let restTimer = null;
let pending = null;
while (Date.now() < end) {
  // one read at a time: a read left behind by the timeout would swallow what it receives
  pending ??= reader.read();
  const r = await Promise.race([pending, new Promise((ok) => setTimeout(() => ok({ wait: true }), 1000))]);
  if (r.wait) continue;
  pending = null;
  if (r.done) break;
  buf += dec.decode(r.value, { stream: true });
  let i;
  while ((i = buf.indexOf("\n\n")) >= 0) {
    const chunk = buf.slice(0, i);
    buf = buf.slice(i + 2);
    if (!chunk.startsWith("data: ")) continue;
    const msg = JSON.parse(chunk.slice(6));
    if (msg.kind !== "pi") continue;
    const ev = msg.ev;
    const sub = ev.assistantMessageEvent?.type;
    if (!/_delta$/.test(sub || "")) log(`event ${ev.type}${sub ? " " + sub : ""}${ev.toolName ? " " + ev.toolName : ""}`);
    const m = moment(ev);
    if (m && m !== last) {
      last = m;
      shoot(m, m === "writing" ? 300 : 600);  // a reply is often written in about a second
      clearTimeout(restTimer);
      if (m === "settled") restTimer = setTimeout(() => shoot("rest", 0), 8000);
    }
  }
}
reader.cancel().catch(() => {});
await new Promise((ok) => setTimeout(ok, 9000));
await browser.close();
process.exit(0);
