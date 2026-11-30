#!/usr/bin/env node
// Voice mode spoken as it is made (28 Nov). A muted headless page on the keeper's relay speaks the
// same reply twice through the page's own Speaker: streamed, and whole (the way before, by asking
// without "stream"). For each sentence it reports how long from asking to the first sound, and how
// long the line was scheduled to play against how much audio it had (more means a gap waiting for
// a piece). The audio the page kept (its trace) is heard back by the gateway's Parakeet and
// compared with the words. Nothing is played aloud, and no run of Glass House is started.
//   node tools/voice-stream-check.mjs <out dir>
import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { wer } from "../test/voice-words.mjs";
import { speakable, sentences } from "../page/voice-text.js";

const out = process.argv[2];
if (!out) throw new Error("usage: voice-stream-check.mjs <out dir>");
mkdirSync(out, { recursive: true });
const REPLY = process.env.REPLY ||
  "Done. I checked the backup and both copies match. The speed climb finished at six, and the best run was eleven percent faster than yesterday. Do you want me to write it up for the morning, or leave it until you are back?";
const GATEWAY = process.env.GLASS_HOUSE_GATEWAY || "http://127.0.0.1:8800";
const KEY = readFileSync(process.env.GLASS_HOUSE_GATEWAY_KEY || join(homedir(), ".inference-gateway/keys/glass-house.key"), "utf8").trim();

const cache = join(homedir(), "Library/Caches/ms-playwright");
const exe = readdirSync(cache)
  .sort()
  .reverse()
  .map((d) =>
    d.startsWith("chromium_headless_shell-")
      ? join(cache, d, "chrome-headless-shell-mac-arm64/chrome-headless-shell")
      : join(cache, d, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing"),
  )
  .find(existsSync);
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const page = await (await browser.newContext({ viewport: { width: 560, height: 900 } })).newPage();
await page.goto("http://127.0.0.1:4872/");
await page.waitForTimeout(2000);

async function speak(streamed) {
  return page.evaluate(
    async ({ reply, streamed }) => {
      const { Speaker, trace } = await import("/voice.js");
      const real = window.fetch;
      if (!streamed) window.fetch = (url, opts) => real(url, { ...opts, body: JSON.stringify({ ...JSON.parse(opts.body), stream: false }) });
      const from = trace.spoken.length;
      const s = new Speaker({});
      s.unlock();
      const asked = Date.now();
      s.say(reply);
      const lines = s.queue.length + (s.playing ? 1 : 0);
      for (let i = 0; i < 600 && !(trace.spoken.length - from >= lines && trace.spoken.slice(from).every((e) => e.wav)); i++) await new Promise((r) => setTimeout(r, 100));
      window.fetch = real;
      return trace.spoken.slice(from).map((e) => {
        const b = new Uint8Array(e.wav);
        let bin = "";
        for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
        return { line: e.line, firstSoundMs: e.startedAt - e.queuedAt, sinceAskedMs: e.startedAt - asked, playedS: e.seconds, wav: btoa(bin) };
      });
    },
    { reply: REPLY, streamed },
  );
}

async function hear(wav) {
  const form = new FormData();
  form.append("model", "parakeet");
  form.append("file", new Blob([wav], { type: "audio/wav" }), "line.wav");
  const r = await fetch(`${GATEWAY}/v1/audio/transcriptions`, { method: "POST", headers: { Authorization: `Bearer ${KEY}` }, body: form });
  return (await r.json()).text;
}

let worst = 0;
const expected = sentences(speakable(REPLY)).length;
let complete = true;
for (const streamed of [true, false, true]) {
  const said = await speak(streamed);
  if (said.length !== expected) complete = false;
  for (const [i, s] of said.entries()) {
    const wav = Buffer.from(s.wav, "base64");
    const audioS = (wav.length - 44) / 2 / wav.readUInt32LE(24);
    const file = join(out, `${streamed ? "streamed" : "whole"}-${i + 1}.wav`);
    writeFileSync(file, wav);
    const heard = await hear(wav);
    const w = wer(s.line, heard);
    worst = Math.max(worst, w);
    console.log(
      JSON.stringify({ streamed, line: i + 1, firstSoundMs: s.firstSoundMs, sinceAskedMs: s.sinceAskedMs, playedS: s.playedS, audioS: Math.round(audioS * 100) / 100, wer: Math.round(w * 1000) / 1000, heard }),
    );
  }
}
await browser.close();
console.log(complete ? `every sentence spoken; worst word error ${worst}` : "some sentences were not spoken");
process.exitCode = complete && worst <= 0.15 ? 0 : 1;
