#!/usr/bin/env node
// Two pages at once, as on the Mac and the phone: a Mac-sized page through the keeper's relay and
// a phone-sized page through the phone's tokened door (token sent as its cookie, never printed).
// Clicks the last element matching a selector on one of them, then pictures both and prints what
// each conversation shows last, so the two can be set side by side.
//   node tools/two-pages.mjs outdir --click "selector" [--on phone|mac] [--wait ms] [--after ms]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args.splice(i, 2)[1] : d;
};
const sel = opt("--click", null);
const on = opt("--on", "phone");
const wait = Number(opt("--wait", 2500));
const after = Number(opt("--after", 4000));
const out = args[0];
mkdirSync(out, { recursive: true });
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });

async function open(kind) {
  const phone = kind === "phone";
  const ctx = await browser.newContext(phone ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true } : { viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 });
  if (phone) {
    const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
    await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
  }
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e)));
  await page.goto(phone ? "http://127.0.0.1:4873/" : "http://127.0.0.1:4872/");
  return page;
}
const text = (p) => p.evaluate(() => document.getElementById("hist")?.innerText.split("\n").filter(Boolean).slice(-8).join("\n"));
const pages = { mac: await open("mac"), phone: await open("phone") };
await new Promise((r) => setTimeout(r, wait));
for (const [k, p] of Object.entries(pages)) await p.screenshot({ path: join(out, `${k}-before.png`) });
if (sel) {
  const all = pages[on].locator(sel);
  const n = await all.count();
  console.log(n ? `[${on}] tapping ${sel} (${n} found, the last)` : `[${on}] nothing matches ${sel}`);
  if (n) await (on === "phone" ? all.nth(n - 1).tap() : all.nth(n - 1).click());
  await new Promise((r) => setTimeout(r, after));
}
for (const [k, p] of Object.entries(pages)) {
  await p.screenshot({ path: join(out, `${k}-after.png`) });
  console.log(`--- ${k}\n${await text(p)}${p.errors.length ? `\n[errors] ${p.errors.join(" | ")}` : ""}`);
}
await browser.close();
