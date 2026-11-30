// pi extension loaded by the house inside its computer: a fresh start for every reply, with recall (27 Nov,
// Anoop: each reply "builds its context through tool calls ... it has a custom summary yet when it replies
// it appears as if it has everything in context").
//
// Before each model call, the conversation it is sent is cut to the last two exchanges and the message
// now (with this run's own steps), led by the note of where things stand that the house writes after
// every reply (Sessions/notes/<conversation>.md). pi's prompt, the memory files and the tools stay at the
// head as always, so the model's cache keeps them. Nothing is removed from the conversation itself: the
// file keeps all of it, the apps show all of it, and recall_words and recall_meaning look up anything
// older, in this conversation and the ones before (house/recall.mjs, through the house).
//
// On: Sessions/notes/fresh.json with {"on": true}; off (the default), every call sees the whole conversation.
// With "mode": "empty" (the default when on, 28 Nov) every message starts with only what the house loaded for
// it (house/context.mjs, chosen by the decision model); "mode": "window" keeps the window below.
// The recall tools and load_context are there either way.
import { Type } from "typebox";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { emptyView, onDemandOn, plan, readLoads } from "../recall.mjs";
import { blockText, wakeText } from "../context.mjs";

const URL_ = process.env.GLASS_HOUSE_URL || "";
const SESSIONS = process.env.GLASS_HOUSE_SESSIONS || "";
const ME = process.env.GLASS_HOUSE_ME || "";

function settings() {
  try {
    const s = JSON.parse(readFileSync(join(SESSIONS, "notes", "fresh.json"), "utf8"));
    return { on: s.on === true, mode: s.mode === "window" ? "window" : "empty", exchanges: Number.isInteger(s.exchanges) ? s.exchanges : 2, rebuildAt: Number(s.rebuild_at) > 0 ? Number(s.rebuild_at) : 40000 };
  } catch {
    return { on: false, mode: "empty", exchanges: 2, rebuildAt: 40000 };
  }
}

function note(file: string | undefined) {
  if (!file || !SESSIONS) return "";
  try {
    return readFileSync(join(SESSIONS, "notes", `${basename(file, ".jsonl")}.md`), "utf8").trim();
  } catch {
    return "";
  }
}

