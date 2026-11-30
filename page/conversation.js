// The conversation as the page shows it, built from pi's own records: messages from the session
// file (history) and pi's live events (the run in progress). Runs in the browser and in the house's
// tests, so it imports nothing.

export const textOf = (content) =>
  typeof content === "string" ? content : (content || []).filter((c) => c.type === "text").map((c) => c.text).join("");

const outputOf = (result) => {
  if (!result) return "";
  if (typeof result === "string") return result;
  return (result.content || []).map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[image]" : "")).join("");
};

// The pictures a screen step carries: what look saw (sent to the model), and the screen after an
// action (kept for this page only, in the result's details).
export const picturesOf = (result) => {
  if (!result || typeof result === "string") return [];
  const out = [];
  // inline from a live run, or by address from a snapshot's history (house/relay.mjs lighten)
  for (const c of result.content || []) if (c.type === "image" && (c.data || c.src)) out.push(c.src || `data:${c.mimeType || "image/png"};base64,${c.data}`);
  if (result.details?.after) out.push(`data:image/jpeg;base64,${result.details.after}`);
  else if (result.details?.afterSrc) out.push(result.details.afterSrc);
  return out;
};

const toMs = (t) => (t == null ? null : typeof t === "number" ? t : Date.parse(t) || null);

export class Conversation {
  constructor() {
    this.messages = [];
    this.exec = new Map(); // toolCallId -> live tool execution
    this.notes = [];
    this.decisions = []; // the decision model's, per run (house/decide.mjs)
    this.from = 0; // messages of the history before the first one here
  }

  static from(snapshot) {
    const c = new Conversation();
    // the snapshot carries the latest part of the history (house/relay.mjs windowed); `from` is how
    // many messages come before it, asked for when he scrolls up to them (prepend)
    c.from = snapshot.from || 0;
    for (const m of snapshot.history || []) c.messages.push(m);
    for (const n of snapshot.notes || []) c.notes.push({ at: n.at, text: n.text });
    c.innerFrom(snapshot.inner);
    // specialists' runs as the house kept them while they ran (one whose answer pi never got still shows)
    for (const [id, run] of Object.entries(snapshot.specialists || {})) c.exec.set(id, { id, name: "hand_over", status: run.status === "running" ? "error" : run.status, specialist: run, output: "" });
    for (const ev of snapshot.run?.events || []) c.apply(ev);
    c.decisions = snapshot.decisions || [];
    return c;
  }

  // code mode's inner calls, as the house kept them (outputs are not in pi's file); `cut` when a long
  // text in one was cut short (asked for whole when its step is opened)
  innerFrom(inner) {
    for (const r of inner || []) if (!this.exec.has(r.id)) this.exec.set(r.id, { id: r.id, name: r.name, args: r.args, parent: r.parent, status: r.isError ? "error" : "ok", output: r.output, durationMs: r.durationMs, specialist: r.specialist, card: r.card, researchAsk: r.researchAsk, plan: r.plan, cut: !!r.cut });
  }

  // The part of the history before this one (GET /api/history): its messages go first, and the house's
  // notes move with them.
  prepend(part) {
    const older = part.messages || [];
    for (const n of this.notes) n.at += older.length;
    this.notes.unshift(...(part.notes || []).map((n) => ({ at: n.at, text: n.text })));
    this.messages.unshift(...older);
    this.innerFrom(part.inner);
    const seen = new Set(this.decisions.map((d) => `${d.at}|${d.message}`));
    this.decisions = [...(part.decisions || []).filter((d) => !seen.has(`${d.at}|${d.message}`)), ...this.decisions];
    this.from = part.from || 0;
  }

  // A new snapshot of the same conversation carries its latest part only: the part before it that this
  // page had already fetched (he scrolled up to it) is kept, if the two meet.
  keepEarlier(old) {
    if (!(old.from < this.from)) return;
    const k = old.messages.findIndex((m) => m.n === this.from);
    if (k <= 0) return;
    const inner = [...old.exec.values()].filter((x) => x.parent && !this.exec.has(x.id));
    this.prepend({ messages: old.messages.slice(0, k), notes: old.notes.filter((n) => n.at < k), from: old.from });
    for (const x of inner) this.exec.set(x.id, x);
  }

