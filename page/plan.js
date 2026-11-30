// The plan card (Stage 16): a plan pi wrote (Projects/<name>/plan.md) drawn from the file as it is
// now. Its steps in order, the ones that run side by side together; who does each on which model,
// what it takes in and hands on, its estimate and what it really spent (from the wallet), and its
// state. While it waits for his go he can change a step's member or model (written into the file)
// or say go. Drawn the same on the Mac and the phone; it polls the house while the plan is live.
import { esc } from "./md.js";

let api = null;
let changed = () => {};
const views = new Map(); // file -> the house's view of it
const asked = new Map(); // file -> when it was last fetched
let models = null; // each app's models, from Settings' lists
const from = location.port === "4873" ? "phone" : "mac";

// plans the chat drew before this was set up (its first draw can come first): fetched once it is
const early = new Set();

export function initPlans(apiFn, onChange) {
  api = apiFn;
  changed = onChange;
  for (const f of early) fetchPlan(f);
  early.clear();
  document.addEventListener("change", onPick);
  document.addEventListener("click", onClick);
  setInterval(() => {
    if (document.hidden) return;
    for (const [file, v] of views) {
      const live = v.status === "going" || v.steps.some((s) => s.state === "running");
      if (live || Date.now() - (asked.get(file) || 0) > 20000) fetchPlan(file);
    }
  }, 3000);
}

export async function fetchPlan(file) {
  if (!api) return early.add(file);
  asked.set(file, Date.now());
  try {
    const v = await api(`plan?file=${encodeURIComponent(file)}`);
    const before = JSON.stringify(views.get(file) || null);
    views.set(file, v);
    if (JSON.stringify(v) !== before) changed();
  } catch (e) {
    if (!views.has(file)) {
      views.set(file, { error: e.message, steps: [] });
      changed();
    }
  }
  if (!models) {
    models = {};
    api("jobs")
      .then((j) => {
        models = { "claude-code": (j.lists?.claude || []).map((m) => m.id), codex: (j.lists?.codex || []).map((m) => m.id), agy: (j.lists?.agy || []).map((m) => m.id) };
        changed();
      })
      .catch(() => {});
  }
}
// the house said a plan changed (his change from the other device, his go)
export const planChanged = (file) => (file ? views.has(file) && fetchPlan(file) : [...views.keys()].forEach(fetchPlan));

