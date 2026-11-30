// Every pi event goes to every open page. The events of the run in progress are kept, so a page
// that opens (or reloads) mid-run is sent the conversation from the file up to the run's start,
// then the run so far, then the live stream: the same conversation a page that watched from the
// start has.
export class Relay {
  constructor() {
    this.clients = new Set();
    this.run = null;
    // the run's pictures, by address (keep below): kept until the next run, for pages still showing it
    this.pictures = new Map();
  }

  // Called just before the prompt is written to pi, so every entry pi appends for this run has a
  // later timestamp than startedAt.
  beginRun() {
    this.run = { startedAt: Date.now(), events: [] };
    this.pictures = new Map();
    return this.run;
  }

  endRun() {
    const r = this.run;
    this.run = null;
    return r;
  }

  event(ev) {
    if (!this.run && ev.type === "agent_start") this.beginRun();
    if (this.run) keep(this.run.events, ev, this.pictures);
    this.broadcast({ kind: "pi", ev });
  }

  // Snapshot and registration happen in one tick, so no event falls between them.
  join(client, snapshot) {
    client.send(snapshot);
    this.clients.add(client);
  }

  leave(client) {
    this.clients.delete(client);
  }

  // written out once for all pages (a snapshot is large; each page used to be sent its own copy)
  broadcast(msg) {
    let line;
    for (const c of this.clients) c.send(msg, (line ??= JSON.stringify(msg)));
  }
}

// ---------------------------------------------------------------- the run so far, kept small
// pi's events repeat a great deal: every piece of thinking is an event of its own, and a message
// comes whole at its start, at its end and again at the turn's end. One 10-minute run on 29 Nov was
// 17,344 events, 12 MB of a 26 MB snapshot: the phone took seconds to fetch it and was stuck while it
// read it. What is kept is what a page needs to draw the same conversation (page/conversation.js
// apply): pieces of the same kind in a row joined into one; a message once it is whole, the events
// that built it dropped; a tool's latest progress only; no turn or run ends (nothing is drawn from
// them).
// The house's own readers of the run (the reply at its end, house/room.mjs) read whole messages,
// which are kept as they are; a tool's result is kept short, as the history is (slim below).
// (agent_end repeats every message of the run)
const UNDRAWN = new Set(["turn_start", "turn_end", "agent_end"]);
const PIECES = new Set(["text_delta", "thinking_delta", "toolcall_delta"]);
export function keep(events, ev, pictures = new Map()) {
  if (UNDRAWN.has(ev.type)) return;
  if (ev.type === "message_update") {
    const e = ev.assistantMessageEvent;
    const last = events.at(-1);
    const le = last?.type === "message_update" ? last.assistantMessageEvent : null;
    if (e && PIECES.has(e.type) && le?.type === e.type && (le.contentIndex ?? 0) === (e.contentIndex ?? 0)) {
      events[events.length - 1] = { ...last, ...(ev.usage ? { usage: ev.usage } : {}), assistantMessageEvent: { ...le, delta: (le.delta || "") + (e.delta || "") } };
      return;
    }
    events.push(ev);
    return;
  }
  if (ev.type === "message_end") {
    const role = ev.message?.role;
    // the page replaces what its start and pieces built with the whole message: they need not be
    // kept, only where the message began (its place in the conversation)
    const i = events.findLastIndex((x) => x.type === "message_start" && x.message?.role === role);
    if (i >= 0) {
      events[i] = { type: "message_start", message: { role, content: [] } };
      if (role === "assistant") for (let j = events.length - 1; j > i; j--) if (events[j].type === "message_update") events.splice(j, 1);
    }
    events.push(role === "toolResult" ? { ...ev, message: shortResult(ev.message, pictures) } : ev);
    return;
  }
  if (ev.type === "tool_execution_update") {
    const i = events.findLastIndex((x) => x.type === "tool_execution_update" && x.toolCallId === ev.toolCallId);
    if (i >= 0) events.splice(i, 1);
    events.push(ev);
    return;
  }
  if (ev.type === "tool_execution_end") {
    for (let j = events.length - 1; j >= 0; j--) if (events[j].type === "tool_execution_update" && events[j].toolCallId === ev.toolCallId) events.splice(j, 1);
    const result = ev.result && typeof ev.result === "object" ? shortResult(ev.result, pictures) : ev.result;
    events.push(result?.cut ? { ...ev, result, cut: true } : { ...ev, result });
    return;
  }
  events.push(ev);
}

// A tool's result as a run keeps it: its long texts cut (slim), its pictures by address. A picture
// read from a file came twice, in content and structuredContent (170 KB a read); the page uses
// neither copy of structuredContent.
function shortResult(r, pictures) {
  let n = pictures.size;
  const away = (data, mimeType) => {
    const k = `r${n++}`;
    pictures.set(k, { type: mimeType || "image/png", data });
    return `/api/picture?run=${k}`;
  };
  const content = Array.isArray(r.content) ? r.content.map((c) => (c?.type === "image" && c.data ? { type: "image", mimeType: c.mimeType, src: away(c.data, c.mimeType) } : c)) : r.content;
  let details = r.details;
  if (details?.after) details = { ...details, after: undefined, afterSrc: away(details.after, "image/jpeg") };
  const { structuredContent, ...rest } = r;
  // a tool's result (tool_execution_end) is slimmed as its message would be
  return slim({ ...rest, role: r.role || "toolResult", content, details });
}

// ---------------------------------------------------------------- the history in a snapshot
// The history part of a snapshot: messages from the file, minus those the live run wrote.
export function historyBefore(branchEntries, run) {
  const cut = run ? run.startedAt : Infinity;
  return branchEntries
    .filter((e) => e.type === "message" && Date.parse(e.timestamp) < cut)
    .map((e) => ({ ...e.message, entryId: e.id, at: e.timestamp }));
}

