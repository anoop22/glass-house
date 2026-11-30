// Stop takes the request back. pi's abort ends the run but leaves the user's message in the
// conversation, so on the next turn a model answers the new message and then also does the
// stopped one (seen in Stage 0). This rewrites the context pi sends to the model, before every
// model call, from the conversation itself:
//
//  - a run is a user message and everything until the assistant's final answer;
//  - a run that ended with stopReason "aborted", or that never got a final answer before the
//    next request (pi was killed mid-run), was cut short;
//  - in a cut run each user message is replaced by a note saying it was withdrawn (quoting it, so
//    "do that after all" still works), and the aborted partial answer is dropped. Tool calls that
//    did run stay: they happened, and the model should know.
//
// Nothing is stored and the session file is untouched, so it works the same on resumed and old
// conversations, and the file keeps the raw history.
const FINAL = new Set(["stop", "length", "error", "aborted"]);

export const WITHDRAWN_NOTE = (text) =>
  `[Stopped before it was finished, so this earlier request no longer stands: do not continue or ` +
  `redo it on your own. Only the user's later messages are current; if one of them asks for this ` +
  `again, that is a new request and you do it.]\nThe stopped request was:\n"""\n${text}\n"""`;

const textOf = (content) =>
  typeof content === "string" ? content : (content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n");

// Split into runs. pi delivers a steer right after a tool result, so a user message there is part
// of the run; anywhere else (after a final answer, after another user message, after a tool call
// that never got its result because pi was killed) it opens a new run.
export function runsOf(messages) {
  const runs = [];
  let cur = null;
  let prev = null;
  for (const m of messages) {
    const opens = m.role === "user" && (!cur || !prev || prev.role !== "toolResult");
    if (opens || !cur) {
      cur = { messages: [] };
      runs.push(cur);
    }
    cur.messages.push(m);
    prev = m;
  }
  for (const [i, r] of runs.entries()) {
    const lastAssistant = r.messages.findLast((m) => m.role === "assistant");
    const finished = lastAssistant && FINAL.has(lastAssistant.stopReason);
    r.cut = lastAssistant?.stopReason === "aborted" || (!finished && i < runs.length - 1);
  }
  return runs;
}

export function withdrawStopped(messages) {
  const runs = runsOf(messages);
  if (!runs.some((r) => r.cut)) return messages;
  const out = [];
  for (const r of runs) {
    for (const m of r.messages) {
      if (!r.cut) out.push(m);
      else if (m.role === "user") out.push({ ...m, content: [{ type: "text", text: WITHDRAWN_NOTE(textOf(m.content)) }] });
      else if (m.role === "assistant" && m.stopReason === "aborted") continue;
      else out.push(m);
    }
  }
  return out;
}