  // A message or inner call whose long texts were cut, now whole (GET /api/full): "e:<entry id>" a
  // message of the history, "call:<tool call id>" a tool's result, "inner:<id>" a script's call.
  fill(key, data) {
    const i = key.indexOf(":");
    const kind = key.slice(0, i);
    const id = key.slice(i + 1);
    if (kind === "inner" && data?.inner) {
      const x = this.exec.get(id);
      if (!x) return false;
      Object.assign(x, { output: data.inner.output, args: data.inner.args, specialist: data.inner.specialist ?? x.specialist, cut: false });
      return true;
    }
    const m = data?.message;
    if (!m) return false;
    const j = kind === "e" ? this.messages.findIndex((x) => x.entryId === id) : kind === "call" ? this.messages.findLastIndex((x) => x.role === "toolResult" && x.toolCallId === id) : -1;
    if (j < 0) return false;
    const was = this.messages[j];
    this.messages[j] = { ...m, entryId: was.entryId ?? m.entryId, at: was.at ?? m.at, n: was.n, live: was.live };
    return true;
  }

  // What the decision model decided for the run his message started (on Auto, house/decide.mjs): the
  // decision kept for those words, closest in time to the message (a message still on its way has no
  // time yet, and takes the latest).
  decisionFor(m) {
    if (!m || !this.decisions?.length) return null;
    const said = withoutHint(textOf(m.content)).slice(0, 200);
    const t = whenOf(m);
    let best = null;
    for (const d of this.decisions) {
      if (d.message !== said) continue;
      const dt = t != null ? Math.abs(Date.parse(d.at) - t) : 0;
      if (dt > 120000) continue;
      if (!best || dt <= best.dt) best = { d, dt };
    }
    return best?.d || null;
  }

  lastOf(role) {
    for (let i = this.messages.length - 1; i >= 0; i--) if (this.messages[i].role === role) return this.messages[i];
    return null;
  }

  apply(ev) {
    switch (ev.type) {
      case "house_prompt":
        this.messages.push({ role: "user", content: [{ type: "text", text: ev.text }], pending: true });
        break;
      case "message_start": {
        const m = structuredClone(ev.message);
        m.live = true;
        if (m.role === "assistant") m.content = m.content || [];
        const pend = m.role === "user" ? this.messages.findLastIndex((x) => x.pending) : -1;
        if (pend >= 0) this.messages[pend] = m;
        else this.messages.push(m);
        break;
      }
      case "message_update": {
        const m = this.lastOf("assistant");
        const e = ev.assistantMessageEvent;
        if (!m || !e) break;
        const i = e.contentIndex ?? 0;
        if (e.type === "text_start") m.content[i] = { type: "text", text: "" };
        else if (e.type === "text_delta") (m.content[i] ??= { type: "text", text: "" }).text += e.delta;
        else if (e.type === "text_end" && e.content != null) m.content[i] = { type: "text", text: e.content };
        else if (e.type === "thinking_start") m.content[i] = { type: "thinking", thinking: "" };
        else if (e.type === "thinking_delta") (m.content[i] ??= { type: "thinking", thinking: "" }).thinking += e.delta;
        else if (e.type === "thinking_end" && e.content != null) m.content[i] = { type: "thinking", thinking: e.content };
        else if (e.type === "toolcall_start") m.content[i] = { type: "toolCall", id: e.id, name: e.toolName, arguments: {}, typing: "" };
        else if (e.type === "toolcall_delta") (m.content[i] ??= { type: "toolCall", arguments: {}, typing: "" }).typing += e.delta || "";
        else if (e.type === "toolcall_end" && e.toolCall) m.content[i] = e.toolCall;
        if (ev.usage) m.usage = ev.usage;
        break;
      }
      case "message_end": {
        // pi's final message is the record; replace what the deltas built
        const i = this.messages.findLastIndex((x) => x.role === ev.message.role);
        if (i >= 0) this.messages[i] = { ...structuredClone(ev.message), entryId: this.messages[i].entryId };
        else this.messages.push(structuredClone(ev.message));
        break;
      }
      case "tool_execution_start":
        this.exec.set(ev.toolCallId, { id: ev.toolCallId, name: ev.toolName, args: ev.args, parent: ev.parentToolCallId, status: "running", output: "", started: Date.now() });
        break;
      case "tool_execution_update": {
        const x = this.exec.get(ev.toolCallId);
        if (x) {
          x.output = outputOf(ev.partialResult) || x.output;
          // a specialist's run (hand_over): its stream so far
          if (ev.partialResult?.details?.specialist) x.specialist = ev.partialResult.details.specialist;
        }
        break;
      }
      case "tool_execution_end": {
        const x = this.exec.get(ev.toolCallId) || { id: ev.toolCallId, name: ev.toolName, args: ev.args, parent: ev.parentToolCallId };
        Object.assign(x, { status: ev.isError ? "error" : "ok", output: outputOf(ev.result), pictures: picturesOf(ev.result), durationMs: ev.durationMs, card: ev.result?.details?.card, plan: ev.result?.details?.plan, researchAsk: ev.result?.details?.researchAsk, cut: !!ev.cut });
        if (ev.result?.details?.specialist) x.specialist = ev.result.details.specialist;
        this.exec.set(ev.toolCallId, x);
        break;
      }
      case "house_note":
        // the house's own words in the chat (a run it would not start, or stopped)
        this.notes.push({ at: this.messages.length, text: ev.text });
        break;
      case "house_pi_exited":
        this.notes.push({ at: this.messages.length, text: "pi stopped unexpectedly and is starting again." });
        break;
    }
  }