const k = (n) => (n == null ? "" : n < 1000 ? `${n}` : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(2)}M`);
const PLAN_WORDS = { claude: "Claude plan", chatgpt: "ChatGPT plan", google: "Google plan", free: "free, on the Mac", yours: "pi's own", unknown: "?" };
const MARK = { waiting: "", running: "", done: "✓", failed: "✕", "cut off": "✕" };
const clock = (iso) => {
  const d = new Date(String(iso).split(" from ")[0]);
  return isNaN(d) ? String(iso) : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
};

function memberPick(v, s, open) {
  if (!open) return `<b>${esc(s.who)}</b>`;
  const names = [...v.team.map((m) => m.name), "pi"];
  return `<select class="pwho" data-pfile="${esc(v.file)}" data-pstep="${s.n}" aria-label="Who does step ${s.n}">${names.map((n) => `<option${n.toLowerCase() === s.who.toLowerCase() ? " selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
}
function modelPick(v, s, open) {
  const own = s.member?.model || "";
  const now = s.model || own;
  const list = (s.member?.harness && models?.[s.member.harness]) || [];
  if (!open || !list.length) return now ? `<span class="pmodel">${esc(now)}</span>` : "";
  const opts = [...new Set([now, ...list].filter(Boolean))];
  return `<select class="pmodel" data-pfile="${esc(v.file)}" data-pstep="${s.n}" data-pown="${esc(own)}" aria-label="Model for step ${s.n}">${opts.map((m) => `<option value="${esc(m)}"${m === now ? " selected" : ""}>${esc(m)}${m === own ? " (its own)" : ""}</option>`).join("")}</select>`;
}

function stepHtml(v, s, open) {
  const est = s.estimateTokens === 0 ? "free" : s.estimateTokens != null ? `~${k(s.estimateTokens)}` : esc(s.estimate || "");
  const spent = s.spentNow ? (s.spentNow.plans.every((p) => p === "free") ? `free · ${s.spentNow.seconds} s` : `${k(s.spentNow.tokens)}${s.spentNow.cached ? ` (${k(s.spentNow.cached)} cached)` : ""}`) : "";
  return `<div class="pstep st-${s.state.replace(" ", "")}">
    <div class="phead"><span class="pmark st-${s.state.replace(" ", "")}">${MARK[s.state] ?? ""}</span><span class="pn">${s.n}</span><span class="ptitle">${esc(s.title)}</span><span class="pstate">${esc(s.state)}</span></div>
    <div class="pwho-line">${memberPick(v, s, open)} ${modelPick(v, s, open)}</div>
    <div class="pio"><span>takes</span> ${esc(s.takesIn || "—")} <span>→ hands on</span> ${esc(s.handsOn || "—")}</div>
    <div class="pcost"><span class="spendnum"><span>estimate</span> ${est}${spent ? ` <span>· spent</span> ${esc(spent)}` : ""}</span>${s.state === "failed" || s.state === "cut off" ? ` <span class="bad">${esc(s.spent || "")}</span>` : ""}</div>
  </div>`;
}

export function planHtml(file) {
  const v = views.get(file);
  if (!v) {
    if (!asked.has(file)) fetchPlan(file);
    return `<div class="plancard"><div class="pfaint">Plan · ${esc(file)}</div></div>`;
  }
  if (v.error) return `<div class="plancard"><div class="pfaint">${esc(file)}: ${esc(v.error)}</div></div>`;
  const open = /waiting for your go/i.test(v.status);
  const byN = new Map(v.steps.map((s) => [s.n, s]));
  const waves = v.waves.map((w, i) => `<div class="pwave">${w.length > 1 ? `<div class="pside">side by side</div>` : ""}<div class="pwave-steps">${w.map((n) => stepHtml(v, byN.get(n), open)).join("")}</div>${i < v.waves.length - 1 ? `<div class="pthen">then</div>` : ""}</div>`).join("");
  const totals = Object.entries(v.totals || {})
    .filter(([plan, t]) => t.estimate || t.spent || t.runs)
    .map(([plan, t]) => `<span>${esc(PLAN_WORDS[plan] || plan)}: ${plan === "free" || plan === "yours" ? `${t.runs} run${t.runs === 1 ? "" : "s"}` : `${t.spent ? k(t.spent) : "0"}${t.cached ? ` (${k(t.cached)} cached)` : ""} of ~${k(t.estimate)} tokens`}</span>`)
    .join("");
  const go = open
    ? `<button class="pgo" data-pgo="${esc(v.file)}">Go</button><span class="pfaint">or tell pi a change</span>`
    : `<span class="pfaint">${esc(v.status)}${v.go ? ` · go at ${esc(clock(v.go))}${/phone/.test(v.go) ? " from his phone" : ""}` : ""}</span>`;
  return `<div class="plancard" data-planfile="${esc(v.file)}">
    <div class="ptop"><span class="plabel">Plan</span><span class="pname">${esc(v.title)}</span></div>
    <div class="pfile">${esc(v.file)}</div>
    ${waves}
    <div class="ptotals spendnum"><span class="pfaint">spent so far</span>${totals || `<span>nothing yet</span>`}</div>
    <div class="pfoot">${go}</div>
  </div>`;
}

async function onPick(e) {
  const el = e.target.closest("select.pwho, select.pmodel");
  if (!el) return;
  const file = el.dataset.pfile;
  const step = Number(el.dataset.pstep);
  const body = el.classList.contains("pwho") ? { file, step, who: el.value, from } : { file, step, model: el.value === el.dataset.pown ? "" : el.value, from };
  el.disabled = true;
  try {
    views.set(file, await api("plan/change", body));
  } catch (err) {
    alert(err.message);
  }
  changed();
}
async function onClick(e) {
  const b = e.target.closest("[data-pgo]");
  if (!b) return;
  b.disabled = true;
  b.textContent = "Going…";
  try {
    await api("plan/go", { file: b.dataset.pgo, from });
  } catch (err) {
    alert(err.message);
  }
  fetchPlan(b.dataset.pgo);
}