const said = (r: any) => {
  const when = r.at ? new Date(r.at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
  return `${when}, ${r.who} (${r.file.slice(0, 10)} conversation):\n${r.text}`;
};

async function search(kind: string, p: any) {
  if (!URL_) throw new Error("Recall is not reachable from here.");
  const q = new URLSearchParams({ q: p.query || "", limit: String(Math.min(12, p.limit || 6)) });
  const r = await fetch(`${URL_}/api/recall/${kind}?${q}`, { signal: AbortSignal.timeout(60000) });
  const j: any = await r.json();
  if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
  const found = j.found || [];
  const text = found.length ? found.map((x: any, i: number) => `${i + 1}. ${said(x)}`).join("\n\n") : "Nothing found for that. Try other words, or the other search.";
  return { content: [{ type: "text", text }], details: { query: p.query, found: found.map((x: any) => ({ file: x.file, at: x.at, who: x.who })) } };
}

// Inkling keeps its fixed prompt ready (28 Nov, the inference session): its sliding-window layers can only
// resume a cached request within about 2K tokens of that request's end, so a rebuilt window can't start
// from a past turn's entry. One request that is exactly the fixed prompt (pi's system message and tools)
// with "." after it leaves an entry ending right there, and every rebuild then reads only its own tail
// (measured there: 71 s to 12.7 s). It is sent after a run ends, when the fixed prompt seen in that run's
// requests is new (the house started, a Me/ file or the tools changed), to the provider pi used, with
// pi's own address and key for it.
// what the warm-up did, one line each (Sessions/notes/recall.log), so it can be checked on disk
const say = (line: string) => {
  try {
    if (SESSIONS) appendFileSync(join(SESSIONS, "notes", "recall.log"), `${new Date().toISOString()} ${line}\n`);
  } catch {}
};
let lastFixed: { hash: string; payload: any; provider: string; baseUrl: string } | null = null;
let warmed = "";
function fixedOf(payload: any) {
  if (!payload || !Array.isArray(payload.messages) || payload.messages[0]?.role !== "system") return null;
  return createHash("sha256").update(JSON.stringify({ model: payload.model, system: payload.messages[0], tools: payload.tools ?? null })).digest("hex");
}
async function warm(ctx: any) {
  const seen = lastFixed;
  if (!seen || seen.hash === warmed) return;
  warmed = seen.hash;
  try {
    // pi's own key for the provider (its "!command" or variable resolved) and the model's own address
    const key = await ctx?.modelRegistry?.getApiKeyForProvider?.(seen.provider);
    const auth = { apiKey: key, headers: ctx?.model?.headers || {} };
    const base = String(seen.baseUrl || ctx?.model?.baseUrl || "").replace(/\/$/, "");
    if (!base) throw new Error("no address for the provider");
    const { stream: _s, stream_options: _o, max_completion_tokens: _m, ...rest } = seen.payload;
    const body = { ...rest, messages: [seen.payload.messages[0], { role: "user", content: "." }], max_tokens: 1, stream: false };
    const r = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(auth?.apiKey ? { Authorization: `Bearer ${auth.apiKey}` } : {}), ...(auth?.headers || {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(600000),
    });
    if (!r.ok) throw new Error(`the provider said ${r.status}: ${(await r.text()).slice(0, 200)}`);
    say(`warmed ${seen.provider} fixed prompt ${seen.hash.slice(0, 12)} (${JSON.stringify(seen.payload.messages[0]).length} chars of system, ${seen.payload.tools?.length || 0} tools)`);
  } catch (e: any) {
    warmed = ""; // tried again after the next run
    say(`warm-up failed: ${e?.message || e}`);
  }
}

export default function (pi: any) {
  pi.on("before_provider_request", (event: any, ctx: any) => {
    if (!settings().on) return undefined;
    // a model served on this Mac (a cloud provider keeps its own prompt cache)
    const m = ctx?.model;
    if (m?.api !== "openai-completions" || !/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(String(m?.baseUrl || ""))) {
      if (!lastFixed) say(`not warmed: the model is ${m?.provider}/${m?.id} (${m?.api}, ${m?.baseUrl})`);
      return undefined;
    }
    const provider = m.provider;
    const hash = fixedOf(event.payload);
    if (!hash) say(`not warmed: the request has no leading system message (${event.payload?.messages?.[0]?.role})`);
    if (hash && hash !== lastFixed?.hash) lastFixed = { hash, payload: event.payload, provider, baseUrl: m.baseUrl };
    return undefined;
  });
  pi.on("agent_end", (_event: any, ctx: any) => {
    if (settings().on) warm(ctx);
  });

  // pi compacts a conversation that nears the model's window by summarising all of it in one call, before
  // the next reply. With a fresh start on, no call is sent the whole conversation (each is built from the
  // run or the window, below), and the conversation is kept outside pi (the file, recall, the note), so
  // that summary would never be read: 29 Nov, his "thanks all good!" in the 24 Nov conversation (310K
  // tokens when it was last sent whole) waited behind Inkling summarising 131K tokens. So no compaction
  // at all while it is on (Anoop: "we have to disable that compact setting"); a run that outgrows the
  // model ends with the house saying it ran out of room (house/room.mjs).
  pi.on("session_before_compact", (event: any) => {
    if (!settings().on) return undefined;
    say(`compaction skipped (${event?.reason}): with a fresh start no call is sent the whole conversation`);
    return { cancel: true };
  });

  // The window holds still between rebuilds (house/recall.mjs, plan): its start and lead are kept beside
  // the conversation, so every call until the next rebuild extends the one before and the cache keeps it.
  pi.on("context", (event: any, ctx: any) => {
    const s = settings();
    if (!s.on) return undefined;
    // every message starts empty (28 Nov): the run now, led by what the house loaded for it
    if (s.mode === "empty") {
      // a run without its load still starts empty: how it wakes and the head line, nothing loaded
      // (it loads what it needs itself); the window would be the whole conversation again
      const bare = (older: number) => (say("no load for this run: it starts with nothing loaded"), blockText([], older, wakeText(ME), { onDemand: onDemandOn(SESSIONS) }));
      const view = emptyView(event.messages, readLoads(SESSIONS), { fallback: bare });
      if (view) return { messages: view };
      say("no run in these messages: the window instead");
    }
    const file = ctx?.sessionManager?.getSessionFile?.();
    const stateFile = file && SESSIONS ? join(SESSIONS, "notes", `${basename(file, ".jsonl")}.window.json`) : null;
    let state = null;
    try {
      state = stateFile ? JSON.parse(readFileSync(stateFile, "utf8")) : null;
    } catch {}
    const p = plan(event.messages, state, { exchanges: s.exchanges, limit: s.rebuildAt, note: note(file) });
    if (!p.kept) return undefined;
    if (p.rebuilt && stateFile) {
      mkdirSync(join(SESSIONS, "notes"), { recursive: true });
      writeFileSync(stateFile + ".tmp", JSON.stringify(p.state) + "\n");
      renameSync(stateFile + ".tmp", stateFile);
    }
    const kept = [...p.kept];
    const first = kept[0];
    const content = typeof first.content === "string" ? [{ type: "text", text: first.content }] : first.content || [];
    kept[0] = { ...first, content: [{ type: "text", text: p.lead }, ...content] };
    return { messages: kept };
  });

  pi.registerTool({
    name: "load_context",
    label: "Load context",
    description:
      "Load something into view that this message didn't start with: one of Anoop's files (Me/soul.md, Me/about-anoop.md, Me/what-i-know.md, Me/things-i-got-wrong.md, Me/dreams.md and the rest of Me/, or a watch's notes in Watches/), what is in his Library (\"the library\"), which model does which job (\"the models\"), your team (\"the team\"), your skills (\"the skills\"), the note of where this conversation stands, or more of the recent talk (\"recent 4\"). Call it with no name to list what there is.",
    parameters: Type.Object({ name: Type.Optional(Type.String({ description: 'what to load: "Me/what-i-know.md", "the note", "recent 4", "recall" (with query)' })), query: Type.Optional(Type.String({ description: "for recall: what to look for" })) }),
    async execute(_id: string, p: any) {
      if (!URL_) throw new Error("The house is not reachable from here.");
      const q = new URLSearchParams({ what: p.name || "", q: p.query || "" });
      const r = await fetch(`${URL_}/api/context?${q}`, { signal: AbortSignal.timeout(60000) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      const text = j.text ?? `You can load: ${(j.available || []).join(", ")}.`;
      return { content: [{ type: "text", text }], details: { name: p.name || null } };
    },
  });

  pi.registerTool({
    name: "recall_words",
    label: "Recall (words)",
    description:
      "Look up something said earlier, by its exact words: a name, number, code, file, link or phrase. Searches this conversation's older messages (not shown to you) and earlier conversations. Returns the best passages with when and who.",
    parameters: Type.Object({ query: Type.String({ description: "the words to find" }), limit: Type.Optional(Type.Number({ description: "how many, default 6" })) }),
    execute: (_id: string, p: any) => search("words", p),
  });

  pi.registerTool({
    name: "recall_meaning",
    label: "Recall (meaning)",
    description:
      "Look up something said earlier by what it was about, in loose words (\"the inference engine from the Reddit watch\", \"what we decided about the voice\"). Searches this conversation's older messages (not shown to you) and earlier conversations. Returns the best passages with when and who.",
    parameters: Type.Object({ query: Type.String({ description: "what it was about" }), limit: Type.Optional(Type.Number({ description: "how many, default 6" })) }),
    execute: (_id: string, p: any) => search("meaning", p),
  });
}
