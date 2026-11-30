#!/usr/bin/env node
// Opens Mail on an iPhone-sized page through the phone's door (token as its cookie, never
// printed), taps the first file chip, and pictures what opens. Prints any page errors.
//   node tools/file-chip-check.mjs out.png
import { chromium } from "playwright-core";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const b = await chromium.launch({ executablePath: join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing") });
const ctx = await b.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" });
await ctx.addCookies([{ name: "glasshouse", value: readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim(), domain: "127.0.0.1", path: "/" }]);
const p = await ctx.newPage();
p.on("pageerror", (e) => console.log("error:", String(e)));
await p.goto("http://127.0.0.1:4873/");
await p.waitForTimeout(2000);
await p.tap('#tabs [data-tab="mail"]');
await p.waitForTimeout(1200);
await p.tap(".chip");
await p.waitForTimeout(1500);
console.log("viewer open:", await p.evaluate(() => !document.getElementById("viewer").hidden), await p.evaluate(() => document.querySelector(".viewtext")?.textContent.slice(0, 120)));
await p.screenshot({ path: process.argv[2] });
await b.close();
