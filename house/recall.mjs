// Fresh start with recall (27 Nov, Anoop: "each glasshouse convo starts fresh without any context instead
// it builds its context through tool calls ... it has a custom summary yet when it replies it appears as if
// it has everything in context"). Each model call sees the fixed prompt, a short note of where things
// stand, the last two exchanges and the message now (house/pi-ext/recall.ts); everything older, in this
// conversation and the ones before, is found by two searches over the saved conversations:
//   words:   exact names, numbers, codes and phrases (counted, rarer words weigh more)
//   meaning: a topic in loose words, by embeddings (qwen3-embedding on the Studio's Ollama, the model the
//            inference session's recall test used: words alone 8/8, meaning alone 7/8, both 8/8)
// The conversations are pi's own files in Sessions/, never changed here. The index is the house's
// (Sessions/notes/recall/), kept up to date as messages arrive, so a search never waits on indexing.
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, join } from "node:path";

const CHUNK = 1200;
const OVERLAP = 200;
const TOOL_CAP = 1500; // a tool's output can be a whole page; its start says what it was
export const EMBED_URL = process.env.GLASS_HOUSE_RECALL_EMBED_URL || "http://127.0.0.1:11435/api/embed";
export const EMBED_MODEL = process.env.GLASS_HOUSE_RECALL_EMBED_MODEL || "qwen3-embedding:0.6b";
const QUERY = "Instruct: Given a question about an earlier conversation, find the passages that answer it\nQuery: ";

// ---------------------------------------------------------------- the pieces
const textOf = (content) =>
  (Array.isArray(content) ? content : [{ type: "text", text: content }])
    .filter((c) => c?.type === "text")
    .map((c) => c.text || "")
    .join("\n")
    .trim();

function pieces(text) {
  const out = [];
  for (let at = 0; at < text.length; at += CHUNK - OVERLAP) {
    let end = Math.min(text.length, at + CHUNK);
    if (end < text.length) {
      const space = text.lastIndexOf(" ", end);
      if (space > at + CHUNK / 2) end = space;
    }
    out.push(text.slice(at, end).trim());
    if (end >= text.length) break;
  }
  return out.filter(Boolean);
}

// A conversation file's messages as pieces, from entry `from` on: who said it, when, and its words.
export function chunksOf(file, entries, from = 0) {
  const out = [];
  entries.slice(from).forEach((e, k) => {
    if (e?.type !== "message") return;
    const m = e.message;
    if (!["user", "assistant", "toolResult"].includes(m?.role)) return;
    let text = textOf(m.content);
    if (!text) return;
    if (m.role === "toolResult") text = `[${m.toolName || "a tool"} gave] ${text.slice(0, TOOL_CAP)}`;
    const who = m.role === "user" ? "Anoop (or the house)" : m.role === "assistant" ? "Glass House" : "a tool";
    pieces(text).forEach((p, i) => out.push({ id: `${basename(file)}#${from + k}.${i}`, file: basename(file), at: e.timestamp || null, who, text: p }));
  });
  return out;
}

const readEntries = (file) =>
  readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    });

// ---------------------------------------------------------------- words
const STOP = new Set("a an and are as at be but by can did do does for from had has have he her his how i if in is it its me my no not of on or our she so that the their them then there these they this to was we were what when where which who why will with you your yesterday today earlier".split(" "));
const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._\-/]*/gu) || []).map((w) => w.replace(/[._\-/]+$/, "")).filter((w) => w.length > 1 && !STOP.has(w));

// The pieces with his words in them, the rarer words counting for more, a whole phrase for more again.
export function searchWords(chunks, query, limit = 6) {
  const terms = [...new Set(words(query))];
  if (!terms.length) return [];
  const low = chunks.map((c) => c.text.toLowerCase());
  const idf = Object.fromEntries(terms.map((t) => [t, Math.log(1 + chunks.length / (1 + low.filter((x) => x.includes(t)).length))]));
  const phrase = String(query).toLowerCase().trim();
  const scored = [];
  low.forEach((x, i) => {
    let s = 0;
    let hit = 0;
    for (const t of terms) {
      if (!x.includes(t)) continue;
      hit++;
      s += idf[t] * (1 + Math.log(x.split(t).length - 1));
    }
    if (!hit) return;
    if (phrase.length > 6 && x.includes(phrase)) s *= 2;
    s *= hit / terms.length; // every word of his present beats one word many times
    scored.push([s, i]);
  });
  return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([s, i]) => ({ ...chunks[i], score: Math.round(s * 100) / 100 }));
}

