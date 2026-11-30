// Settings check (CH-13) without a person: a phone-sized page through the phone's door (the
// tokened 4873, the path the iPhone app uses) and a Mac-sized page on the keeper's relay (4872,
// the path the Mac app uses). The phone page opens Settings by tapping the model line and changes
// provider, model and level; each step is a picture from both pages.
//   node tools/settings-check.mjs <out dir> <provider> <model id> <level>
// The token is read from the keeper's file and only ever sent as the door's cookie.
import { chromium } from "playwright-core";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { vmConfig } from "../vm/lume.mjs";

const [out, provider, modelId, level] = process.argv.slice(2);
if (!level) throw new Error("usage: settings-check.mjs <out dir> <provider> <model id> <level>");
mkdirSync(out, { recursive: true });
const cfg = vmConfig();
const token = readFileSync(cfg.tokenFile, "utf8").trim();

const browser = await chromium.launch();
const phone = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true });
await phone.addCookies([{ name: "glasshouse", value: token, domain: "127.0.0.1", path: "/" }]);
const mac = await browser.newContext({ viewport: { width: 440, height: 860 }, deviceScaleFactor: 2 });
const p = await phone.newPage();
const m = await mac.newPage();
await p.goto(`http://127.0.0.1:${cfg.doorPort || 4873}/`);
await m.goto(`http://127.0.0.1:${cfg.relayPort || 4872}/`);
const line = (page) => page.locator("#model").innerText();
await p.locator("#model:not(:empty)").waitFor();
await m.locator("#model:not(:empty)").waitFor();
const shot = async (name) => {
  await p.screenshot({ path: join(out, `phone-${name}.png`) });
  await m.screenshot({ path: join(out, `mac-${name}.png`) });
  console.log(name.padEnd(10), "| phone:", await line(p), "| mac:", await line(m));
};
await shot("1-before");

await p.locator("#model").tap();
await p.locator("#sprov button").first().waitFor();
await p.locator(`#sprov button[data-prov="${provider}"]`).tap();
await p.locator("#msearch").fill(modelId);
await shot("2-sheet");
await p.locator(`#mlist [data-id="${modelId}"]`).tap();
await p.locator(`#mlist .cur[data-id="${modelId}"]`).waitFor();
await p.locator(`#slevels [data-level="${level}"]`).tap();
await p.locator(`#slevels .on[data-level="${level}"]`).waitFor();
await m.waitForFunction((want) => document.getElementById("model").textContent.includes(want), await line(p));
await shot("3-chosen");
await browser.close();
