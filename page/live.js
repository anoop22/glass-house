// The live view: where everything is at, drawn from GET /api/live (the house reads it from disk
// on every call; house/live.mjs). The page keeps nothing: each draw is the latest answer, so a
// reload with the cache cleared shows the same thing. Three ways to show it, by where it is:
//   wall  - quiet, in its computer's wallpaper behind the windows (live.html?wall)
//   full  - the whole picture, when the menu bar icon brings it forward (live.html)
//   cards - one column of cards on a narrow screen (the phone), and inside the chat page
// Waiting-for-you (the files in Waiting/) and the wallet (Wallet/ledger.csv against
// Wallet/allowance.md) are read by the house like everything else.

import { openRun, rowsHtml, stopwatch } from "./runs.js";
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

export function ago(iso, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");

function journeyHtml(j, quiet) {
  if (!j || !j.steps.length) return "";
  const steps = j.steps
    .map((s) => `<li class="${s.done ? "done" : ""}${s.here ? " here" : ""}"><i></i><span>${esc(s.name)}</span></li>`)
    .join("");
  return `<section class="lv-journey${quiet ? " quiet" : ""}">${j.goal && !quiet ? `<div class="lv-goal">${esc(j.goal)}</div>` : ""}<ol>${steps}</ol></section>`;
}

// What it is doing: working on the last request, or resting since it ended.
function nowParts(n) {
  if (!n?.session) return null;
  const what = n.request?.text || n.session.title;
  const since = n.working ? ago(n.request?.at) : ago(n.session.last);
  return { working: n.working, what, since, step: n.working ? n.step?.line : null, said: n.working ? null : n.said?.text };
}

function nowQuiet(n) {
  const p = nowParts(n);
  if (!p) return "";
  return `<div class="lv-now-quiet${p.working ? " working" : ""}"><b>${p.working ? "Now" : "Last"}</b> ${esc(p.what)} <span class="lv-faint">· ${esc(p.since)}</span>${
    p.step ? `<div class="lv-step">${esc(p.step)}</div>` : ""
  }</div>`;
}

function card(cls, title, body) {
  return body ? `<section class="lv-card ${cls}"><h3>${title}</h3>${body}</section>` : "";
}

function nowCard(n) {
  const p = nowParts(n);
  if (!p) return card("lv-now", "Now", `<p class="lv-faint">Nothing yet</p>`);
  return card(
    `lv-now${p.working ? " working" : ""}`,
    p.working ? "Now" : "Last",
    `<p class="lv-big">${esc(p.what)} <span class="lv-faint">· ${p.working ? "started" : "ended"} ${esc(p.since)}${p.since === "just now" ? "" : " ago"}</span></p>` +
      (p.step ? `<p class="lv-step">${esc(p.step)}</p>` : "") +
      (p.said ? `<p class="lv-said">${esc(p.said)}</p>` : ""),
  );
}

const money = (n) => (n == null ? "" : n === 0 ? "$0" : n >= 0.01 ? "$" + n.toFixed(2) : "$" + Number(n.toPrecision(2)));
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// One quiet line for the wallpaper: today's spend against the allowance, and what waits.
function moneyLine(d) {
  const w = d.wallet;
  const capped = w?.plans.filter((p) => p.limit != null) || [];
  const parts = [];
  // money only when he has the numbers on (house/display.mjs)
  if (w && d.showSpend) parts.push(capped.length === 1 && w.plans.length === 1 ? `${money(capped[0].spent)} of ${money(capped[0].limit)} today` : `${money(w.spent)} today`);
  if (d.waiting?.count) parts.push(`${plural(d.waiting.count, "thing waits", "things wait")} for you`);
  if (d.mail?.unread) parts.push(plural(d.mail.unread, "message unread", "messages unread"));
  return parts.length ? `<div class="lv-money">${parts.map(esc).join(" · ")}</div>` : "";
}

function walletCard(w) {
  if (!w) return "";
  return card(
    "lv-wallet",
    "Wallet",
    `<ul>${w.plans
      .map(
        (p) =>
          `<li><span>${esc(p.plan)} <span class="lv-faint">· ${plural(p.runs, "run", "runs")}</span></span><span>${esc(money(p.spent))}${
            p.limit != null ? ` <span class="lv-faint">of ${esc(money(p.limit))} · ${esc(money(p.left))} left</span>` : ` <span class="lv-faint">no allowance</span>`
          }</span>${p.limit ? `<i class="lv-bar"><b style="width:${Math.min(100, (100 * p.spent) / p.limit).toFixed(1)}%"></b></i>` : ""}</li>`,
      )
      .join("")}</ul>`,
  );
}

// The coding apps it can hand work to: runs and last used, from the ledger (SP-8)
function specialistsCard(list, showSpend) {
  if (!list?.length) return "";
  return card(
    "lv-specialists",
    "Specialists",
    rows(
      list,
      (s) =>
        `<span>${esc(s.label)} <span class="lv-faint">· ${esc(s.plan)} plan</span></span><span class="lv-use">${
          s.runs ? `${plural(s.runs, "run", "runs")} <span class="lv-faint">· last used ${esc(ago(s.lastUsed))}${ago(s.lastUsed) === "just now" ? "" : " ago"}</span>` : `<span class="lv-faint">never used</span>`
        }</span>${s.note && showSpend ? `<span class="lv-faint lv-note">${esc(s.note)}</span>` : ""}`,
    ),
  );
}

function waitingCard(wt) {
  if (!wt?.count) return "";
  return card("lv-waiting", `Waiting for you <span class="lv-count">${wt.count}</span>`, rows(wt.items, (i) => `<span>${esc(i.title)}</span><span class="lv-faint">${esc(ago(i.made))}</span>`));
}

// The watches (WT-8): each one and when it looks next, read from the files.
const until = (iso) => {
  if (!iso) return "";
  const m = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (m <= 0) return "now";
  if (m < 60) return `in ${m} min`;
  return new Date(iso).toDateString() === new Date().toDateString() ? `at ${clock(iso)}` : `${new Date(iso).toLocaleDateString([], { weekday: "short" })} ${clock(iso)}`;
};
function watchesCard(list) {
  if (!list?.length) return "";
  return card(
    "lv-watches",
    "Watches",
    rows(list, (w) => `<span>${esc(w.name)}${w.signedIn?.value === false ? ` <span class="lv-warn">· sign in</span>` : ""}</span><span class="lv-faint">${w.on ? `next ${esc(until(w.next))}` : "off"}</span>`),
  );
}
function watchesLine(list) {
  const on = (list || []).filter((w) => w.on && w.next).sort((a, b) => Date.parse(a.next) - Date.parse(b.next));
  return on.length ? `<div class="lv-watchline">${on.map((w) => `${esc(w.name)} ${esc(until(w.next))}`).join(" · ")}</div>` : "";
}

const rows = (items, fn) => (items?.length ? `<ul>${items.map((x) => `<li>${fn(x)}</li>`).join("")}</ul>` : "");

export function render(d, mode = "full") {
  if (mode === "wall") {
    return `<div class="lv lv-wall">${journeyHtml(d.journey, true)}<div class="lv-wall-foot">${nowQuiet(d.now)}${watchesLine(d.watches)}${moneyLine(d)}</div></div>`;
  }
  const today = d.diary
    ? rows(d.diary.entries, (e) => esc(e))
    : "";
  const snap = d.snapshots?.latest
    ? `<footer class="lv-snap">Last snapshot ${esc(new Date(d.snapshots.latest.at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" }))}</footer>`
    : "";
  return `<div class="lv lv-${mode}">
    ${waitingCard(d.waiting)}
    <section class="lv-card lv-top">${journeyHtml(d.journey, false) || `<p class="lv-faint">No journey yet</p>`}</section>
    ${nowCard(d.now)}
    <div class="lv-grid">
      ${mode === "full" && d.runs ? `<section class="lv-card lv-runs"><h3>${stopwatch}</h3>${rowsHtml(d.runs)}</section>` : ""}
      ${watchesCard(d.watches)}
      ${d.showSpend ? walletCard(d.wallet) : ""}
      ${specialistsCard(d.specialists, d.showSpend)}
      ${card("lv-today", d.diary && new Date(d.diary.changed).toDateString() === new Date().toDateString() ? "Today" : "Diary", today)}
      ${card("lv-changed", "Changed", rows(d.changed, (f) => `<span class="lv-path">${esc(f.path)}</span><span class="lv-faint">${esc(ago(f.at))}</span>`))}
      ${card("lv-skills", "New skills", rows(d.skills, (s) => `<span>${esc(s.name)}${s.source ? ` <span class="lv-faint">— from ${esc(s.source)}</span>` : ""}</span><span class="lv-faint">${esc(clock(s.added))}</span>`))}
      ${card("lv-downloads", "Downloads", rows(d.downloads, (f) => `<span class="lv-path">${esc(f.name)}</span><span class="lv-faint">${esc(ago(f.at))}</span>`))}
    </div>
    ${snap}
  </div>`;
}

// Draws into `el` now and every few seconds while shown; returns a function that stops it.
export function start(el, mode, { base = "", every = 3000 } = {}) {
  let timer = null;
  let stopped = false;
  const draw = async () => {
    try {
      const r = await fetch(`${base}/api/live`, { cache: "no-store", credentials: "include" });
      // the full view on its screen also shows the five longest runs (Stage 21)
      const runs = mode === "full" ? await fetch(`${base}/api/runs`, { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null) : null;
      if (r.ok) {
        const html = render({ ...(await r.json()), runs }, mode);
        if (html !== el.dataset.drawn) {
          el.innerHTML = html;
          el.dataset.drawn = html;
        }
      }
    } catch {}
    if (!stopped) timer = setTimeout(draw, every);
  };
  // a run's row opens its conversation in the chat
  if (mode === "full")
    el.addEventListener("click", (e) => {
      const li = e.target.closest(".lv-runs li[data-file]");
      if (li) openRun(li);
    });
  draw();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
