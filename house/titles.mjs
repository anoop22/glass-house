// Short names for conversations (Stage 12, OL-9): "Weekly digest", not the first prompt cut off.
// Once a conversation has a few turns, a cheap model names it from its opening, and the name is kept
// on disk next to the session as <session>.title (one line). The conversations list reads that file
// (house/sessions.mjs); delete it and the conversation is named again after its next run.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { branch, readEntries, textOf } from "./sessions.mjs";

export const TURNS = 4; // his messages and its replies together before a conversation is named
export const titleFile = (sessionFile) => String(sessionFile).replace(/\.jsonl$/, "") + ".title";

export function readTitle(sessionFile) {
  try {
    const t = readFileSync(titleFile(sessionFile), "utf8").split("\n")[0].trim();
    return t || null;
  } catch {
    return null;
  }
}

// The opening of a conversation as plain lines, the way the model is shown it. A run it began
// itself is shown by why it woke, not the instructions it gave itself.
export function opening(sessionFile, max = 2400) {
  const lines = [];
  let turns = 0;
  for (const e of branch(readEntries(sessionFile))) {
    if (e.type !== "message") continue;
    const m = e.message || {};
    if (m.role !== "user" && m.role !== "assistant") continue;
    let t = textOf(m.content).trim();
    if (!t) continue;
    turns++;
    const woke = t.match(/^\[woke:\s*([^\]]*)\]/);
    if (woke) t = `(it woke by itself: ${woke[1]})`;
    // a deep research run: his question, not what the house told it with it
    else if (/^\[deep research:/.test(t)) t = /^\[deep research: the house\]/.test(t) ? "" : `(asked it to research) ${t.replace(/^\[deep research:[^\]]*\]\s*/, "").split("\n\n")[0]}`;
    // carrying on by itself (house/keep-going.mjs): the house's word, not his
    else if (/^\[keep going:/.test(t)) t = "";
    if (!t) continue;
    lines.push(`${m.role === "user" ? (woke ? "" : "Anoop: ") : "It: "}${t.replace(/\s+/g, " ").slice(0, 400)}`);
  }
  return { turns, text: lines.join("\n").slice(0, max) };
}

export const needsTitle = (sessionFile) => existsSync(sessionFile) && !existsSync(titleFile(sessionFile)) && opening(sessionFile).turns >= TURNS;

// What the model said, made into a title: one line, no quotes or full stop, at most 6 words.
export function cleanTitle(raw) {
  let t = String(raw || "").split("\n").map((s) => s.trim()).find(Boolean) || "";
  t = t.replace(/^(title|name)\s*:\s*/i, "").replace(/^["'“‘*_#\s]+|["'”’*_.\s]+$/g, "").trim();
  const words = t.split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  return words.slice(0, 6).join(" ").slice(0, 48);
}

export function writeTitle(sessionFile, title) {
  const f = titleFile(sessionFile);
  writeFileSync(f + ".tmp", `${title}\n`);
  renameSync(f + ".tmp", f);
  return f;
}

export const PROMPT = (text) =>
  `Name this conversation in 2 to 5 words, the way a person would label it in a list (for example "Weekly digest" or "Gmail watch updates"). Plain words, no quotes, no full stop. Answer with the name only.\n\n${text}`;

// Names one conversation with the given model call (house/oneshot.mjs in the house; a stub in tests).
export async function nameConversation(sessionFile, ask) {
  if (!needsTitle(sessionFile)) return null;
  const { text } = opening(sessionFile);
  const r = await ask(PROMPT(text));
  const title = cleanTitle(r?.text ?? r);
  if (!title) return null;
  writeTitle(sessionFile, title);
  return title;
}
