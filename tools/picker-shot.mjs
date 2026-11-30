// Pictures of the model picker in Settings, chosen nothing: a Mac-sized and a phone-sized page on
// the keeper's relay (4872, the Mac app's path) open Settings and tap one provider, which only
// shows its models (page/app.js: a provider tap redraws, a model tap would choose). For evidence
// that a provider's models are offered, without changing any job's model.
//   node tools/picker-shot.mjs <out dir> <provider> <model id> [relay port]
// GLASS_HOUSE_CHROMIUM names a browser to use when Playwright's own build of it isn't downloaded.
import { chromium } from "playwright-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const [out, provider, modelId, port = "4872"] = process.argv.slice(2);
if (!modelId) throw new Error("usage: picker-shot.mjs <out dir> <provider> <model id> [relay port]");
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.GLASS_HOUSE_CHROMIUM || undefined });
const sizes = { mac: { viewport: { width: 440, height: 860 }, deviceScaleFactor: 2 }, phone: { viewport: { width: 430, height: 932 }, deviceScaleFactor: 3 } };
for (const [name, size] of Object.entries(sizes)) {
  const page = await (await browser.newContext(size)).newPage();
  await page.goto(`http://127.0.0.1:${port}/`);
  const before = await page.locator("#model:not(:empty)").innerText();
  await page.locator("#model").click();
  await page.locator(`#sprov button[data-prov="${provider}"]`).click();
  // the list shows the search's matches; typing the id finds the model without choosing it
  await page.locator("#msearch").fill(modelId);
  await page.locator(`#mlist [data-pick="${provider}/${modelId}"]`).waitFor();
  const offered = await page.locator("#mlist [data-pick]").evaluateAll((rows) => rows.map((r) => r.innerText.replace(/\s+/g, " ").trim()));
  await page.screenshot({ path: join(out, `${name}-${provider}.png`) });
  await page.keyboard.press("Escape");
  const after = await page.locator("#model").innerText();
  console.log(name, "| chat line before:", before, "| after:", after, "|", provider, "offers:", offered.join(", "));
}
await browser.close();
