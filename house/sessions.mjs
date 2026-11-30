// Reading pi's session files. Everything the house knows about a conversation comes from here:
// pi writes the file, the house only reads it.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { filesTouched as filesFromCalls } from "../page/conversation.js";
import { readTitle, titleFile } from "./titles.mjs";

// Parse a session file. A line still being written (no trailing newline yet) is skipped.
// Parsed files are kept while their size and time are unchanged (SP17: a snapshot and the
// conversation list used to parse every file each time, holding up the whole house for half a
// second as the folder grew). Callers must not change what comes back.
const parsed = new Map(); // file -> { key, entries }
const PARSED_KEEP = 4;
export function readEntries(file) {
  let key;
  try {
    const st = statSync(file);
    key = `${st.size}:${st.mtimeMs}`;
  } catch {
    return [];
  }
  const hit = parsed.get(file);
  if (hit?.key === key) {
    parsed.delete(file);
    parsed.set(file, hit);
    return hit.entries;
  }
  const entries = parseEntries(file);
  parsed.delete(file);
  parsed.set(file, { key, entries });
  while (parsed.size > PARSED_KEEP) parsed.delete(parsed.keys().next().value);
  return entries;
}
function parseEntries(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {}
  }
  return out;
}

// The current branch: walk back from the last entry through parentId. pi appends to the leaf, and
// the house never moves the leaf, so this is the conversation as the model sees it (before
// compaction), in order.
export function branch(entries) {
  const byId = new Map();
  for (const e of entries) if (e.id && e.type !== "session") byId.set(e.id, e);
  const body = entries.filter((e) => e.type !== "session");
  if (!body.length) return [];
  const out = [];
  for (let e = body.at(-1); e; e = e.parentId ? byId.get(e.parentId) : null) out.push(e);
  return out.reverse();
}

export const textOf = (content) =>
  typeof content === "string" ? content : (content || []).filter((c) => c.type === "text").map((c) => c.text).join("");

// A summary is kept while the file and its title file are unchanged, so listing every
// conversation reads only the ones that moved.
const summaries = new Map(); // file -> { key, value }
const stamp = (f) => {
  try {
    const st = statSync(f);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return "-";
  }
};
export function summary(file) {
  const key = `${stamp(file)}|${stamp(titleFile(file))}`;
  const hit = summaries.get(file);
  if (hit?.key === key) return hit.value;
  const value = summarise(file);
  summaries.set(file, { key, value });
  return value;
}
function summarise(file) {
  const entries = parseEntries(file);
  const header = entries.find((e) => e.type === "session") || {};
  let name = null;
  let firstUser = null;
  let messages = 0;
  let last = header.timestamp;
  for (const e of entries) {
    if (e.type === "session_info" && e.name) name = e.name;
    if (e.type === "message") {
      const role = e.message?.role;
      if (role === "user" || role === "assistant") messages++;
      if (role === "user" && firstUser == null) firstUser = textOf(e.message.content);
    }
    if (e.timestamp) last = e.timestamp;
  }
  return {
    file,
    id: header.id,
    started: header.timestamp,
    last,
    // its short name (house/titles.mjs) once it has one; until then pi's name or its opening words
    title: readTitle(file) || name || (firstUser ? firstUser.replace(/^\[woke:\s*([^\]]*)\][\s\S]*/, "$1").replace(/^\[deep research:[^\]]*\]\s*([^\n]*)[\s\S]*/, "$1").replace(/\s+/g, " ").trim().slice(0, 120) : "New conversation"),
    messages,
  };
}

// Every conversation in the folder, the most recently active first.
export function listSessions(dir) {
  let names;
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
  } catch {
    return [];
  }
  return names
    .map((n) => {
      const file = join(dir, n);
      return { ...summary(file), mtime: statSync(file).mtimeMs };
    })
    .sort((a, b) => String(b.last).localeCompare(String(a.last)));
}

const ZERO = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0, cost: 0, estimated: false, records: 0 });

function add(t, u) {
  if (!u) return;
  t.input += u.input || 0;
  t.output += u.output || 0;
  t.cacheRead += u.cacheRead || 0;
  t.cacheWrite += u.cacheWrite || 0;
  t.total += u.totalTokens ?? (u.input || 0) + (u.output || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
  t.cost += u.cost?.total || 0;
  // OpenRouter's billed figure carries totalFromProvider; anything else is pi's catalog estimate
  if ((u.cost?.total || 0) > 0 && !u.cost?.totalFromProvider) t.estimated = true;
  t.records++;
}

// Token and cost totals over the whole file (every branch, as pi's get_session_stats does):
// assistant messages, tool results that carry usage (nested model work), `usage` entries (such as
// cache warming), and compaction and branch summaries.
export function tokenTotals(entries) {
  const t = ZERO();
  for (const e of entries) {
    if (e.type === "message" && (e.message?.role === "assistant" || e.message?.role === "toolResult")) add(t, e.message.usage);
    else if (e.type === "usage") add(t, e.usage);
    else if ((e.type === "compaction" || e.type === "branch_summary") && e.usage) add(t, e.usage);
  }
  return t;
}

// What pi told the model, from pi's own system messages in the file: the first carries every
// section, later ones only the sections that changed. Context files are listed by the path pi
// wrote inside its project_context section.
export function told(entries) {
  const sections = {};
  const tools = new Set();
  let at = null;
  for (const e of branch(entries)) {
    const m = e.type === "message" ? e.message : null;
    if (!m || m.role !== "system") continue;
    Object.assign(sections, m.sections || {});
    for (const t of m.toolsAdded || []) tools.add(typeof t === "string" ? t : t.name);
    for (const t of m.toolsRemoved || []) tools.delete(typeof t === "string" ? t : t.name);
    at ??= e.timestamp;
  }
  const contextFiles = [];
  const re = /<project_instructions path="([^"]+)">\n?([\s\S]*?)<\/project_instructions>/g;
  for (const m of (sections.project_context || "").matchAll(re)) contextFiles.push({ path: m[1], content: m[2].replace(/\n$/, "") });
  const skills = [];
  const sre = /<skill>\s*<name>([\s\S]*?)<\/name>\s*<description>([\s\S]*?)<\/description>\s*<location>([\s\S]*?)<\/location>/g;
  for (const m of (sections.skills || "").matchAll(sre)) skills.push({ name: m[1].trim(), description: m[2].trim(), location: m[3].trim() });
  return { at, sections, contextFiles, skills };
}

// The files a conversation read or changed, from its tool calls (the page does the same per run).
export function filesTouched(messages) {
  const results = new Map();
  for (const m of messages) if (m.role === "toolResult") results.set(m.toolCallId, m);
  const calls = messages.filter((m) => m.role === "assistant").flatMap((m) => (m.content || []).filter((c) => c.type === "toolCall"));
  return filesFromCalls(calls, results);
}
