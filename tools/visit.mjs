#!/usr/bin/env node
// A visit, as Anoop arriving: opens the chat page (Mac-sized through the relay, or phone-sized
// through the tokened door with an iPhone's user agent), keeps it open and in front for a while,
// pictures it, prints what the conversation shows last, and leaves. The page itself tells the
// house he is here (POST /api/here), as the real apps do.
//   node tools/visit.mjs out.png [--as mac|phone] [--stay seconds] [--until "text"] [--not-here]
// --not-here: a test page that says it is not in front, so it is not counted as Anoop arriving.
import { chromium } from "playwright-core";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args.splice(i, 2)[1] : d;
};
const as = opt("--as", "mac");
const stay = Number(opt("--stay", 60));
const until = opt("--until", null);
const notHere = args.includes("--not-here") && args.splice(args.indexOf("--not-here"), 1);
const out = args[0];
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true, args: ["--mute-audio"] });
const phone = as === "phone";
const ctx = await browser.newContext(
  phone
    ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" }
    : { viewport: { width: 560, height: 900 }, deviceScaleFactor: 2 },
);
if (phone) {
  const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
  await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
const page = await ctx.newPage();
if (notHere)
  await page.addInitScript(() => {
    // the page's own hook, as the Mac app uses it: "not in front", said before its first report
    let f;
    Object.defineProperty(window, "glassHouseFront", { configurable: true, get: () => f, set: (fn) => ((f = fn), fn(false)) });
  });
const t0 = Date.now();
await page.goto(phone ? "http://127.0.0.1:4873/" : "http://127.0.0.1:4872/");
await page.bringToFront();
const last = () => page.evaluate(() => document.getElementById("hist")?.innerText.split("\n").filter(Boolean).slice(-10).join("\n"));
// stay in front for a while (or until the given words show), as a person reading would
for (let i = 0; i < stay; i++) {
  await new Promise((r) => setTimeout(r, 1000));
  if (until && (await last())?.includes(until)) break;
}
await page.screenshot({ path: out });
console.log(`[${as}] stayed ${Math.round((Date.now() - t0) / 1000)} s; the chat shows last:\n${await last()}`);
await browser.close();
