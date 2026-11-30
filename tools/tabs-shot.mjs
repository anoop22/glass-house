#!/usr/bin/env node
// Pictures of Chat, Mail and Log as a browser draws them: a Mac-sized page through the keeper's
// relay and an iPhone-sized page (an iPhone's user agent) through the phone's door, token sent as
// its cookie and never printed. Prints what each view shows, to set beside the files.
//   node tools/tabs-shot.mjs outdir [--q "log search"] [--open-group] [--open-woke] [--mail <id>]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const opt = (n, d) => {
  const i = args.indexOf(n);
  return i >= 0 ? args.splice(i, 2)[1] : d;
};
const q = opt("--q", "");
const mail = opt("--mail", "");
const openGroup = args.includes("--open-group");
const out = args.find((a) => !a.startsWith("--"));
mkdirSync(out, { recursive: true });
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

for (const kind of ["mac", "phone"]) {
  const phone = kind === "phone";
  const ctx = await browser.newContext(phone ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: IPHONE } : { viewport: { width: 460, height: 860 }, deviceScaleFactor: 2 });
  if (phone) {
    const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
    await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
  }
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto(phone ? "http://127.0.0.1:4873/" : "http://127.0.0.1:4872/");
  await page.waitForTimeout(3000);
  if (args.includes("--open-woke")) {
    await page.locator("details.woke > summary").last().click().catch(() => {});
    await page.waitForTimeout(400);
  }
  if (openGroup) {
    await page.locator("details.group > summary").last().click().catch(() => {});
    await page.waitForTimeout(400);
  }
  await page.screenshot({ path: join(out, `${kind}-chat.png`) });
  const chat = await page.evaluate(() => ({
    now: document.getElementById("now").textContent,
    groups: [...document.querySelectorAll("details.group > summary")].slice(-3).map((e) => e.textContent.trim()),
    woke: [...document.querySelectorAll("details.woke > summary")].slice(-3).map((e) => e.textContent.trim()),
    title: document.getElementById("titletext").textContent,
  }));
  const click = (t) => page.locator(phone ? `#tabs [data-tab="${t}"]` : `#switch [data-tab="${t}"]`).click();
  await click("mail");
  await page.waitForTimeout(1200);
  if (mail) {
    await page.locator(`[data-mail="${mail}"]`).first().click();
    await page.waitForTimeout(1000);
  }
  await page.screenshot({ path: join(out, `${kind}-mail.png`) });
  const mails = await page.evaluate(() => ({
    cards: [...document.querySelectorAll(".mcard")].slice(0, 4).map((c) => ({ id: c.dataset.mail, title: c.querySelector("b").textContent, unread: c.classList.contains("unread"), files: [...c.querySelectorAll(".chip")].map((x) => x.textContent) })),
    badge: [...document.querySelectorAll(".count")].map((c) => (c.hidden ? "" : c.textContent)),
    open: document.querySelector("#mailview .open h2")?.textContent || null,
  }));
  await click("log");
  await page.waitForTimeout(1200);
  if (q) {
    await page.fill("#logsearch", q);
    await page.waitForTimeout(1200);
  }
  await page.screenshot({ path: join(out, `${kind}-log${q ? "-search" : ""}.png`) });
  const log = await page.evaluate(() => [...document.querySelectorAll(".ll")].slice(0, 6).map((l) => `${l.querySelector("time").textContent} ${l.querySelector("span").textContent.slice(0, 110)} [${l.title}]`));
  console.log(JSON.stringify({ kind, chat, mails, log, errors }, null, 1));
  await ctx.close();
}
await browser.close();