// Pictures in the history (what look saw, the screen after an action) go by address, not inline:
// they were most of a snapshot's size (1.5 of 2.4 MB in one conversation), sent again on every
// open and reconnect and decoded even in closed steps. The page fetches one when its step opens
// (GET /api/picture). The file is never changed.
export function lighten(messages, file) {
  const at = (id, k) => `/api/picture?f=${encodeURIComponent(String(file || "").split("/").pop())}&e=${encodeURIComponent(id)}&k=${k}`;
  return messages.map((m) => {
    if (m.role !== "toolResult" || !m.entryId) return m;
    let changed = false;
    const content = Array.isArray(m.content)
      ? m.content.map((c, i) => (c?.type === "image" && c.data ? ((changed = true), { type: "image", mimeType: c.mimeType, src: at(m.entryId, `c${i}`) }) : c))
      : m.content;
    let details = m.details;
    if (details?.after) {
      changed = true;
      details = { ...details, after: undefined, afterSrc: at(m.entryId, "after") };
    }
    return changed ? { ...m, content, details } : m;
  });
}

// What the page reads of a message, and no more: long texts it shows only inside a closed fold (what
// a tool returned, the code it ran, its thinking) cut to their start, and `cut` set so the page asks
// for the whole message when that fold is opened (GET /api/full). His words and its replies are
// whole: they are always on the screen. A system message is only its place.
// (the start shows while the whole is fetched; a step's line and a thought's are their first lines)
export const CUT = 800;
const FIELDS = ["role", "content", "entryId", "at", "timestamp", "toolCallId", "toolName", "isError", "stopReason", "errorMessage", "model", "provider", "durationMs", "n"];
// the parts of a tool's details the page draws: a card, a plan, a question before deep research, a
// specialist's run, the screen after an action
const DETAILS = ["card", "plan", "researchAsk", "specialist", "afterSrc"];
export function slim(m) {
  const out = {};
  for (const k of FIELDS) if (m[k] !== undefined) out[k] = m[k];
  if (m.role === "system") return { role: "system", entryId: m.entryId, at: m.at, n: m.n };
  let cut = false;
  const short = (v) => {
    if (typeof v === "string") return v.length > CUT ? ((cut = true), `${v.slice(0, CUT)}…`) : v;
    if (Array.isArray(v)) return v.map(short);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(x)]));
    return v;
  };
  if (m.role === "toolResult") {
    out.content = Array.isArray(m.content) ? m.content.map((c) => (c?.type === "text" ? { ...c, text: short(c.text) } : c)) : short(m.content);
    if (m.details) {
      const d = {};
      for (const k of DETAILS) if (m.details[k] !== undefined) d[k] = k === "specialist" ? short(m.details[k]) : m.details[k];
      out.details = d;
    }
  } else if (m.role === "assistant" && Array.isArray(m.content)) {
    out.content = m.content.map((c) => (c?.type === "thinking" ? { ...c, thinking: short(c.thinking) } : c?.type === "toolCall" ? { ...c, arguments: short(c.arguments) } : c));
  }
  if (cut) out.cut = true;
  return out;
}

// The latest part of the history: from the start of a request, about `bytes` of it, each message
// slimmed and numbered (n: its place in the whole history, for the part before to be asked for and
// joined on). A request is never cut in two, so the part may be larger. The house's notes come with
// their places moved to match.
// A conversation goes on for days (1,459 messages, 6.3 MB, since 24 Nov in one on 29 Nov); every
// page was sent all of it on opening and after every run, and drew all of it.
export const WINDOW_BYTES = 600_000;
export function windowed(messages, notes = [], { bytes = WINDOW_BYTES } = {}) {
  // slimmed from the end back, only as far as the part goes
  const out = [];
  let i = messages.length;
  let size = 0;
  while (i > 0 && (size < bytes || !startsRequest(messages, i))) {
    const m = slim({ ...messages[--i], n: i });
    size += JSON.stringify(m).length;
    out.push(m);
  }
  return {
    messages: out.reverse(),
    from: i,
    notes: (notes || []).filter((x) => x.at >= i).map((x) => ({ ...x, at: x.at - i })),
  };
}

// his message, not one sent while a run worked (right after a tool's answer, a steer)
function startsRequest(list, i) {
  if (i >= list.length) return false;
  if (list[i].role !== "user") return false;
  for (let j = i - 1; j >= 0; j--) if (list[j].role !== "system") return list[j].role !== "toolResult";
  return true;
}

// Code mode's inner calls (the house's own record of them, house/server.mjs keepInner) for the
// calls in these messages and this run only, slimmed like a tool's result.
const SPECIALIST_CUT = 300;
export function innerFor(inner, messages, runEvents = []) {
  const ids = new Set();
  for (const m of messages) if (m.role === "assistant") for (const c of m.content || []) if (c?.type === "toolCall") ids.add(c.id);
  for (const ev of runEvents) if (ev.type === "tool_execution_start") ids.add(ev.toolCallId);
  return (inner || [])
    .filter((r) => ids.has(r.parent))
    .map((r) => {
      let cut = false;
      const short = (n) => (v) => {
        if (typeof v === "string") return v.length > n ? ((cut = true), `${v.slice(0, n)}…`) : v;
        if (Array.isArray(v)) return v.map(short(n));
        if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, short(n)(x)]));
        return v;
      };
      // a specialist's run inside a script shows two folds deep, a line per step: its texts shorter still
      const out = { ...r, output: short(CUT)(r.output), args: short(CUT)(r.args), ...(r.specialist ? { specialist: short(SPECIALIST_CUT)(r.specialist) } : {}) };
      return cut ? { ...out, cut: true } : out;
    });
}