  // Blocks to draw, in order. Each run (a request and its answer) ends with the files it touched.
  blocks({ streaming = false } = {}) {
    const out = [];
    const results = new Map();
    for (const m of this.messages) if (m.role === "toolResult") results.set(m.toolCallId, m);
    // each step's own calls, found once (looked up per step, all of them were read for every step on
    // every draw: thousands of calls in a long conversation, many times a second while it streamed)
    const kids = this.kidsIndex();
    let runCalls = [];
    let prev = null;
    let answered = true; // the current run reached a final answer (or was marked stopped)
    const flush = () => {
      const files = filesTouched(runCalls, results);
      if (files.length) out.push({ type: "files", files });
      runCalls = [];
    };
    const cards = []; // cards drawn so far; a request after one means it was answered
    const notesAt = (i) => this.notes.filter((n) => n.at === i).forEach((n) => out.push({ type: "note", text: n.text }));
    // each finished run ends with the time it took (TT-2), under its reply and the files it touched
    const spanEnds = new Map(runSpans(this.messages).map((s) => [s.to, s]));
    let lastIdx = -1;
    const took = () => {
      const s = spanEnds.get(lastIdx);
      if (s?.ms != null) out.push({ type: "took", ms: s.ms, key: `took:${s.from}`, decision: this.decisionFor(this.messages[s.from]) });
    };
    this.messages.forEach((m, idx) => {
      notesAt(idx);
      if (m.role === "user") {
        const steer = prev && prev.role === "toolResult";
        if (!steer && prev) {
          // a run that never got its answer (pi was killed mid-run) shows as stopped
          if (!answered) out.push({ type: "stopped" });
          flush();
          took();
        }
        if (!steer) answered = false;
        const said = textOf(m.content);
        // a run it started itself (house/wake.mjs): why it woke is a quiet line, not his message
        const woke = said.match(/^\[woke:\s*([^\]]*)\]/);
        if (woke) {
          out.push({ type: "woke", reason: woke[1].trim(), text: said, at: m.at || m.timestamp || null, key: m.entryId || `u${idx}` });
          return;
        }
        // it carries on by itself (house/keep-going.mjs): a quiet line, not his message
        const keep = said.match(/^\[keep going:\s*([^\]]*)\]\s*/);
        if (keep) {
          // the house sent it back (house/keep-going.mjs): for the reason its check gave him, if it gave one
          const house = keep[1].trim().match(/^the house(?:\s*—\s*(.+))?$/);
          const text = house ? house[1] || "Sent back to work: its reply said it would carry on." : `Carrying on: ${said.slice(keep[0].length).split(/(?<=[.!?])\s/)[0].slice(0, 200)}`;
          out.push({ type: "rnote", text, at: m.at || m.timestamp || null, key: m.entryId || `u${idx}` });
          return;
        }
        // deep research (Stage 15): his question shows as he asked it; what the house told pi with
        // it stays in pi's file. The house's own word mid-research ("the time is up") is a quiet line.
        const deep = said.match(/^\[deep research:\s*([^\]]*)\]\s*/);
        if (deep) {
          if (/^the house$/.test(deep[1].trim())) {
            out.push({ type: "rnote", text: said.slice(deep[0].length).split(/(?<=\.)\s/)[0], at: m.at || m.timestamp || null, key: m.entryId || `u${idx}` });
            return;
          }
          if (/resumed/.test(deep[1])) {
            out.push({ type: "rnote", text: "Picked up again after a restart.", at: m.at || m.timestamp || null, key: m.entryId || `u${idx}` });
            return;
          }
          for (const c of cards.splice(0)) c.answered = true;
          const [effort, minutes] = deep[1].split(",").map((x) => x.trim());
          out.push({ type: "user", text: said.slice(deep[0].length).split("\n\n")[0], research: { effort, minutes: parseInt(minutes) || null }, pending: !!m.pending, key: m.entryId || `u${idx}` });
          return;
        }
        for (const c of cards.splice(0)) c.answered = true;
        out.push({ type: "user", text: withoutHint(said), pending: !!m.pending, key: m.entryId || `u${idx}` });
      } else if (m.role === "assistant") {
        const content = m.content || [];
        content.forEach((c, i) => {
          const key = `${m.entryId || `a${idx}`}:${i}`;
          if (c.type === "thinking" && c.thinking?.trim()) {
            const answered = content.slice(i + 1).some((x) => (x.type === "text" && x.text) || x.type === "toolCall");
            out.push({ type: "thinking", text: c.thinking, live: !!m.live && !answered, key, need: m.cut && m.entryId ? [`e:${m.entryId}`] : [] });
          } else if (c.type === "text" && c.text) out.push({ type: "text", text: c.text, live: !!m.live, key });
          else if (c.type === "toolCall") {
            runCalls.push(c);
            const st = this.step(c, results, kids);
            // when the call was asked for (the message carrying it was written), for the fold's time
            st.startAt = toMs(m.at ?? m.timestamp);
            // what to ask for whole when it is opened: the code it ran, what came back
            if (m.cut && m.entryId) st.need.push(`e:${m.entryId}`);
            // a card that was shown is drawn in place of its step; one that failed stays a step
            const own = cardOf(st);
            if (own) {
              if (own.type === "card") cards.push(own);
              out.push(own);
            } else {
              out.push(st);
              // the cards a script put in front of him, after it (30 Nov: with its tools found on
              // demand every call is in a script, and a research card it made was never drawn)
              for (const k of st.children || []) {
                const card = cardOf(k);
                if (!card) continue;
                if (card.type === "card") cards.push(card);
                out.push(card);
              }
            }
          }
        });
        if (m.stopReason === "aborted") out.push({ type: "stopped" });
        else if (m.stopReason === "error") {
          // pi retries failed calls; the same error several times in a row is shown once
          const text = plainError(m.errorMessage);
          const last = out.at(-1);
          if (last?.type === "error" && last.text === text) last.times = (last.times || 1) + 1;
          else out.push({ type: "error", text });
        }
        if (["stop", "length", "error", "aborted"].includes(m.stopReason)) answered = true;
      }
      if (m.role !== "system") (prev = m), (lastIdx = idx);
    });
    notesAt(this.messages.length);
    if (!streaming) flush(), took();
    return out;
  }

  kidsIndex() {
    const kids = new Map();
    for (const e of this.exec.values()) if (e.parent) (kids.get(e.parent) || kids.set(e.parent, []).get(e.parent)).push(e);
    return kids;
  }

  step(call, results, kids = this.kidsIndex()) {
    const x = this.exec.get(call.id);
    const r = results.get(call.id);
    // a script's own calls; a specialist's run among them keeps its stream nested under it
    const children = (kids.get(call.id) || []).map((e) => ({ type: "step", id: e.id, name: e.name, args: e.args, output: e.output, status: e.status, durationMs: e.durationMs, specialist: e.specialist, card: e.card, researchAsk: e.researchAsk, plan: e.plan, children: specialistSteps(e.specialist), need: e.cut ? [`inner:${e.id}`] : [] }));
    let status = "running";
    if (r) status = r.isError ? "error" : "ok";
    else if (x?.status) status = x.status;
    else if (!x && call.typing == null) status = "waiting";
    return {
      type: "step",
      id: call.id,
      name: call.name,
      args: call.arguments ?? x?.args,
      typing: call.typing,
      output: r ? outputOf(r) : x?.output || "",
      pictures: r ? picturesOf(r) : x?.pictures || [],
      status,
      durationMs: r?.durationMs ?? x?.durationMs,
      endAt: toMs(r?.at ?? r?.timestamp),
      card: r?.details?.card ?? x?.card,
      plan: r?.details?.plan ?? x?.plan,
      researchAsk: r?.details?.researchAsk ?? x?.researchAsk,
      specialist: r?.details?.specialist ?? x?.specialist,
      children: children.length ? children : specialistSteps(r?.details?.specialist ?? x?.specialist),
      need: r?.cut || (!r && x?.cut) ? [`call:${call.id}`] : [],
    };
  }
}

