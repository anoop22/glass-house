// A few questions before a deep run (Stage 15, DR-12): the card pi puts in the chat with
// ask_research. It asks only what pi asked for, with what pi proposed already chosen, so he can
// just tap Start. Answers go to the house (POST /api/research/brief/answer), which writes them into
// the card's file and starts the run; the same card then shows what he chose, on every device.
import { esc } from "./md.js";

let api = null;
let changed = () => {};
const briefs = new Map(); // id -> the card's file as the house has it
const picks = new Map(); // id -> his choices so far, before Start
const from = location.port === "4873" ? "phone" : "mac";
const MIN = [15, 30, 60];

export function initBriefs(apiFn, onChange) {
  api = apiFn;
  changed = onChange;
  document.addEventListener("click", onClick);
  document.addEventListener("input", onInput);
}

export async function fetchBrief(id) {
  if (!api) return;
  try {
    const b = await api(`research/brief?id=${encodeURIComponent(id)}`);
    const before = JSON.stringify(briefs.get(id) || null);
    briefs.set(id, b);
    if (JSON.stringify(b) !== before) changed();
  } catch (e) {
    if (!briefs.has(id)) {
      briefs.set(id, { error: e.message });
      changed();
    }
  }
}
export const briefChanged = (id) => (id ? fetchBrief(id) : [...briefs.keys()].forEach(fetchBrief));

const chosen = (b) => ({ minutes: 15, effort: "deep", video: false, ...b.proposed, ...(picks.get(b.id) || {}) });
const chip = (id, field, value, label, on) => `<button class="bchip${on ? " on" : ""}" data-bid="${esc(id)}" data-bf="${field}" data-bv="${esc(String(value))}" aria-pressed="${on}">${esc(label)}</button>`;

export function briefHtml(id) {
  const b = briefs.get(id);
  if (!b) {
    fetchBrief(id);
    return `<div class="briefcard"><div class="bfaint">…</div></div>`;
  }
  if (b.error) return `<div class="briefcard"><div class="bfaint">${esc(b.error)}</div></div>`;
  if (b.status !== "asking") {
    const f = b.final || {};
    return `<div class="briefcard done"><div class="bq">${esc(f.question || "")}</div><div class="bfaint">${f.minutes} min · ${esc(f.effort || "")}${f.video ? " · then a video" : ""} · ${b.status === "started" ? "started" : "starting"}${b.from === "phone" ? " from your phone" : ""}</div></div>`;
  }
  const c = chosen(b);
  const rows = [];
  if (b.note) rows.push(`<div class="bnote">${esc(b.note)}</div>`);
  for (const q of b.questions || []) {
    const v = (picks.get(b.id) || {})[q.id] ?? "";
    rows.push(`<div class="bown"><div class="bqtext">${esc(q.text)}</div>${q.choices.length ? `<div class="brow">${q.choices.map((c) => chip(b.id, q.id, c, c, v === c)).join("")}</div>` : ""}<input class="bline" data-bid="${esc(b.id)}" data-bq="${q.id}" placeholder="${q.choices.length ? "or say" : "your answer"}" value="${esc(q.choices.includes(v) ? "" : v)}"></div>`);
  }
  if (b.ask.includes("question")) rows.push(`<textarea class="bquestion" data-bid="${esc(b.id)}" rows="3" placeholder="What do you want to know?">${esc(c.question || "")}</textarea>`);
  else if (c.question) rows.push(`<div class="bq">${esc(c.question)}</div>`);
  if (b.ask.includes("minutes")) rows.push(`<div class="brow">${MIN.map((m) => chip(b.id, "minutes", m, `${m} min`, c.minutes === m)).join("")}</div>`);
  if (b.ask.includes("effort")) rows.push(`<div class="brow">${chip(b.id, "effort", "deep", "deep", c.effort === "deep")}${chip(b.id, "effort", "exhaustive", "exhaustive", c.effort === "exhaustive")}</div>`);
  if (b.ask.includes("video")) rows.push(`<div class="brow">${chip(b.id, "video", "false", "report", !c.video)}${chip(b.id, "video", "true", "report, then a video", !!c.video)}</div>`);
  const known = [!b.ask.includes("minutes") && `${c.minutes} min`, !b.ask.includes("effort") && c.effort, !b.ask.includes("video") && c.video && "then a video"].filter(Boolean);
  return `<div class="briefcard" data-brief="${esc(b.id)}">${rows.join("")}<div class="bfoot">${known.length ? `<span class="bfaint">${esc(known.join(" · "))}</span>` : "<span></span>"}<button class="bstart" data-bstart="${esc(b.id)}">Start</button></div></div>`;
}

function onInput(e) {
  const l = e.target.closest("input.bline");
  if (l) return picks.set(l.dataset.bid, { ...(picks.get(l.dataset.bid) || {}), [l.dataset.bq]: l.value });
  const t = e.target.closest("textarea.bquestion");
  if (!t) return;
  picks.set(t.dataset.bid, { ...(picks.get(t.dataset.bid) || {}), question: t.value });
}

async function onClick(e) {
  const c = e.target.closest("[data-bf]");
  if (c) {
    const v = c.dataset.bf === "minutes" ? Number(c.dataset.bv) : c.dataset.bf === "video" ? c.dataset.bv === "true" : c.dataset.bv;
    picks.set(c.dataset.bid, { ...(picks.get(c.dataset.bid) || {}), [c.dataset.bf]: v });
    changed();
    return;
  }
  const s = e.target.closest("[data-bstart]");
  if (!s) return;
  const id = s.dataset.bstart;
  const b = briefs.get(id);
  const q = document.querySelector(`textarea.bquestion[data-bid="${id}"]`);
  if (q) picks.set(id, { ...(picks.get(id) || {}), question: q.value });
  const answers = {};
  const p = picks.get(id) || {};
  for (const f of b.ask) answers[f] = f in p ? p[f] : chosen(b)[f];
  for (const q of b.questions || []) if (p[q.id]) answers[q.id] = p[q.id];
  s.disabled = true;
  s.textContent = "Starting…";
  try {
    await api("research/brief/answer", { id, answers, from });
  } catch (err) {
    s.disabled = false;
    s.textContent = "Start";
    alert(err.message);
  }
  fetchBrief(id);
}
