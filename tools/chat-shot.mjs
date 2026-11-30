#!/usr/bin/env node
// A picture of the chat page as a browser draws it, through the keeper's relay (as the Mac app
// does) or the phone's door (as the phone does, token sent as its cookie, never printed), with a
// fresh browser each time. Prints the text the conversation shows, to set beside the files.
//   node tools/chat-shot.mjs out.png [mac|phone] [--door] [--dark] [--click "css selector"]... [--wait ms]
// --click clicks the last element matching the selector (a card's button), then waits.
import { chromium } from "playwright-core";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const take = (name) => {
  const out = [];
  for (let i; (i = args.indexOf(name)) >= 0; ) out.push(args.splice(i, 2)[1]);
  return out;
};
const clicks = take("--click");
const wait = Number(take("--wait")[0] || 2500);
const door = args.includes("--door");
const [out, mode = "mac"] = args.filter((a) => !a.startsWith("--"));
const base = door ? "http://127.0.0.1:4873" : "http://127.0.0.1:4872";
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const phone = mode === "phone";
// --dark: the system in dark appearance, as his Mac is (the page itself is light only)
const colorScheme = args.includes("--dark") ? "dark" : "light";
const ctx = await browser.newContext({
  colorScheme,
  ...(phone ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 }),
});
if (door) {
  const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
  await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
await page.goto(`${base}/`);
await page.waitForTimeout(wait);
for (const sel of clicks) {
  const all = page.locator(sel);
  const n = await all.count();
  if (!n) {
    console.log(`[nothing matches ${sel}]`);
    continue;
  }
  await all.nth(n - 1).click();
  console.log(`[clicked ${sel}]`);
  await page.waitForTimeout(wait);
}
await page.screenshot({ path: out, fullPage: false });
console.log(await page.evaluate(() => document.getElementById("hist")?.innerText.split("\n").filter(Boolean).slice(-14).join("\n")));
if (errors.length) console.log(`[page errors] ${errors.join(" | ")}`);
await browser.close();