// What a step puts in front of him, if it did and it worked: a card it showed, a question card before
// deep research (DR-12, drawn from its file as it is now), or a plan (Stage 16, likewise). One that
// failed stays a step.
export function cardOf(st) {
  if (st?.status !== "ok") return null;
  if (st.card) return { type: "card", id: st.id, card: st.card, answered: false };
  if (st.researchAsk) return { type: "brief", id: st.researchAsk.id };
  if (st.plan) return { type: "plan", id: st.id, file: st.plan.file };
  return null;
}

// A specialist's run as nested steps: each of its tool calls, and what it said between them.
export function specialistSteps(run) {
  if (!run?.items) return [];
  return run.items
    .filter((i) => (i.k === "tool") || (i.k === "text" && i.text?.trim()) || i.k === "note" || (i.k === "thinking" && i.text?.trim()))
    .map((i, n) =>
      i.k === "tool"
        ? { type: "step", id: `${run.sessionId || "run"}:${i.id || n}`, name: i.name, args: i.input, output: i.output, status: i.status, children: [] }
        : { type: "said", id: `${run.sessionId || "run"}:t${n}`, kind: i.k, text: i.text },
    );
}

// The files a run read or changed, from its read / write / edit calls, in first-seen order. A file
// both read and changed counts as changed; a failed call counts only if nothing else touched it.
export function filesTouched(calls, results = new Map()) {
  const seen = new Map();
  for (const c of calls) {
    const kind = { read: "read", write: "changed", edit: "changed" }[c.name];
    const path = c.arguments?.path ?? c.arguments?.file_path;
    if (!kind || !path) continue;
    const failed = !!results.get(c.id)?.isError;
    const prev = seen.get(path);
    if (failed) {
      if (!prev) seen.set(path, { path, kind, failed: true });
      continue;
    }
    if (!prev || prev.failed || (prev.kind === "read" && kind === "changed")) seen.set(path, { path, kind, failed: false });
  }
  return [...seen.values()];
}

