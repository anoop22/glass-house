// The mic heard as he speaks (27 Nov), checked without a person, without the live mic and without
// sending anything: a headless page on the keeper's relay (the Mac app's path), sound muted, the mic
// refused and counted, a recorded clip put in its place (glassHouseVoice.useFile), and the message the
// page would send caught before it reaches the house. Records when words show in the message box against
// the clip's own time, how long the final words take after the tap off, and how near they are to the
// clip's script.
//   node tools/mic-live-check.mjs <clip.wav> [...more]   (clips and their .txt in test/voice/)
// GLASS_HOUSE_CHROMIUM names a browser when Playwright's own isn't downloaded.
import { chromium } from "playwright-core";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { wer } from "../test/voice-words.mjs";

const clips = join(dirname(fileURLToPath(import.meta.url)), "../test/voice");
const names = process.argv.slice(2);
if (!names.length) throw new Error("usage: mic-live-check.mjs <clip.wav> [...]");
const browser = await chromium.launch({ executablePath: process.env.GLASS_HOUSE_CHROMIUM || undefined, args: ["--mute-audio", "--autoplay-policy=no-user-gesture-required"] });
const context = await browser.newContext({ viewport: { width: 440, height: 860 } });
await context.addInitScript(() => {
  window.__micTries = 0;
  navigator.mediaDevices.getUserMedia = async () => {
    window.__micTries++;
    throw new Error("the live mic is not used in tests");
  };
});
await context.route("**/test-clips/*", (route) => route.fulfill({ status: 200, contentType: "audio/wav", body: readFileSync(join(clips, route.request().url().split("/").pop())) }));
// the message the mic would send: caught here, never reaching the house
const sent = [];
await context.route("**/api/prompt", (route) => {
  sent.push({ at: Date.now(), text: JSON.parse(route.request().postData() || "{}").text });
  route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ started: true }) });
});
const page = await context.newPage();
await page.goto("http://127.0.0.1:4872/");
await page.locator("#model:not(:empty)").waitFor();
const rows = [];
for (const name of names) {
  const want = readFileSync(join(clips, name.replace(/\.wav$/, ".txt")), "utf8").trim();
  const seconds = await page.evaluate(async (u) => {
    const ctx = new AudioContext();
    const b = await ctx.decodeAudioData(await (await fetch(u)).arrayBuffer());
    ctx.close();
    return b.duration;
  }, `/test-clips/${name}`);
  await page.evaluate((u) => window.glassHouseVoice.useFile(u), `/test-clips/${name}`);
  const before = sent.length;
  const t0 = Date.now();
  await page.locator("#mic").click();
  // the words in the box while the clip plays, every 100 ms
  const seen = [];
  while (Date.now() - t0 < seconds * 1000 + 300) {
    const v = await page.locator("#input").inputValue();
    if (v && v !== seen.at(-1)?.text) seen.push({ at: (Date.now() - t0) / 1000, text: v });
    await page.waitForTimeout(100);
  }
  const off = Date.now();
  await page.locator("#mic").click();
  while (sent.length === before && Date.now() - off < 30000) await page.waitForTimeout(25);
  const got = sent[before]?.text || "";
  rows.push({
    clip: name,
    clip_s: Math.round(seconds * 10) / 10,
    first_words_at_s: seen[0]?.at ?? null,
    updates_while_speaking: seen.length,
    final_after_tap_off_ms: sent[before] ? sent[before].at - off : null,
    word_error_rate: Math.round(wer(want, got) * 1000) / 10,
    heard: got,
    want,
    growth: seen.slice(0, 6).map((s) => `${s.at.toFixed(1)}s ${s.text.slice(-40)}`),
  });
  await page.waitForTimeout(800);
}
console.log(JSON.stringify({ micOpened: await page.evaluate(() => window.__micTries), rows }, null, 2));
await browser.close();
