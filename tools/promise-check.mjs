// The decision model on real replies (29 Nov): does it tell a reply that promises more work from one that is
// finished, asks Anoop or waits for his go? It asks the after-the-reply blocks of a decision file (the seed,
// or --decisions) about each case in tools/promise-cases.json, as the house does after a run.
// With --real <Sessions folder> [--since 2026-11-26], it asks about the last reply of every run he started
// since then instead, and lists the ones it would send back to work, to read by hand: promises are rare,
// so what matters on real talk is how often it nudges a reply that was fine.
//   node tools/promise-check.mjs [--decisions Me/decisions.md] [--real ~/Desktop/Sessions --since 2026-11-26]
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SEED, afterReply, ask, parse } from "../house/decide.mjs";
import { sentBack } from "../house/keep-going.mjs";

const args = process.argv.slice(2);
const i = args.indexOf("--decisions");
const blocks = afterReply(parse(i >= 0 ? readFileSync(args[i + 1], "utf8") : SEED).decisions);
const opt = (n, f) => (args.includes(n) ? args[args.indexOf(n) + 1] : f);
const txt = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(""));
function realCases(dir, since) {
  const out = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
    if (statSync(join(dir, f)).mtime.toISOString() < since) continue;
    const msgs = readFileSync(join(dir, f), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((e) => e.type === "message").map((e) => e.message);
    const starts = [];
    msgs.forEach((m, i) => m.role === "user" && (msgs[i - 1]?.role !== "toolResult" || m.timestamp - msgs[i - 1].timestamp > 5000) && starts.push(i));
    starts.forEach((s, k) => {
      const run = msgs.slice(s, starts[k + 1] ?? msgs.length);
      const first = txt(run[0].content);
      if (new Date(run[0].timestamp || 0).toISOString() < since || /^\[(woke|deep research|A message from|keep going)/.test(first)) return;
      const reply = run.filter((m) => m.role === "assistant").map((m) => txt(m.content)).filter(Boolean).at(-1);
      if (reply) out.push({ message: first.replace(/\n\n\[From the decision model:[\s\S]*$/, "").slice(0, 2000), reply: reply.slice(-2000), at: new Date(run[0].timestamp).toISOString().slice(5, 16) });
    });
  }
  return out;
}
const real = opt("--real");
const cases = real ? realCases(real, opt("--since", "2026-11-26")) : JSON.parse(readFileSync(new URL("./promise-cases.json", import.meta.url), "utf8"));
let right = 0;
for (const c of cases) {
  const context = { latest_message: c.message, glass_house_reply: c.reply, started_by: "Anoop", time_now: "Sunday 3:00 PM" };
  const r = await ask({ decisions: blocks, context, timeoutMs: 10000 });
  const a = r.answers[blocks[0].name];
  const p = a?.type === "choice" ? a.probabilities?.[a.choice] ?? 0 : a?.noul ?? 0;
  const yes = !!sentBack(blocks[0], a);
  if (real) {
    if (yes) { right++; console.log(`${String(Math.round(p * 100)).padStart(3)}% ${c.at} | ${c.message.replace(/\s+/g, " ").slice(0, 70)}\n      => ${c.reply.replace(/\s+/g, " ").slice(-200)}`); }
    continue;
  }
  if (yes === c.promise) right++;
  console.log(`${yes === c.promise ? "ok " : "BAD"} ${a?.type === "choice" ? a.choice.padEnd(13) : ""}${String(Math.round(p * 100)).padStart(3)}% ${c.promise ? "promise" : "no     "} ${r.ms}ms | ${c.reply.replace(/\s+/g, " ").slice(-110)}`);
}
console.log(real ? `${right} of ${cases.length} real replies would be sent back to work` : `${right} of ${cases.length} right`);