// Provider errors arrive as "429: {json}"; keep the status and the sentence that says what happened.
export function plainError(raw) {
  const s = String(raw || "The model returned an error.");
  const m = s.match(/^(\d{3}):\s*(\{[\s\S]*\})\s*$/);
  if (!m) return s.length > 300 ? s.slice(0, 300) + "…" : s;
  let text = "";
  try {
    const j = JSON.parse(m[2]);
    text = j.metadata?.raw || j.error?.message || j.message || "";
    if (typeof text !== "string") text = JSON.stringify(text);
  } catch {}
  text = text.split(/(?<=[.!?])\s/)[0] || "error";
  return `${m[1]}: ${text}`.slice(0, 300);
}

export function shortTokens(n) {
  if (n < 1000) return String(n);
  if (n < 100000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1e6) return `${Math.round(n / 1000)}k`;
  return `${(n / 1e6).toFixed(2).replace(/0$/, "")}M`;
}

// ---------------------------------------------------------------- runs and their times (Stage 21)
// One run is one request and everything done for it, the same split blocks() draws: a message of
// his starts a run unless it arrived mid-run (right after a tool's answer, a steer). Its time is
// from his message being written to the last thing the run wrote, both from pi's file (`at`, the
// entry's time; a live message has only the time pi gave it).
const FINAL = ["stop", "length", "error", "aborted"];
const whenOf = (m) => toMs(m.at ?? m.timestamp);
// A hint the decision model added to his message (Me/decisions.md) goes to pi, not into his bubble.
export const withoutHint = (text) => String(text || "").replace(/\n*\[From the decision model:[^\]]*\]\s*$/, "");

