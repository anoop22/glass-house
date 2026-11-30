// A real deep research run started from the toggle in a browser (nothing caught: it reaches the
// house), then, after a wait, the page's own Report now or Stop button pressed. Pictures before and
// after go in <out-dir>; the times are printed.
//   node tools/deep-live.mjs <out-dir> <report|stop> <wait seconds> "question" [--door]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const door = args.includes("--door");
const [out, what, waitS, question] = args.filter((a) => !a.startsWith("--"));
mkdirSync(out, { recursive: true });
const base = door ? "http://127.0.0.1:4873" : "http://127.0.0.1:4872";
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const ctx = await browser.newContext({ viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 });
if (door) {
  const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
  await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
const page = await ctx.newPage();
const sent = [];
page.on("request", (r) => /\/api\/(research|stop|prompt)/.test(r.url()) && r.method() === "POST" && sent.push(`${new Date().toISOString()} ${r.url().split("/api/")[1]} ${r.postData()}`));
await page.goto(`${base}/`);
await page.waitForTimeout(2500);
await page.fill("#input", question);
await page.dispatchEvent("#input", "input");
const b = await page.locator("#send").boundingBox();
const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
await page.mouse.move(c.x, c.y);
await page.mouse.down();
await page.waitForTimeout(600);
await page.mouse.move(c.x - 46 * 0.707, c.y - 46 * 0.707, { steps: 3 });
await page.mouse.up();
console.log(`started ${new Date().toISOString()}`);
await page.waitForTimeout(Number(waitS) * 1000);
await page.screenshot({ path: join(out, `${what}-before.png`) });
const btn = what === "report" ? "#reportnow" : "#stop";
console.log(`${btn} visible: ${await page.isVisible(btn)}`);
await page.click(btn);
console.log(`pressed ${btn} ${new Date().toISOString()}`);
await page.waitForTimeout(4000);
await page.screenshot({ path: join(out, `${what}-after.png`) });
console.log(sent.join("\n"));
await browser.close();
