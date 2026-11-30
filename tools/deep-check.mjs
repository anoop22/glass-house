// The deep research toggle in a real browser (DR-3), with no research started: POST /api/research
// is answered here, never reaching the house, and what the page sent is printed. Holds send, slides
// to each arc (a picture at each), lets go off the arcs (nothing must be sent), then holds and lets
// go on an arc (the request is caught). Also: a tap still sends as a plain message (caught too).
//   node tools/deep-check.mjs <out-dir> [mac|phone] [--door]
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const door = args.includes("--door");
const [out, mode = "mac"] = args.filter((a) => !a.startsWith("--"));
mkdirSync(out, { recursive: true });
const base = door ? "http://127.0.0.1:4873" : "http://127.0.0.1:4872";
const cache = join(homedir(), "Library/Caches/ms-playwright");
const dir = readdirSync(cache).filter((n) => /^chromium-\d+$/.test(n)).sort().at(-1);
const exe = join(cache, dir, "chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing");
const browser = await chromium.launch({ executablePath: exe, headless: true });
const phone = mode === "phone";
const ctx = await browser.newContext(phone ? { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, hasTouch: true } : { viewport: { width: 520, height: 900 }, deviceScaleFactor: 2 });
if (door) {
  const token = readFileSync(join(homedir(), "Library/Application Support/Glass House/phone-token"), "utf8").trim();
  await ctx.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
}
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
const caught = [];
for (const path of ["research", "prompt"])
  await page.route(`**/api/${path}`, async (r) => {
    caught.push({ path, body: r.request().postDataJSON() });
    await r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(path === "research" ? { research: "check", started: true } : { started: true }) });
  });
await page.goto(`${base}/`);
await page.waitForTimeout(2500);
const say = (s) => console.log(s);

const type = async (t) => {
  await page.fill("#input", t);
  await page.dispatchEvent("#input", "input");
};
const b = await page.locator("#send").boundingBox();
const c = { x: b.x + b.width / 2, y: b.y + b.height / 2 };
const stopAt = async (i) => {
  const t = await page.locator("#deeppanel .dtrack").boundingBox();
  return { x: t.x + (t.width * i) / 3, y: t.y + t.height / 2 };
};
const shown = async () => page.$eval("#deeppanel", (p) => ({ open: !p.hidden, on: p.querySelector(".dstop.on")?.dataset.i, far: p.classList.contains("far") }));

// hold, slide to each stop while holding, let go: the slider stays open and nothing is sent
await type("check: hold, slide, let go");
await page.mouse.move(c.x, c.y);
await page.mouse.down();
await page.waitForTimeout(600);
say(`after a hold: ${JSON.stringify(await shown())}`);
for (const [i, name] of [[0, "15"], [1, "30"], [2, "60"], [3, "exhaustive"]]) {
  const p = await stopAt(i);
  await page.mouse.move(p.x, c.y, { steps: 4 });
  await page.waitForTimeout(200);
  say(`slid to ${name}: ${JSON.stringify(await shown())}`);
  await page.screenshot({ path: join(out, `slider-${mode}-${name}.png`) });
}
await page.mouse.up();
await page.waitForTimeout(500);
say(`let go: ${JSON.stringify(await shown())}, sent ${caught.length}`);
// tap 30 on the open slider, then send
const p30 = await stopAt(1);
await page.mouse.click(p30.x, p30.y);
await page.waitForTimeout(200);
await page.click("#send");
await page.waitForTimeout(500);
say(`tapped 30, then send: ${JSON.stringify(caught.at(-1))}, closed: ${!(await shown()).open}`);
// hold, then Escape: closed, nothing sent, words kept
await type("check: hold then escape");
await page.mouse.move(c.x, c.y);
await page.mouse.down();
await page.waitForTimeout(600);
await page.mouse.up();
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
say(`escape: ${JSON.stringify(await shown())}, sent ${caught.length}, words kept: ${(await page.inputValue("#input")) !== ""}`);
// hold, drag to the dotted end, Enter starts it exhaustive
await page.mouse.move(c.x, c.y);
await page.mouse.down();
await page.waitForTimeout(600);
const p3 = await stopAt(3);
await page.mouse.move(p3.x, c.y, { steps: 4 });
await page.mouse.up();
await page.focus("#input");
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
say(`dotted end, Enter: ${JSON.stringify(caught.at(-1))}`);

// the visible row under the box (DR-10): faded while the box is empty, a time starts research
await page.fill("#input", "");
await page.dispatchEvent("#input", "input");
say(`row with an empty box: ready=${await page.$eval("#deeprow", (r) => r.classList.contains("ready"))}`);
await page.screenshot({ path: join(out, `row-${mode}-empty.png`) });
await type("check: the row, exhaustive then 30");
await page.click("#deeprow .dex");
await page.screenshot({ path: join(out, `row-${mode}-ready.png`) });
await page.click('#deeprow [data-dmin="30"]');
await page.waitForTimeout(500);
say(`row, exhaustive then 30: ${JSON.stringify(caught.at(-1))}`);

await type("check: a tap sends as always");
await page.click("#send");
await page.waitForTimeout(500);
say(`a tap: ${JSON.stringify(caught.at(-1))}`);
say(errors.length ? `page errors: ${errors.join(" | ")}` : "no page errors");
await browser.close();
