// Tries models on a short set of screen tasks through the house, the way the page talks to it, and
// scores them against the accessibility tree (not against what the model says it did).
//   node tools/screen-trial.mjs <out.json> model [model...]     (models as provider/id)
// Needs the keeper's relay (4872), the VM, and Safari open. Leaves the house on GLM 5.3 Flash.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const RELAY = "http://127.0.0.1:4872";
const [out, ...models] = process.argv.slice(2);
// once more on a reset: a kept-alive connection the relay closed while the slow steps ran
const post = (p, b = {}) => {
  const go = () => fetch(`${RELAY}/api/${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) }).then((r) => r.json());
  return go().catch(go);
};
const lume = (js) =>
  execFileSync("/opt/homebrew/bin/lume", ["ssh", "glass-house", `~/House/node/bin/node -e '${js.replace(/'/g, "'\\''")}'`, "--timeout", "60"], { encoding: "utf8" });
const helper = (req) => JSON.parse(lume(`import("/Users/lume/House/house/screen.mjs").then(m=>m.ask(${JSON.stringify(req)})).then(r=>{delete r.jpeg;delete r.thumb;console.log(JSON.stringify(r))},e=>console.log(JSON.stringify({ok:false,error:e.message})))`));
const ask = (text) => execFileSync(process.execPath, ["tools/ask.mjs", "--port", "4872", text], { encoding: "utf8", timeout: 240000 });

// what the tree says, which is the truth the answers are scored against
const truth = { calendar: [430, 731, 41, 53], settings: [805, 731, 41, 53], trash: [967, 731, 41, 53], reload: [830, 57, 24, 29] };
const hit = (p, [x, y, w, h]) => Array.isArray(p) && Math.abs(p[0] - x) <= w / 2 && Math.abs(p[1] - y) <= h / 2;
const dist = (p, [x, y]) => (Array.isArray(p) ? Math.round(Math.hypot(p[0] - x, p[1] - y)) : null);

async function reset() {
  helper({ cmd: "use", app: "Dock", name: "Safari" });
  await new Promise((r) => setTimeout(r, 1500));
  const t = helper({ cmd: "tree", app: "Safari" });
  if (t.elements?.some((e) => e.name === "show sidebar")) helper({ cmd: "use", app: "Safari", name: "show sidebar" });
  await new Promise((r) => setTimeout(r, 800));
}
const sidebarOpen = () => helper({ cmd: "tree", app: "Safari" }).elements.some((e) => e.name === "hide sidebar");

const results = [];
for (const model of models) {
  const slash = model.indexOf("/");
  await reset();
  await post("sessions/new");
  const set = await post("model", { provider: model.slice(0, slash), id: model.slice(slash + 1) });
  if (set.error) {
    results.push({ model, error: set.error });
    continue;
  }
  const r = { model, t0: Date.now() };
  // 1. pointing: where things are, from one picture, with no clicking
  const a = ask(
    'Use look once (do not click anything) and tell me where these are on your screen, as points: the Calendar icon in the Dock, the System Settings icon in the Dock, the Trash in the Dock, and Safari\'s reload button. Answer with only JSON like {"calendar":[x,y],"settings":[x,y],"trash":[x,y],"reload":[x,y]}.',
  );
  r.pointingRaw = a.split("\n").filter((l) => !l.startsWith("[")).join("\n").trim().slice(-400);
  try {
    const j = JSON.parse(a.match(/\{[^{}]*"calendar"[^{}]*\}/)[0]);
    r.pointing = Object.fromEntries(Object.keys(truth).map((k) => [k, { said: j[k], off: dist(j[k], truth[k]), hit: hit(j[k], truth[k]) }]));
    r.hits = Object.values(r.pointing).filter((p) => p.hit).length;
  } catch {
    r.hits = 0;
  }
  // 2. acting by position: close the sidebar with a click, checked in the tree afterwards
  const b = ask("Close Safari's sidebar by clicking its button with the click tool (by position, not press). Then say done.");
  r.actCalls = (b.match(/\[tool \w+\]/g) || []).join(" ");
  r.sidebarClosed = !sidebarOpen();
  const tok = await fetch(`${RELAY}/api/tokens`).then((x) => x.json()).catch(() => fetch(`${RELAY}/api/tokens`).then((x) => x.json()));
  r.tokens = tok;
  r.seconds = Math.round((Date.now() - r.t0) / 1000);
  delete r.t0;
  results.push(r);
  console.log(JSON.stringify({ model, hits: r.hits, sidebarClosed: r.sidebarClosed, seconds: r.seconds, cost: tok.cost }));
  writeFileSync(out, JSON.stringify(results, null, 2));
}
await post("sessions/new");
await post("model", { provider: "openrouter", id: "z-ai/glm-5.3-flash" });
writeFileSync(out, JSON.stringify(results, null, 2));
