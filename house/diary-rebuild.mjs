// The Diary for days before it was written live (before Stage 8), rebuilt from the raw log: pi's
// conversation files in Sessions/. Only days with no Diary file get one; an existing Diary file is
// never touched. The lines read like the live ones (house/pi-ext/memory.ts) and say at the top that
// they were rebuilt. Runs inside its computer:
//   node house/diary-rebuild.mjs <Sessions dir> <Diary dir> [--dry]
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { clock, day, stepWords, textOf } from "./memory.mjs";

const oneLine = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};
const quote = (s, n) => `"${oneLine(s, n)}"`;

// Diary lines from one conversation file: { day, at, line } in the order they happened.
export function linesFrom(file) {
  const out = [];
  const name = basename(file);
  const failed = new Set();
  const entries = [];
  for (const l of readFileSync(file, "utf8").split("\n")) {
    if (!l.trim()) continue;
    try {
      entries.push(JSON.parse(l));
    } catch {}
  }
  for (const e of entries) if (e.type === "message" && e.message?.role === "toolResult" && e.message.isError) failed.add(e.message.toolCallId);
  let first = true;
  for (const e of entries) {
    if (e.type !== "message" || !e.timestamp) continue;
    const m = e.message || {};
    const at = new Date(e.timestamp);
    const add = (line) => out.push({ day: day(at), at, line: `- ${clock(at)} ${line}` });
    if (m.role === "user") {
      const t = textOf(m.content);
      if (!t.trim()) continue;
      add(`Anoop asked: ${quote(t, 300)}${first ? ` [Sessions/${name}]` : ""}`);
      first = false;
    } else if (m.role === "assistant") {
      for (const c of m.content || []) if (c.type === "toolCall") add(`${failed.has(c.id) ? "failed" : "did"}: ${stepWords(c.name, c.arguments || {})}`);
      if (m.stopReason === "aborted") add("stopped by Anoop");
      else if (m.stopReason === "error") add(`the run ended on an error: ${quote(m.errorMessage || "", 160)}`);
      else if (m.stopReason === "stop") {
        const t = textOf(m.content).trim();
        if (t) add(`said: ${quote(t, 300)}`);
      }
    }
  }
  return out;
}

const LONG = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export function rebuild(sessions, diary, { dry = false, today = day() } = {}) {
  const byDay = new Map();
  for (const n of readdirSync(sessions).filter((n) => n.endsWith(".jsonl")).sort())
    for (const x of linesFrom(join(sessions, n))) {
      if (!byDay.has(x.day)) byDay.set(x.day, []);
      byDay.get(x.day).push(x);
    }
  const made = [];
  for (const [d, xs] of [...byDay].sort()) {
    const file = join(diary, `${d}.md`);
    if (d >= today || existsSync(file)) continue;
    xs.sort((a, b) => a.at - b.at);
    const [y, mo, dd] = d.split("-").map(Number);
    const text =
      `# Diary, ${LONG.format(new Date(y, mo - 1, dd))}\n\n` +
      `Rebuilt on ${today} from the conversations in Sessions/ (no Diary was written live that day).\n\n` +
      xs.map((x) => x.line).join("\n") +
      "\n";
    if (!dry) writeFileSync(file, text, { flag: "wx" });
    made.push({ file, lines: xs.length, chars: text.length });
  }
  return made;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [sessions, diary] = process.argv.slice(2);
  console.log(JSON.stringify(rebuild(sessions, diary, { dry: process.argv.includes("--dry") }), null, 1));
}