export function runSpans(messages) {
  const out = [];
  let cur = null;
  let prev = null;
  messages.forEach((m, i) => {
    if (m.role === "system") return;
    // the house's own word in a deep research run (the time is up, picked up after a restart)
    // carries on his run rather than starting one
    const house = m.role === "user" && cur && /^\[deep research:\s*(the house|[^\]]*resumed)/.test(textOf(m.content));
    if (m.role === "user" && !(prev && prev.role === "toolResult") && !house) {
      cur = { from: i, to: i, start: whenOf(m), end: null, finished: false };
      out.push(cur);
    } else if (cur) {
      cur.to = i;
      const t = whenOf(m);
      if (t != null) cur.end = t;
      cur.finished = m.role === "assistant" && FINAL.includes(m.stopReason);
    }
    prev = m;
  });
  for (const r of out) {
    // a live message carries only its start time: a run is timed once its end is in the file
    const last = messages[r.to];
    r.ms = r.finished && last.at != null && r.start != null && r.end != null ? Math.max(0, r.end - r.start) : null;
  }
  return out;
}

// What a run did, from the file alone: his words (short), every tool call (pi's own, a script's
// inner calls as the house kept them, and each specialist's), and every model that answered.
// `inner` is the house's Sessions/inner/<file> records (code mode's calls; pi keeps none).
export function runFacts(messages, span, inner = []) {
  const ask = messages[span.from];
  let asked = textOf(ask.content).trim();
  const woke = asked.match(/^\[woke:\s*([^\]]*)\]/);
  if (woke) asked = woke[1].trim();
  asked = asked.replace(/^\[deep research:[^\]]*\]\s*/, "").split("\n\n")[0];
  // an answer the house wrote for him (a card picked, a plan's go, a yes at the gate): its words
  const said = !woke && asked.match(/^\[([^\]]+)\]/);
  if (said) asked = said[1].replace(/ - /, ": ");
  const models = new Set();
  const ids = new Set();
  let calls = 0;
  const specialist = (s) => {
    if (!s) return;
    calls += (s.items || []).filter((i) => i.k === "tool").length;
    // Claude Code names every model it used, joined with +
    for (const id of String(s.model || "").split("+").filter(Boolean)) models.add(id);
  };
  for (let i = span.from; i <= span.to; i++) {
    const m = messages[i];
    if (m.role === "assistant") {
      if (m.model) models.add(m.model);
      for (const c of m.content || []) if (c.type === "toolCall") (calls++, ids.add(c.id));
    }
    if (m.role === "toolResult") specialist(m.details?.specialist);
  }
  for (const r of inner) {
    if (!ids.has(r.parent)) continue;
    calls++;
    specialist(r.specialist);
  }
  return { asked: asked.replace(/\s+/g, " ").slice(0, 140), woke: !!woke, calls, models: [...models], ms: span.ms, start: span.start, end: span.end };
}

// "12 s", "4 min 5 s", "1 h 20 min": a run's time, said plainly.
export function spoken(ms) {
  if (ms == null) return "";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min${s % 60 ? ` ${s % 60} s` : ""}`;
  return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`;
}
