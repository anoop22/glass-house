// The watches, run by Glass House itself (29 Nov 2026, Anoop: "give it complete admin access to set the
// 'watches' because i do not think its working well, so we could work together to fix this"). The app's
// Watches table already reads and writes the files in Watches/ through the house (house/watches.mjs); the
// watches tool (house/pi-ext/watches.ts) gets all of that, and what working on them needs: what each look
// found, and a look's own steps, to see why it missed something. This file is how those read in words.
import { KEYS } from "./watches.mjs";

const cut = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
};
const when = (iso) => (iso ? new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never");

// The table, a few lines each: what it is set to, its last look, when the next is due (house/watches.mjs
// watchRows).
export function watchesText(rows) {
  const list = (rows?.rows || []).map((r) => {
    const set = [`every ${r.everyWords || `${r.every} minutes`}`, r.from && r.to ? `between ${r.from}-${r.to}` : "any time", r.tellMe ? `tell me ${r.tellMe}` : "", r.use || "", r.effort ? `effort ${r.effort}` : "", r.on === false ? "OFF" : ""].filter(Boolean).join(", ");
    const out = r.signedIn && r.signedIn.value === false ? " NOT SIGNED IN at its last look that could tell." : "";
    const last = r.last ? `last look ${when(r.last.at)}: ${cut(r.last.summary || r.last.note || "", 160)}${r.last.told && r.last.told !== "no" ? ` (told: ${r.last.told})` : ""}` : "no look yet";
    return `- ${r.name} (Watches/${r.file}): ${set}.${out}\n  ${last}${r.looking ? "\n  looking now" : r.next ? `\n  next look ${when(r.next)}` : ""}${r.problems?.length ? `\n  problems: ${r.problems.join(" ")}` : ""}`;
  });
  return [`The watches (Watches/ on its Desktop, one file per account):`, ...(list.length ? list : ["none"]), rows?.next ? `Next thing it does by itself: ${rows.next.what} at ${when(rows.next.at)}.` : ""].filter(Boolean).join("\n");
}

// One look, as it was recorded (looks.jsonl).
export function lookText(l) {
  const head = `${when(l.at)} · ${l.site || l.watch} · ${l.seconds != null ? `${l.seconds} s` : ""}${l.effort ? ` · effort ${l.effort}` : ""}${l.signed_in === false ? " · NOT SIGNED IN" : ""}${l.error ? ` · ERROR ${cut(l.error, 200)}` : ""}`;
  const items = (l.items || []).map((it) => `    - ${cut(it.what, 160)}${it.why ? ` (${cut(it.why, 80)})` : ""}${it.link ? ` ${it.link}` : ""}`);
  const ev = l.evidence ? `  read ${l.evidence.read ?? 0} place(s), ${l.evidence.searches ?? 0} search(es); evidence: ${l.evidence.file}` : "";
  return [head, `  ${l.worth_telling ? "worth telling" : "nothing worth telling"}${l.told ? `, told: ${l.told}` : ""}${l.already ? `, ${l.already} already seen` : ""}: ${cut(l.summary || "", 400)}`, l.note ? `  its note: ${cut(l.note, 300)}` : "", ...items, ev].filter(Boolean).join("\n");
}

// A look's own steps, from the session file its pi wrote: what it thought, did and saw, then its report.
export function transcriptText(entries, cap = 14000) {
  const out = [];
  for (const e of entries) {
    if (e?.type !== "message") continue;
    const m = e.message;
    const cs = Array.isArray(m.content) ? m.content : [{ type: "text", text: String(m.content ?? "") }];
    for (const c of cs) {
      if (m.role === "user" && c.type === "text") out.push(`ASKED: ${cut(c.text, 1500)}`);
      else if (c.type === "thinking" && c.thinking?.trim()) out.push(`THOUGHT: ${cut(c.thinking, 600)}`);
      else if (c.type === "toolCall") out.push(`DID: ${c.name} ${cut(JSON.stringify(c.arguments || {}), 300)}`);
      else if (m.role === "toolResult" && c.type === "text") out.push(`  SAW${m.isError ? " (error)" : ""}: ${cut(c.text, 500)}`);
      else if (m.role === "toolResult" && c.type === "image") out.push("  SAW: (a picture of the screen)");
      else if (m.role === "assistant" && c.type === "text" && c.text?.trim()) out.push(`SAID: ${cut(c.text, 800)}`);
    }
    if (m.role === "assistant" && m.stopReason && !["stop", "toolUse"].includes(m.stopReason)) out.push(`(its turn ended: ${m.stopReason}${m.errorMessage ? `, ${cut(m.errorMessage, 200)}` : ""})`);
  }
  let text = out.join("\n");
  if (text.length > cap) text = `${text.slice(0, Math.floor(cap / 3))}\n… (the middle left out) …\n${text.slice(-Math.floor((cap * 2) / 3))}`;
  return text;
}

// A change in the file's own words ({"every": "1 hour", "watching": "off", "notes": "..."}): each settings
// line set or added at the top, the notes replaced if given; the rest of his file as it was.
export function changedText(text, change) {
  const src = String(text || "").replace(/\r/g, "");
  const cut = src.search(/\n\s*\n/);
  const top = (cut < 0 ? src : src.slice(0, cut)).split("\n").filter((l) => l.trim());
  let notes = cut < 0 ? "" : src.slice(cut).replace(/^\s*\n/, "");
  for (const [k0, v] of Object.entries(change || {})) {
    const k = k0.toLowerCase().trim();
    if (k === "notes") {
      notes = String(v ?? "");
      continue;
    }
    if (!KEYS.includes(k)) throw Object.assign(new Error(`"${k0}" is not a setting. The settings: ${KEYS.join(", ")}, and notes.`), { status: 400 });
    const i = top.findIndex((l) => l.toLowerCase().replace(/\s*:.*$/, "").trim() === k);
    const line = `${k}: ${String(v).trim()}`;
    if (i >= 0) top[i] = line;
    else top.push(line);
  }
  return `${top.join("\n")}\n\n${notes.replace(/\s+$/, "")}\n`;
}