// ---------------------------------------------------------------- the index
async function embedTexts(texts, { query = false } = {}) {
  const r = await fetch(EMBED_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts.map((t) => (query ? QUERY : "") + t), keep_alive: -1 }),
    signal: AbortSignal.timeout(120000),
  });
  if (!r.ok) throw new Error(`the embedding model answered ${r.status}`);
  return (await r.json()).embeddings;
}

const toB64 = (v) => Buffer.from(new Float32Array(v).buffer).toString("base64");
const fromB64 = (s) => new Float32Array(new Uint8Array(Buffer.from(s, "base64")).buffer);
const dot = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};
const unit = (v) => {
  const n = Math.sqrt(dot(v, v)) || 1;
  return Float32Array.from(v, (x) => x / n);
};

export class Recall {
  constructor({ sessions, dir = join(sessions, "notes", "recall"), embed = embedTexts, log = () => {} }) {
    this.sessions = sessions;
    this.dir = dir;
    this.embed = embed;
    this.log = log;
    this.chunks = []; // every piece, for word search
    this.vectors = new Map(); // id -> unit vector, for meaning search
    this.seen = {}; // file -> entries already in the pieces
    this.busy = null;
    mkdirSync(dir, { recursive: true });
    try {
      for (const l of readFileSync(join(dir, "vectors.jsonl"), "utf8").split("\n").filter(Boolean)) {
        const r = JSON.parse(l);
        this.vectors.set(r.id, fromB64(r.v));
      }
    } catch {}
  }

  // New messages in every conversation become pieces; pieces without a vector get one, in batches. Runs
  // once at a time; a call while one runs waits for it.
  update() {
    this.busy ||= (async () => {
      try {
        const files = existsSync(this.sessions) ? readdirSync(this.sessions).filter((n) => n.endsWith(".jsonl")).sort() : [];
        // a conversation that is gone is no longer found
        const gone = Object.keys(this.seen).filter((n) => !files.includes(n));
        if (gone.length) {
          this.chunks = this.chunks.filter((c) => !gone.includes(c.file));
          for (const n of gone) delete this.seen[n];
        }
        for (const name of files) {
          const file = join(this.sessions, name);
          const entries = readEntries(file);
          const from = this.seen[name] || 0;
          if (entries.length > from) {
            this.chunks.push(...chunksOf(file, entries, from));
            this.seen[name] = entries.length;
          }
        }
        const todo = this.chunks.filter((c) => !this.vectors.has(c.id));
        for (let i = 0; i < todo.length; i += 64) {
          const batch = todo.slice(i, i + 64);
          const vs = await this.embed(batch.map((c) => c.text));
          const lines = batch.map((c, k) => {
            const v = unit(vs[k]);
            this.vectors.set(c.id, v);
            return JSON.stringify({ id: c.id, v: toB64(v) });
          });
          appendFileSync(join(this.dir, "vectors.jsonl"), lines.join("\n") + "\n");
        }
        if (todo.length) this.log(`recall: ${todo.length} new pieces indexed (${this.chunks.length} in all)`);
      } catch (e) {
        this.log(`recall: not indexed: ${e.message}`);
      } finally {
        this.busy = null;
      }
    })();
    return this.busy;
  }

  async words(query, limit = 6) {
    if (!this.chunks.length) await this.update();
    return searchWords(this.chunks, query, limit);
  }

  async meaning(query, limit = 6) {
    if (!this.chunks.length) await this.update();
    const [q] = await this.embed([query], { query: true });
    const qv = unit(q);
    const scored = [];
    for (const c of this.chunks) {
      const v = this.vectors.get(c.id);
      if (v) scored.push([dot(qv, v), c]);
    }
    return scored.sort((a, b) => b[0] - a[0]).slice(0, limit).map(([s, c]) => ({ ...c, score: Math.round(s * 1000) / 1000 }));
  }
}

// ---------------------------------------------------------------- what a model call sees
// The messages a call is sent: from the start of the run `exchanges` before the one now. A run starts at
// a message of his (or the house's) that does not follow a tool's result (one that does steers the run).
export function windowed(messages, exchanges) {
  const starts = [];
  messages.forEach((m, i) => {
    if (startsRun(messages, i)) starts.push(i);
  });
  if (starts.length <= exchanges + 1) return null;
  return messages.slice(starts[starts.length - 1 - exchanges]);
}

