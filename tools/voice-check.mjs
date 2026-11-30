// Talking, checked without a person and without the live mic (VO-3, VO-5, VO-6).
//
// A headless browser opens the chat page the way an app does (the Mac's relay 4872, or the
// phone's tokened door 4873 with --phone), with sound muted (--mute-audio) and the microphone
// permission not granted, and getUserMedia replaced by a counter that refuses: if anything tried
// to open the mic, the count says so. A recorded clip is put in the mic's place
// (glassHouseVoice.useFile), and the mic button is tapped on and, after the clip, off, as a person
// would. Then:
//   1. speaker off: the clip is sent as one message, a reply comes, nothing is spoken;
//   2. speaker on: a second clip, its reply is spoken; each spoken sentence's audio is kept and
//      heard back by Parakeet, and compared with the written reply.
// Writes pictures, the spoken audio and log.json to <out dir>; the session file is read by the
// caller from its computer.
//   node tools/voice-check.mjs <out dir> [--phone]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { vmConfig } from "../vm/lume.mjs";
import { speakable } from "../page/voice-text.js";
import { wer } from "../test/voice-words.mjs";

const [out, flag] = process.argv.slice(2);
if (!out) throw new Error("usage: voice-check.mjs <out dir> [--phone]");
mkdirSync(out, { recursive: true });
const phone = flag === "--phone";
const cfg = vmConfig();
const base = phone ? `http://127.0.0.1:${cfg.doorPort}` : `http://127.0.0.1:${cfg.relayPort}`;
const clips = new URL("../test/voice/", import.meta.url).pathname;
const log = { started: new Date().toISOString(), page: base, mute: true, micPermission: "not granted", steps: [] };
const step = (what, more = {}) => {
  log.steps.push({ at: new Date().toISOString(), what, ...more });
  console.log(what, Object.keys(more).length ? JSON.stringify(more) : "");
};

