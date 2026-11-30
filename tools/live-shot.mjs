#!/usr/bin/env node
// Pictures of the live view page as a browser draws it, through the keeper's relay (the Mac) or
// the phone's door, with a fresh browser each time (no cache, no storage):
//   node tools/live-shot.mjs out.png [wall|full|phone] [--door]
// With --door it goes through the phone's tokened door (127.0.0.1:4873), sending the token as the
// phone does (a cookie); the token is read from its file and never printed. Also prints the
// text the page shows, so it can be set beside the files on disk.
import { chromium } from "playwright-core";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [out, mode = "full", ...rest] = process.argv.slice(2);
const door = rest.includes("--door");
const base = door ? "http://127.0.0.1:4873" : "http://127.0.0.1:4872";
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const phone = mode === "phone";
const ctx = await browser.newContext(
  phone ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 1024, height: 768 } },
);
if (door) {
  const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
  await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
const page = await ctx.newPage();
await page.goto(`${base}/${rest.includes("--chat") ? "" : `live.html${mode === "wall" ? "?wall" : ""}`}`);
await page.waitForTimeout(1500);
if (rest.includes("--chat")) {
  await page.click("#liveopen");
  await page.waitForTimeout(1500);
}
await page.screenshot({ path: out, fullPage: false });
console.log(await page.evaluate(() => document.body.innerText));
await browser.close();