export function lead(noteText, dropped) {
  return `[Where we are. The ${dropped} older messages of this conversation are not shown here; Glass House keeps them, and recall_words (exact names, numbers, codes) and recall_meaning (a topic in loose words) look them up, with earlier conversations too. Look things up rather than guess.${
    noteText ? `\n\nGlass House's own note of where things stand, written after the last reply:\n${noteText}` : ""
  }]`;
}

// A window that holds still (28 Nov). Sliding it every reply made each reply re-read the whole prompt on
// Inkling, whose cache keeps only what a request extends exactly (about 85 s a reply, docs/fresh-start.md).
// So the window starts at one message and grows like an ordinary chat, every call extending the last; only
// when a new run starts with it past `limit` tokens does it move up to the last `exchanges` runs, with the
// note as it is then. Its start and its lead are kept (Sessions/notes/<conversation>.window.json), so the
// same calls are sent across restarts and the cache keeps them.
export const tokensOf = (messages) => Math.round(JSON.stringify(messages).length / 4);
const keyOf = (m) => m?.timestamp ?? textOfMessage(m).slice(0, 200);
const textOfMessage = (m) => (typeof m?.content === "string" ? m.content : (m?.content || []).map((c) => c.text || "").join(""));
// A user message starts a run unless he added it while a run worked: pi delivers that right after a
// tool's result, and its time is when he sent it, so at most a couple of seconds after that result
// (measured 29 Nov over his sessions: -140 s to +2.2 s). A run can also end on a tool's result (deep
// research stops after its report; a card's question ends a run), and the message after that came
// 9.9 s or more later.
const JOINS_WITHIN_MS = 5000;
export function startsRun(messages, i) {
  const m = messages[i];
  if (m?.role !== "user") return false;
  const prev = messages[i - 1];
  if (prev?.role !== "toolResult") return true;
  return Number.isFinite(m.timestamp) && Number.isFinite(prev.timestamp) && m.timestamp - prev.timestamp > JOINS_WITHIN_MS;
}

// What a call sends: { kept, lead, state, rebuilt }; kept null means the whole conversation, as it is.
export function plan(messages, state, { exchanges = 2, limit = 40000, note = "" } = {}) {
  const starts = [];
  messages.forEach((m, i) => startsRun(messages, i) && starts.push(i));
  const atRunStart = starts.length > 0 && starts.at(-1) === messages.length - 1;
  const base = state?.base != null ? messages.findIndex((m) => m.role === "user" && keyOf(m) === state.base) : -1;
  if (base >= 0 && !(atRunStart && tokensOf(messages.slice(base)) > limit)) return { kept: messages.slice(base), lead: state.lead, state, rebuilt: false };
  // the first time: a conversation that fits is sent whole (nothing to cut, and its cache is the chat's own)
  if (base < 0 && !state && tokensOf(messages) <= limit) return { kept: null, state: null, rebuilt: false };
  const kept = windowed(messages, exchanges);
  if (!kept) return { kept: null, state: null, rebuilt: false };
  const next = { base: keyOf(kept[0]), lead: lead(note, messages.length - kept.length), at: new Date().toISOString() };
  return { kept, lead: next.lead, state: next, rebuilt: true };
}

export const windowFile = (sessions, file) => join(sessions, "notes", `${basename(String(file), ".jsonl")}.window.json`);
export function readWindow(sessions, file) {
  try {
    return JSON.parse(readFileSync(windowFile(sessions, file), "utf8"));
  } catch {
    return null;
  }
}

// How big the window is now, from the conversation's saved entries (the house asks before writing the note).
export function windowTokens(entries, state) {
  const msgs = entries.filter((e) => e?.type === "message" && e.message?.role !== "system").map((e) => e.message);
  const base = state?.base != null ? msgs.findIndex((m) => m.role === "user" && keyOf(m) === state.base) : 0;
  return tokensOf(msgs.slice(Math.max(0, base)));
}

// The runs after a time (his message's ms), as the note writer reads them, newest last, within a cap.
export function runsSince(entries, since = 0, cap = 12000) {
  const msgs = entries.filter((e) => e?.type === "message").map((e) => e.message);
  const runs = [];
  msgs.forEach((m, i) => {
    if (startsRun(msgs, i) && (m.timestamp || 0) > since) runs.push(i);
  });
  const texts = runs.map((start, k) => ({ at: msgs[start].timestamp || 0, text: lastRunText(msgs.slice(start, runs[k + 1] ?? msgs.length).map((message) => ({ type: "message", message }))) }));
  let out = texts.map((t) => t.text).join("\n\n");
  if (out.length > cap) out = "(earlier runs cut)\n" + out.slice(-cap);
  return { text: out, until: texts.at(-1)?.at || since };
}

// ---------------------------------------------------------------- the note and the switch
// Where a conversation's note of where things stand is kept: beside it, readable like everything else.
export const noteFile = (sessions, file) => join(sessions, "notes", `${basename(String(file), ".jsonl")}.md`);
export const freshFile = (sessions) => join(sessions, "notes", "fresh.json");

// The switch: off unless Sessions/notes/fresh.json says {"on": true} (28 Nov: on Inkling it re-read the
// whole prompt every reply; see docs/fresh-start.md); how many exchanges stay in view.
// mode "empty" (the default when on, 28 Nov): every message starts with only what the decision model loaded
// (house/context.mjs); mode "window": the window that holds still between rebuilds, below.
// "on_demand" (with empty, 29 Nov, Anoop: "a carpenter ... doesn't bring a tool list"): true ("all"), the prompt
// holds only a line and codemode, and its tools, his files, the team and the skills are found or loaded when
// needed; "files", only his files, the team and the skills are, and its tools are declared as before.
const onDemandOf = (v) => (v === true || v === "all" ? "all" : v === "files" ? "files" : false);
export function freshSettings(sessions) {
  try {
    const s = JSON.parse(readFileSync(freshFile(sessions), "utf8"));
    return { on: s.on === true, mode: s.mode === "window" ? "window" : "empty", onDemand: onDemandOf(s.on_demand), exchanges: Number.isInteger(s.exchanges) ? s.exchanges : 2, rebuildAt: Number(s.rebuild_at) > 0 ? Number(s.rebuild_at) : 40000, ...(Array.isArray(s.keep) ? { keep: s.keep.map(String) } : {}) };
  } catch {
    return { on: false, mode: "empty", onDemand: false, exchanges: 2, rebuildAt: 40000 };
  }
}

// ---------------------------------------------------------------- every message starts empty
// Is it on now? (the pi extensions ask before every run, to leave out of the prompt what changes)
export const emptyStartOn = (sessions) => {
  const s = freshSettings(sessions);
  return s.on && s.mode === "empty";
};
// ...and what of its prompt it brings in itself: "all", "files" or false (house/pi-ext/on-demand.ts, codemode.ts)
export const onDemandOn = (sessions) => {
  const s = freshSettings(sessions);
  return s.on && s.mode === "empty" ? s.onDemand : false;
};

// What the house loaded for the runs now (Sessions/notes/load-now.json): for each, the message it is
// for and the text to put in front of it, newest first. More than one is kept because a message can be
// decided while another run is going (29 Nov: a wake and his "Thanks!" in the same second), and a run
// that lost its load to the next message's fell back to reading the whole conversation.
const LOADS_KEPT = 6;
export const loadFile = (sessions) => join(sessions, "notes", "load-now.json");
export function writeLoad(sessions, load) {
  const f = loadFile(sessions);
  mkdirSync(join(sessions, "notes"), { recursive: true });
  const loads = [load, ...readLoads(sessions)].slice(0, LOADS_KEPT);
  writeFileSync(f + ".tmp", JSON.stringify({ loads }) + "\n");
  renameSync(f + ".tmp", f);
}
export function readLoads(sessions) {
  try {
    const j = JSON.parse(readFileSync(loadFile(sessions), "utf8"));
    return Array.isArray(j?.loads) ? j.loads : j?.block ? [j] : [];
  } catch {
    return [];
  }
}
export const readLoad = (sessions) => readLoads(sessions)[0] || null;

// A model call's messages: the run now (its first message and every step after), with what was loaded
// put in front of that first message. Null when there is no load for this run (the caller falls back).
// Within a run every call extends the one before, so the model's cache keeps the run.
const loadMatching = (list, m) => {
  const said = textOfMessage(m);
  return list.find(
    (l) =>
      l?.block &&
      l.for &&
      said.startsWith(String(l.for).slice(0, 200)) &&
      // the same words sent again later ("thanks") are a new run: a load is for the run it was made for
      !(m.timestamp && l.at && Math.abs(m.timestamp - Date.parse(l.at)) > 120000),
  );
};

// The run now: the index of its first message, and the load made for it (null if none). The house
// loads only for a message that starts a run, so a message with a load is a run's first; one without
// starts a run unless it came right after a tool's result (29 Nov: his "Thanks!" after deep research
// was taken as part of it, and the whole research run was read again, 98K tokens).
export function runNow(messages, loads) {
  const list = Array.isArray(loads) ? loads : loads ? [loads] : [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    const load = loadMatching(list, m);
    if (load) return { start: i, load };
    if (startsRun(messages, i)) return { start: i, load: null };
  }
  return { start: -1, load: null };
}

// `loads` is readLoads' list (or one load); the run takes the one made for its first message. With
// `fallback(older)`, a run that has none still starts empty, led by what fallback returns (`older`: how
// many messages came before it), never by the whole conversation.
export function emptyView(messages, loads, { fallback } = {}) {
  if (!Array.isArray(messages)) return null;
  const { start, load } = runNow(messages, loads);
  if (start < 0) return null;
  const first = messages[start];
  const block = load ? load.block : fallback ? fallback(messages.slice(0, start).filter((m) => m.role !== "system").length) : null;
  if (!block) return null;
  const content = typeof first.content === "string" ? [{ type: "text", text: first.content }] : first.content || [];
  return [{ ...first, content: [{ type: "text", text: block }, ...content] }, ...messages.slice(start + 1)];
}

// What the note has covered so far: his last run's time (ms) that went into it.
const noteMetaFile = (sessions, file) => join(sessions, "notes", `${basename(String(file), ".jsonl")}.note.json`);
export function noteCovered(sessions, file) {
  try {
    return JSON.parse(readFileSync(noteMetaFile(sessions, file), "utf8")).until || 0;
  } catch {
    return 0;
  }
}
export function noteCoveredUntil(sessions, file, until) {
  writeFileSync(noteMetaFile(sessions, file), JSON.stringify({ until }) + "\n");
}

export function writeNote(sessions, file, text) {
  const f = noteFile(sessions, file);
  mkdirSync(join(sessions, "notes"), { recursive: true });
  writeFileSync(f + ".tmp", text.trim() + "\n");
  renameSync(f + ".tmp", f);
}

export function readNote(sessions, file) {
  try {
    return readFileSync(noteFile(sessions, file), "utf8").trim();
  } catch {
    return "";
  }
}

// What the note writer is asked: the note so far and the run just finished, in words.
export function notePrompt(previous, run) {
  return `You keep a short note of where a conversation between Anoop and Glass House (his AI worker) stands, so that the next reply can carry on from it without the older messages.