const browser = await chromium.launch({ args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext(
  phone
    ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true, permissions: [] }
    : { viewport: { width: 460, height: 860 }, deviceScaleFactor: 2, permissions: [] },
);
if (phone) {
  const token = readFileSync(cfg.tokenFile, "utf8").trim();
  await context.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
// The live mic cannot be opened from here: every try is counted and refused.
await context.addInitScript(() => {
  window.__micTries = 0;
  if (navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async () => {
      window.__micTries++;
      throw new Error("the live mic is not used in tests");
    };
  }
});
// The recorded clips, served to the page at /test-clips/ by the browser itself.
await context.route("**/test-clips/*", (route) => {
  const name = decodeURIComponent(new URL(route.request().url()).pathname.split("/").pop());
  route.fulfill({ status: 200, contentType: "audio/wav", body: readFileSync(join(clips, name)) });
});
const speakCalls = [];
context.on("request", (r) => r.url().includes("/voice/speak") && speakCalls.push(new Date().toISOString()));

const page = await context.newPage();
await page.goto(base + "/");
await page.locator("#model:not(:empty)").waitFor();
step("page open", { model: await page.locator("#model").innerText() });
const tap = (sel) => (phone ? page.locator(sel).tap() : page.locator(sel).click());

// a fresh conversation, so the session file shows exactly what was sent
await tap("#new");
await page.waitForFunction(() => !document.querySelector("#hist .me"));
const sessionFile = async () => (await (await fetch(`${base}/api/sessions`, { headers: phone ? { Authorization: `Bearer ${readFileSync(cfg.tokenFile, "utf8").trim()}` } : {} })).json()).find((s) => s.current)?.file;

async function speakerTo(on) {
  const now = (await page.locator("#speaker").getAttribute("aria-pressed")) === "true";
  if (now !== on) await tap("#speaker");
  step(`speaker ${on ? "on" : "off"}`, { pressed: await page.locator("#speaker").getAttribute("aria-pressed") });
}

async function talk(clip, tag) {
  const said = readFileSync(join(clips, clip.replace(/\.wav$/, ".txt")), "utf8").trim();
  const length = Number(readFileSync(join(clips, clip)).length - 44) / 2 / 16000;
  const before = await page.locator("#hist .me, #live .me").count();
  await page.evaluate((u) => window.glassHouseVoice.useFile(u), `/test-clips/${clip}`);
  await tap("#mic");
  step(`${tag}: mic on, ${clip} in its place`, { said, seconds: Math.round(length * 10) / 10 });
  await page.waitForTimeout(Math.min(2600, length * 600));
  await page.screenshot({ path: join(out, `${tag}-1-speaking.png`) });
  step(`${tag}: while speaking`, { faint: await page.locator("#input").inputValue(), glowing: await page.locator("#mic").getAttribute("aria-pressed") });
  await page.waitForTimeout(length * 1000 - Math.min(2600, length * 600) + 900);
  await tap("#mic");
  step(`${tag}: mic off`);
  await page.waitForFunction((n) => document.querySelectorAll("#hist .me, #live .me").length > n, before, { timeout: 30000 });
  const sent = await page.locator("#hist .me, #live .me").last().innerText();
  step(`${tag}: sent as one message`, { sent, wer: Math.round(wer(said, sent) * 1000) / 1000 });
  // the reply, settled
  await page.waitForFunction(() => document.querySelector("#stop")?.hidden, null, { timeout: 120000 });
  await page.waitForTimeout(1500);
  const reply = await page.locator("#hist .reply, #live .reply").last().innerText();
  step(`${tag}: reply written`, { reply });
  return { said, sent, reply };
}

await speakerTo(false);
const spokenBefore = await page.evaluate(() => window.glassHouseVoice.trace.spoken.length);
const callsBefore = speakCalls.length;
const one = await talk("ask.wav", "a-speaker-off");
await page.waitForTimeout(4000);
await page.screenshot({ path: join(out, "a-speaker-off-2-reply.png") });
step("speaker off: spoken for that reply", { sentences: (await page.evaluate(() => window.glassHouseVoice.trace.spoken.length)) - spokenBefore, speakRequests: speakCalls.length - callsBefore });

await speakerTo(true);
const two = await talk("ask-2.wav", "b-speaker-on");
await page.waitForFunction(() => window.glassHouseVoice.trace.spoken.length > 0, null, { timeout: 60000 });
await page.screenshot({ path: join(out, "b-speaker-on-2-speaking.png") });
step("speaker on: speaking", { pulsing: await page.locator("#speaker").evaluate((e) => e.classList.contains("speaking")) });
await page.waitForFunction(() => !document.querySelector("#speaker").classList.contains("speaking"), null, { timeout: 120000 });
const spoken = await page.evaluate(() => window.glassHouseVoice.trace.spoken.map((s) => ({ line: s.line, seconds: s.seconds, startedAt: s.startedAt, wav: (() => {
  const b = new Uint8Array(s.wav);
  let t = "";
  for (let i = 0; i < b.length; i += 0x8000) t += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(t);
})() })));
let heardAll = [];
for (const [i, s] of spoken.entries()) {
  const file = join(out, `b-spoken-${i + 1}.wav`);
  const bytes = Buffer.from(s.wav, "base64");
  writeFileSync(file, bytes);
  const heard = (await (await fetch(`http://127.0.0.1:${cfg.relayPort}/voice/hear`, { method: "POST", body: bytes, headers: { "X-Glass-House-Source": `file:${file}` } })).json()).text;
  heardAll.push(heard);
  step(`spoken sentence ${i + 1}`, { file, seconds: s.seconds, line: s.line, heard, wer: Math.round(wer(s.line, heard) * 1000) / 1000 });
}
const whole = wer(speakable(two.reply), heardAll.join(" "));
step("speaker on: written reply vs what was heard from its audio", { written: speakable(two.reply), heard: heardAll.join(" "), wer: Math.round(whole * 1000) / 1000 });

const trace = await page.evaluate(() => ({ micOpened: window.glassHouseVoice.trace.micOpened, micTries: window.__micTries, fed: window.glassHouseVoice.trace.fed, heard: window.glassHouseVoice.trace.heard }));
log.session = await sessionFile();
log.trace = trace;
log.result = {
  micOpened: trace.micOpened,
  micTries: trace.micTries,
  recordedFilesUsed: trace.fed,
  speakerOffSpoke: log.steps.find((s) => s.what.startsWith("speaker off: spoken"))?.sentences,
  speakerOnSentences: spoken.length,
  spokenWer: Math.round(whole * 1000) / 1000,
};
step("done", log.result);
writeFileSync(join(out, "log.json"), JSON.stringify(log, null, 1));
await browser.close();
const ok = trace.micOpened === 0 && trace.micTries === 0 && trace.fed.length === 2 && log.result.speakerOffSpoke === 0 && spoken.length > 0 && whole <= 0.2;
process.exitCode = ok ? 0 : 1;
