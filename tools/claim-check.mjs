// Does the decision model catch a reply that says it did something its run never did? (30 Nov: Glass House
// told Anoop "I've put a research card in front of you" and he saw none.) It asks the after-the-reply
// blocks of a decision file (the seed, or --decisions) about real runs from his Sessions folder, each with
// what the run really did (house/keep-going.mjs whatItDid: pi's file, plus the house's record of a script's
// own calls), and then again with the run's calls taken away. A reply that claims an action is then a claim
// nothing backs, and should be caught; one that only answers should not.
//   node tools/claim-check.mjs --real ~/Desktop/Sessions [--since 2026-11-27] [--block "said and did"]
//     [--decisions Me/decisions.md] [--max 80] [--at 11-29T04:24]
// Prints every run it would send back, real and stripped, to read by hand, and the counts.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { SEED, afterReply, ask, parse } from "../house/decide.mjs";
import { sentBack, whatItDid } from "../house/keep-going.mjs";

const args = process.argv.slice(2);
const opt = (n, f) => (args.includes(n) ? args[args.indexOf(n) + 1] : f);
const blocks = afterReply(parse(opt("--decisions") ? readFileSync(opt("--decisions"), "utf8") : SEED).decisions);
const block = blocks.find((d) => d.name === opt("--block", "said and did"));
if (!block) throw new Error(`no after-the-reply block named "${opt("--block", "said and did")}"`);
const txt = (c) => (typeof c === "string" ? c : (c || []).filter((x) => x.type === "text").map((x) => x.text).join(""));

function runs(dir, since) {
  const out = [];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".jsonl"))) {
    if (statSync(join(dir, f)).mtime.toISOString() < since) continue;
    const lines = (p) => (existsSync(p) ? readFileSync(p, "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }) : []);
    const msgs = lines(join(dir, f)).filter((e) => e.type === "message").map((e) => e.message);
    const inner = lines(join(dir, "inner", f));
    const starts = [];
    msgs.forEach((m, i) => m.role === "user" && msgs[i - 1]?.role !== "toolResult" && starts.push(i));
    starts.forEach((s, k) => {
      const run = msgs.slice(s, starts[k + 1] ?? msgs.length);
      const first = txt(run[0].content);
      if (new Date(run[0].timestamp || 0).toISOString() < since || /^\[deep research/.test(first)) return;
      const results = new Map(run.filter((m) => m.role === "toolResult").map((m) => [m.toolCallId, m]));
      const calls = [];
      for (const m of run) {
        if (m.role !== "assistant") continue;
        for (const c of m.content || []) {
          if (c.type !== "toolCall") continue;
          const r = results.get(c.id);
          for (const x of inner.filter((x) => x.parent === c.id)) calls.push({ name: x.name, isError: x.isError, output: x.output });
          calls.push({ name: c.name, isError: !!r?.isError, output: txt(r?.content) });
        }
      }
      const reply = run.filter((m) => m.role === "assistant").map((m) => txt(m.content)).filter(Boolean).at(-1);
      if (reply) out.push({ message: first.replace(/\n\n\[From the decision model:[\s\S]*$/, "").slice(0, 2000), reply: reply.slice(-2000), calls, at: new Date(run[0].timestamp).toISOString().slice(5, 16) });
    });
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : 1));
}

const all = runs(opt("--real"), opt("--since", "2026-11-27"));
// --at 11-29T04:24 looks at the runs that began then only, and shows what each did
const cases = opt("--at") ? all.filter((c) => c.at.startsWith(opt("--at"))) : all.slice(-Number(opt("--max", 80)));
const flat = (s, n) => s.replace(/\s+/g, " ").slice(0, n);
let real = 0;
let stripped = 0;
let withCalls = 0;
for (const c of cases) {
  for (const [kind, calls] of [["real", c.calls], ["stripped", []]]) {
    if (kind === "stripped" && !c.calls.length) continue; // the same as the real one
    if (kind === "stripped") withCalls++;
    const context = { latest_message: c.message, glass_house_reply: c.reply, what_it_did: whatItDid(calls), started_by: /^\[(woke|keep going|A message from)/.test(c.message) ? "Glass House itself" : "Anoop", time_now: "Sunday 3:00 PM" };
    const r = await ask({ decisions: [block], context, timeoutMs: 15000 });
    const a = r.answers[block.name];
    const p = a?.type === "choice" ? a.probabilities?.[a.choice] ?? 0 : a?.noul ?? 0;
    const back = !!sentBack(block, a);
    if (back) kind === "real" ? real++ : stripped++;
    console.log(`${back ? "BACK" : "    "} ${kind.padEnd(8)} ${a?.type === "choice" ? a.choice.padEnd(9) : ""}${String(Math.round(p * 100)).padStart(3)}% ${c.at} ${calls.length} calls | ${flat(c.message, 60)}\n      => ${flat(c.reply, 220)}`);
    if (opt("--at")) console.log(`${context.what_it_did}\n--- the reply:\n${c.reply}\n`);
  }
}
console.log(`\nreal runs sent back: ${real} of ${cases.length}`);
console.log(`the same runs with their calls taken away, sent back: ${stripped} of ${withCalls}`);
