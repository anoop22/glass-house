// The decision model alone on a set of messages, for a decision file: which reply kind each gets, against
// the kind each should get (29 Nov: the start of a set to score changes to Me/decisions.md against). Run on
// the Mac the house is on; about 0.2 s a message, no Inkling.
//   node tools/decide-check.mjs ~/House ~/Desktop/Me/decisions.md tools/decide-cases.json
import { readFileSync } from "node:fs";
import { join } from "node:path";
const [, , HOUSE, FILE, CASES] = process.argv;
const m = await import(join(HOUSE, "house/decide.mjs"));
const { decisions } = m.parse(readFileSync(FILE, "utf8"));
const asked = m.forMode(decisions, { empty: true });
const model = { id: "inkling-2-mini", name: "Inkling 2 Mini", reasoning: true };
let right = 0;
const cases = JSON.parse(readFileSync(CASES, "utf8"));
for (const c of cases) {
  const context = { latest_message: c.text, glass_house_previous_reply: c.before || "", messages_in_this_conversation: 40, started_by: "Anoop", time_now: "Sunday, Nov 29, 2026, 11:00 AM", chosen_model: model.name };
  const r = await m.ask({ decisions: asked, context, model, timeoutMs: 8000 });
  const a = r.answers["answer shape"];
  const ok = a?.choice === c.want;
  right += ok;
  console.log(`${ok ? "ok " : "NO "} ${String(a?.choice).padEnd(9)} ${Math.round((a?.probabilities?.[a?.choice] || 0) * 100)}%  want ${c.want.padEnd(9)} ${c.text}`);
}
console.log(`${right}/${cases.length} right`);
