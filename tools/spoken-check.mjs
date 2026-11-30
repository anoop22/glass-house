#!/usr/bin/env node
// SF-9: is a run it starts itself spoken when the speaker is on, and not when it is off? Two muted
// Mac-sized pages that say they are not in front (so they are not Anoop arriving): one with the
// speaker on, one with it off. A note dropped in the Inbox makes it wake and speak. Afterwards each
// page's spoken audio (the page's own trace) is kept as WAV files and heard back through /voice/hear;
// nothing is played aloud.
//   node tools/spoken-check.mjs <out dir>
import { chromium } from "playwright-core";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { wer } from "../test/voice-words.mjs";
import { speakable } from "../page/voice-text.js";

const out = process.argv[2];
mkdirSync(out, { recursive: true });
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });

async function open(speakerOn) {
  const ctx = await browser.newContext({ viewport: { width: 560, height: 900 } });
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    let f;
    Object.defineProperty(window, "glassHouseFront", { configurable: true, get: () => f, set: (fn) => ((f = fn), fn(false)) });
  });
  await page.addInitScript((on) => localStorage.setItem("glasshouse.speaker", "off"));
  await page.goto("http://127.0.0.1:4872/");
  await page.waitForTimeout(2500);
  // a tap on the speaker turns it on (and lets the page play sound), as Anoop's tap would
  if (speakerOn) await page.click("#speaker");
  return page;
}
const on = await open(true);
const off = await open(false);
console.log("speaker:", await on.getAttribute("#speaker", "aria-pressed"), "/", await off.getAttribute("#speaker", "aria-pressed"));

const name = process.env.NAME || `speak-check-${Date.now()}.md`;
writeFileSync(join(homedir(), "Glass House/Inbox", name), process.env.NOTE || "# For the speaker check\n\nClaude, building Stage 11, dropped this so you wake and say one short sentence about it. Nothing else to do.\n");
console.log("dropped", name);

// wait for its own run to start and settle with an answer
const lastReply = () => on.evaluate(() => [...document.querySelectorAll(".reply")].at(-1)?.innerText || "");
const woke = () => on.evaluate((n) => [...document.querySelectorAll(".woke summary")].some((s) => s.textContent.includes(n)), name);
for (let i = 0; i < 150 && !(await woke()); i++) await on.waitForTimeout(1000);
if (!(await woke())) {
  console.log("no run of its own came (it may have chosen to rest: see the Diary); nothing to check");
  await browser.close();
  process.exit(2);
}
await on.waitForTimeout(3000);
for (let i = 0; i < 240 && !(await on.locator("#stop").isHidden()); i++) await on.waitForTimeout(1000);
const reply = await lastReply();
// let the speech finish
for (let i = 0; i < 120 && (await on.evaluate(() => document.getElementById("speaker").classList.contains("speaking"))); i++) await on.waitForTimeout(1000);
await on.waitForTimeout(1500);

const spoken = async (p) =>
  p.evaluate(() =>
    window.glassHouseVoice.trace.spoken.map((s) => {
      const b = new Uint8Array(s.wav);
      let bin = "";
      for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      return { line: s.line, seconds: s.seconds, wav: btoa(bin) };
    }),
  );
const said = await spoken(on);
const silent = await spoken(off);
await on.screenshot({ path: join(out, "speaker-on-page.png") });
console.log(`reply: ${reply}`);
console.log(`speaker on: ${said.length} sentences spoken; speaker off: ${silent.length}`);
let heardAll = [];
for (const [i, s] of said.entries()) {
  const wav = Buffer.from(s.wav, "base64");
  const f = join(out, `spoken-${i + 1}.wav`);
  writeFileSync(f, wav);
  const heard = (await (await fetch("http://127.0.0.1:4872/voice/hear", { method: "POST", body: wav, headers: { "X-Glass-House-Source": `file:${f}` } })).json()).text;
  heardAll.push(heard);
  console.log(JSON.stringify({ file: f, seconds: s.seconds, line: s.line, heard, wer: Math.round(wer(s.line, heard) * 1000) / 1000 }));
}
const whole = wer(speakable(reply), heardAll.join(" "));
console.log(`the whole reply against what was heard: word error ${Math.round(whole * 1000) / 1000}`);
await browser.close();
process.exitCode = said.length && !silent.length && whole <= 0.2 ? 0 : 1;
