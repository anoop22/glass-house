// Room in a model's context window. Most of pi's models hold hundreds of thousands of tokens; a
// local one (Inkling 2 Mini on the Mac Studio, 26 Nov) holds 32,768, and Glass House's own prompt
// and tools take about 21,000 of those before anything is said. When a chat nearly fills a model,
// pi leaves the reply only what is left (a 31,891-token prompt got max_tokens 1, 26 Nov, so the
// answer came back empty with stop reason "length"); when it overfills it, the Studio's gateway
// refuses it as too long (since 26 Nov, with OpenAI's wording). Some servers also cut a long prompt
// without saying so (pi's docs name Ollama), which only the size of the request shows. So the house
// looks at each run's requests itself and says plainly when one filled the window or was turned
// away, instead of letting a cut-short answer, or none, pass unremarked.
import { isContextOverflow } from "@earendil-works/pi-ai/compat";

// a request this close to the window has no room left to answer in, or was cut to fit
const FULL = 0.9;
// Deep research measured on the Studio, 26 Nov: a 15-minute standard run peaked at 68,483 tokens
// and a 60-minute deep one at 104,524 (both carry the chat they start in). Below this a run cannot
// hold its own evidence, so it is refused with the reason rather than started to fail.
export const RESEARCH_MIN_CONTEXT = 64000;

const tokens = (u = {}) => (u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0);
const fmt = (n) => Number(n).toLocaleString("en-US");

// What a run's events say about room: null when it fitted, else what filled up and how.
// `models` is pi's model list (provider, id, name, contextWindow).
export function outOfRoom(events = [], models = []) {
  let worst = null;
  for (const ev of events) {
    if (ev.type === "compaction_end" && (ev.errorMessage || ev.error)) {
      worst = { ...(worst || {}), squeezeFailed: true };
      continue;
    }
    const m = ev.type === "message_end" && ev.message?.role === "assistant" ? ev.message : null;
    if (!m) continue;
    const model = models.find((x) => x.provider === m.provider && x.id === m.model);
    const window = model?.contextWindow;
    if (!window) continue;
    const over = isContextOverflow(m, window);
    // a refused request used nothing; its size is in the server's words ("resulted in 61541 tokens")
    const said = over && m.stopReason === "error" ? Number(String(m.errorMessage).match(/resulted in (\d+) tokens/)?.[1] || 0) : 0;
    const used = tokens(m.usage) + (m.usage?.output || 0) || said;
    if (over || used >= FULL * window) {
      const refused = over && m.stopReason === "error";
      if (!worst?.window || used > (worst.used || 0) || refused) worst = { ...(worst || {}), name: model.name || m.model, window, used, refused: refused || !!worst?.refused };
    }
  }
  return worst?.window ? worst : null;
}

// The house's words for it in the chat.
export function roomWords(r) {
  const size = r.used ? ` (${fmt(r.used)} tokens)` : "";
  const start = `${r.name} ran out of room: it holds ${fmt(r.window)} tokens`;
  const next = "Start a new chat for work on it, or choose a model with more room in Settings.";
  if (r.refused) return `${start}, and its server turned this chat away as too long${size}${r.squeezeFailed ? ", even after pi tried to shorten it" : ""}, so there is no answer. ${next}`;
  const how = r.squeezeFailed ? `pi tried to shorten the chat to fit and could not, and it reached about ${fmt(r.used)} tokens` : `this chat reached about ${fmt(r.used)} tokens`;
  return `${start} and ${how}. Its last answer may be cut short, or may have missed the start of the chat. ${next}`;
}

// Why a deep research run can't start on this model, or null when it can.
export function researchRoomWhy(model) {
  const w = model?.contextWindow;
  if (!w || w >= RESEARCH_MIN_CONTEXT) return null;
  return `Deep research needs a model that holds at least ${fmt(RESEARCH_MIN_CONTEXT)} tokens, and the chat is on ${model.name || model.id}, which holds ${fmt(w)}. Choose a bigger model for the chat in Settings, then ask again.`;
}