Write the new note, at most 200 words, in plain lines: what Anoop is working on or asked for; what was done and found; what was decided; what is still open or waiting; and the names, numbers, files and links worth keeping. Carry forward what still matters from the previous note and drop what is finished and no longer needed. Write only the note.

The previous note:
${previous || "(none yet)"}

What happened since the previous note:
${run}`;
}

// The last run of a conversation, as the note writer reads it: his message, the tools it used, its reply.
export function lastRunText(entries) {
  const msgs = entries.filter((e) => e?.type === "message").map((e) => e.message);
  let start = -1;
  for (let i = msgs.length - 1; i >= 0; i--) {
    if (startsRun(msgs, i)) {
      start = i;
      break;
    }
  }
  if (start < 0) return "";
  const asked = textOf(msgs[start].content).slice(0, 2500);
  const tools = [];
  let reply = "";
  for (const m of msgs.slice(start + 1)) {
    if (m.role !== "assistant") continue;
    for (const c of m.content || []) if (c.type === "toolCall") tools.push(`${c.name} ${JSON.stringify(c.arguments || {}).slice(0, 120)}`);
    const t = textOf(m.content);
    if (t) reply = t;
  }
  return `Anoop (or the house): ${asked}\n${tools.length ? `Glass House used: ${tools.slice(0, 12).join("; ")}\n` : ""}Glass House replied: ${reply.slice(0, 3000)}`;
}
