// The five longest runs (Stage 21, TT-3), drawn the same way in the widget on its desktop
// (runs.html, shown by live/Live.swift) and in the full live view (live.js). The house works them
// out from pi's session files (GET /api/runs, house/runs.mjs); this only draws them. A row opens its
// conversation in the chat, so both apps follow.
import { spoken } from "./conversation.js";

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
// a model as people say it: its own name, without where it is served from
const modelName = (id) => String(id).split("/").pop();
const wrench = `<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M7.6 1.6a2.6 2.6 0 0 0-2.9 3.5L1.6 8.2a1.1 1.1 0 0 0 1.6 1.6l3.1-3.1a2.6 2.6 0 0 0 3.5-2.9L8.3 5.3 6.9 5.1 6.7 3.7z"/></svg>`;
export const stopwatch = `<svg class="rn-icon" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="9" r="5.5"/><path d="M8 9V6.2M6.4 1.8h3.2M12.4 4.4l.9-.9"/></svg>`;

export function rowsHtml(r) {
  if (!r?.runs?.length) return `<ol class="rn"><li class="rn-quiet">${r?.reading ? "Reading its conversations…" : "No runs yet."}</li></ol>`;
  return `<ol class="rn">${r.runs
    .map(
      (x) =>
        `<li data-file="${esc(x.file)}" title="${esc(x.asked)}\n${esc(x.title || "")}\n${x.calls} tool calls · ${esc(x.models.join(", "))}"${x.file === r.current ? ' class="open"' : ""}><span class="t">${esc(spoken(x.ms))}</span><span class="a">${esc(x.asked)}</span><span class="n">${wrench}${x.calls}</span><span></span><span class="m">${esc(x.models.map(modelName).join(" · "))}</span></li>`,
    )
    .join("")}</ol>`;
}

// Opens a row's conversation. The house opens one only between runs (409 while it works).
export async function openRun(li, say = () => {}) {
  const r = await fetch("/api/sessions/open", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ file: li.dataset.file }) }).catch(() => null);
  if (r?.ok) {
    li.closest("ol")?.querySelectorAll("li.open").forEach((x) => x.classList.remove("open"));
    li.classList.add("open");
    return say("");
  }
  say(r?.status === 409 ? "busy: try when it's done" : "couldn't open it");
  setTimeout(() => say(""), 4000);
}
