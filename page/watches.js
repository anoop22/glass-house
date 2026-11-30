// The watches (Stage 14, round-6 mock-up A): their own place beside Chat, Mail and Log. One row per
// watched account (a table on the Mac, a list on the phone), each read from its file in Watches/ on
// its Desktop. A row opens to its settings and his notes; a change is written into that file, which
// is the truth (house/watches.mjs). Adding an account opens the site in its Safari for him to sign
// in himself.
import { esc } from "./md.js";

const $ = (id) => document.getElementById(id);
const clock = (iso) => (iso ? new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "");
const dayClock = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return clock(iso);
  return `${d.toLocaleDateString([], { weekday: "short" })} ${clock(iso)}`;
};
const money = (n) => (n == null ? "—" : n < 0.005 ? "<$0.01" : `$${n.toFixed(2)}`);
const OFFER = ["LinkedIn", "YouTube", "WhatsApp", "Facebook", "Instagram"];
const COLORS = { gmail: "#d93025", x: "#111", reddit: "#ff4500", linkedin: "#0a66c2", youtube: "#e62117", whatsapp: "#25d366", facebook: "#1877f2", instagram: "#c13584" };
const badge = (name) => {
  const k = String(name).toLowerCase();
  return `<i class="wlogo" style="background:${COLORS[k] || "#1d3557"}">${esc(String(name)[0].toUpperCase())}</i>`;
};
const EVERY = [15, 30, 60, 120, 180, 360, 720, 1440];
const everyWords = (n) => (n % 60 === 0 ? `${n / 60} h` : `${n} min`);
// how deep a look digs (Stage 15, DR-5): its watch file's effort line
const EFFORTS = ["quick", "standard", "deep", "exhaustive"];
const effortSelect = (w, attr) => `<select class="weffort" ${attr}="${esc(w.file)}" name="effort" title="How deep a look digs (up to ${w.lookMinutes ?? 6} minutes now)">${EFFORTS.map((e) => `<option${e === (w.effort || "quick") ? " selected" : ""}>${e}</option>`).join("")}</select>`;
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

let data = null;
let open = null; // the file of the watch opened, or "+" for adding one
let adding = null; // the site picked to add
let said = "";
let api = null;

export function initWatches(apiFn) {
  api = apiFn;
  $("watchview").addEventListener("click", onClick);
  $("watchview").addEventListener("change", onChange);
  // the Mac's chat column is narrow: fewer columns there, the phone's list when narrower still
  new ResizeObserver(([e]) => {
    const w = e.contentRect.width;
    $("watchview").classList.toggle("narrow", w > 0 && w < 440);
    $("watchview").classList.toggle("mid", w >= 440 && w < 760);
  }).observe($("watchview"));
}

// `auto`: a redraw nobody asked for (the clock, a change in the house). It never touches a watch
// that is open or being added, so an edit he is making is not wiped; the list refreshes.
export async function drawWatches({ auto = false } = {}) {
  if (auto && open) return;
  const r = await api("watches").catch((e) => ({ error: e.message }));
  if (auto && open) return;
  if (r.error && !data) {
    // the house away (a fetch that failed, or the relay's 502/503): plain words, not the error
    const away = /fetch|network|load failed|bad gateway|service unavailable|not running/i.test(r.error);
    $("watchview").innerHTML = `<div class="none">${esc(away ? "Can't reach the house just now. The watches show here when it's back." : r.error)}</div>`;
    return;
  }
  if (!r.error) data = r;
  if (open === "+") return drawAdd();
  if (open) return drawOne(open);
  drawList();
}

const next = (w) => (!w.on ? "off" : w.looking ? "looking now" : w.next ? dayClock(w.next) : "—");
const signed = (w) => (w.signedIn == null ? `<span class="faint">not checked yet</span>` : w.signedIn.value ? `<span class="ok">signed in</span>` : `<span class="warn">sign in</span>`);
const lastWords = (l) => (!l ? `<span class="faint">no look yet</span>` : `${esc(dayClock(l.at))} · ${esc(l.worth ? (l.told === "now" ? "told you" : l.told === "digest" ? "kept for the digest" : "worth telling") : "nothing")}`);

function drawList() {
  const rows = data?.rows || [];
  const say = said ? `<div class="wsaid">${esc(said)}</div>` : "";
  $("watchview").innerHTML = `${say}
  <table class="wtable"><thead><tr><th>Account</th><th>Every</th><th>Hours</th><th>Tell me</th><th>Effort</th><th>Last look</th><th>Next</th><th class="spendnum">A day</th><th></th></tr></thead><tbody>
  ${rows
    .map(
      (w) => `<tr class="wrow${w.on ? "" : " off"}${w.problems.length ? " bad" : ""}" data-open="${esc(w.file)}">
      <td class="wname">${badge(w.name)}<span><b>${esc(w.name)}</b><small>${signed(w)} · read only</small></span></td>
      <td>${esc(everyWords(w.every))}</td><td>${w.from ? `${esc(w.from)}–${esc(w.to)}` : "any time"}</td><td>${esc(w.tellMe)}</td><td>${effortSelect(w, "data-effort")}</td>
      <td>${lastWords(w.last)}</td><td>${esc(next(w))}</td><td class="spendnum">${esc(money(w.costPerDay))}</td>
      <td><label class="toggle" title="${w.on ? "Watching" : "Off"}"><input type="checkbox" data-on="${esc(w.file)}" ${w.on ? "checked" : ""}><i></i></label></td></tr>`,
    )
    .join("")}
  </tbody></table>
  <div class="wcards">${rows
    .map(
      (w) => `<div class="wcard${w.on ? "" : " off"}${w.problems.length ? " bad" : ""}" data-open="${esc(w.file)}">${badge(w.name)}
      <span class="wbody"><b>${esc(w.name)}</b><small>every ${esc(everyWords(w.every))} · ${w.from ? `${esc(w.from)}–${esc(w.to)}` : "any time"} · ${esc(w.tellMe)} · ${esc(w.effort || "quick")}</small><small>${signed(w)} · ${lastWords(w.last)}</small></span>
      <span class="wside"><small>${w.on ? `next ${esc(next(w))}` : "off"}</small><label class="toggle"><input type="checkbox" data-on="${esc(w.file)}" ${w.on ? "checked" : ""}><i></i></label></span></div>`,
    )
    .join("")}</div>
  <button class="wadd" data-add>+ Add an account</button>`;
}

function drawOne(file) {
  const w = (data?.rows || []).find((x) => x.file === file);
  if (!w) {
    open = null;
    return drawList();
  }
  const d = w.digest;
  const opts = (list, cur, fn) => list.map((v) => `<option value="${esc(v)}"${String(v) === String(cur) ? " selected" : ""}>${esc(fn(v))}</option>`).join("");
  const everyList = EVERY.includes(w.every) ? EVERY : [...EVERY, w.every].sort((a, b) => a - b);
  $("watchview").innerHTML = `<div class="wone" data-file="${esc(w.file)}">
    <div class="whead"><button class="back" data-back aria-label="Back">‹</button>${badge(w.name)}<h2>${esc(w.name)}</h2><a class="wfile" title="${esc(w.url)}">Watches/${esc(w.file)}</a></div>
    ${w.problems.length ? `<div class="wprob">${w.problems.map(esc).join("<br>")}</div>` : ""}
    ${said ? `<div class="wsaid">${esc(said)}</div>` : ""}
    <div class="wform">
      <label><span>Watching</span><span class="toggle"><input type="checkbox" name="on" ${w.on ? "checked" : ""}><i></i></span></label>
      <label><span>Every</span><select name="every">${opts(everyList, w.every, (v) => (v % 60 === 0 ? `${v / 60} hour${v === 60 ? "" : "s"}` : `${v} minutes`))}</select></label>
      <label><span>Between</span><span class="wpair"><input type="time" name="from" value="${esc(pad(w.from || "0:00"))}"> – <input type="time" name="to" value="${esc(pad(w.to || "23:59"))}"></span></label>
      <label><span>Tell me</span><span class="wpair"><span class="wcheck"><input type="checkbox" name="now" ${w.now ? "checked" : ""}> as it happens</span></span></label>
      <label><span></span><span class="wpair"><select name="dkind">${opts(["", "daily", "weekly"], d?.kind || "", (v) => (v ? `${v} digest` : "no digest"))}</select>
        <select name="dday" ${d?.kind === "weekly" ? "" : "hidden"}>${opts([0, 1, 2, 3, 4, 5, 6], d?.day ?? 0, (v) => DAYS[v])}</select>
        <input type="time" name="dat" value="${esc(pad(d?.at || "20:00"))}" ${d ? "" : "hidden"}></span></label>
      <label><span>Signed in</span><span>${signed(w)}${w.signedIn ? ` <span class="faint">· checked ${esc(dayClock(w.signedIn.at))}</span>` : ""} <button class="link" data-signin>Open in its Safari</button></span></label>
      <label><span>Effort</span>${effortSelect(w, "data-f")}</label>
      <label><span>Use</span><select name="use">${opts(["read only", "ask me"], w.use, (v) => (v === "read only" ? "Read only" : "Ask me first"))}</select></label>
      <label class="spendnum"><span>Costs</span><span>${w.costPerDay == null ? `<span class="faint">known after its first look</span>` : `about ${esc(money(w.costPerDay))} a day <span class="faint">· ${w.looksPerDay} looks × ${esc(money(w.perLook))}${w.planPerDay ? `; its screen work is on your plan` : ""}</span>`}</span></label>
    </div>
    <h3>What to look for</h3>
    <textarea name="notes" rows="6" spellcheck="true">${esc(w.notes)}</textarea>
    <div class="wbtns"><button class="wsave" data-save>Save</button><button class="link" data-look>Look now</button></div>
    <h3>Last looks${w.seen?.things ? ` <span class="faint wseen" title="${esc(w.seen.file)}">· seen ${w.seen.things}, told ${w.seen.told}${w.seen.waiting ? `, ${w.seen.waiting} for the digest` : ""}</span>` : ""}</h3>
    <div class="wlooks">${
      w.recent.length
        ? w.recent.map((l) => `<div><time>${esc(dayClock(l.at))}</time><span>${l.evidence ? `<span class="faint">${esc(l.effort || "quick")} · ${l.evidence.read} read${l.evidence.searches ? `, ${l.evidence.searches} searches` : ""} — </span>` : ""}${esc(l.signed_in === false ? "not signed in — " : "")}${esc(l.summary)}${l.worth && l.note ? ` <span class="faint">(your note: “${esc(l.note)}”)</span>` : ""}</span></div>`).join("")
        : `<div class="faint">No look yet${w.on && w.next ? `; the first is ${esc(dayClock(w.next))}` : ""}.</div>`
    }</div>
    <button class="wremove" data-remove>Remove this watch</button>
  </div>`;
}
const pad = (t) => String(t).replace(/^(\d):/, "0$1:");

function drawAdd() {
  const offered = data?.offered || {};
  const pick = adding && offered[adding.toLowerCase()];
  $("watchview").innerHTML = `<div class="wone wadding">
    <div class="whead"><button class="back" data-back aria-label="Back">‹</button><h2>Add an account</h2></div>
    <div class="wpick">${OFFER.map((n) => `<button data-pick="${esc(n)}" class="${adding === n ? "on" : ""}">${badge(n)}<span>${esc(n)}</span></button>`).join("")}</div>
    <input class="search" id="waddr" placeholder="Any site, e.g. news.ycombinator.com" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(adding && !pick ? adding : "")}">
    ${
      pick
        ? `<div class="wdraft"><small>every ${esc(everyWords(pick.every))} · ${esc(pick.from)}–${esc(pick.to)} · ${esc(pick.tellMe)} · read only</small><p>${esc(pick.notes)}</p></div>`
        : adding
          ? `<div class="wdraft"><small>every 3 h · 9:00–21:00 · daily at 20:00 · read only</small><p>Anything new there that is about me or for me, in a line each, with its link.</p></div>`
          : ""
    }
    ${said ? `<div class="wsaid">${esc(said)}</div>` : ""}
    <button class="wsave" data-create ${adding ? "" : "disabled"}>${adding ? `Add ${esc(pick ? pick.site : adding)} and open it to sign in` : "Pick a site"}</button>
    <p class="faint wsmall">It opens in Safari on its computer. Signing in is yours, on its screen. ${adding === "WhatsApp" ? "WhatsApp links with your phone's QR code." : ""}</p>
  </div>`;
}

function form() {
  const el = $("watchview").querySelector(".wone");
  const v = (n) => el.querySelector(`[name="${n}"]`);
  const kind = v("dkind").value;
  return {
    on: v("on").checked,
    every: Number(v("every").value),
    from: v("from").value.replace(/^0(\d)/, "$1"),
    to: v("to").value.replace(/^0(\d)/, "$1"),
    now: v("now").checked,
    digest: kind ? { kind, at: v("dat").value.replace(/^0(\d)/, "$1"), ...(kind === "weekly" ? { day: Number(v("dday").value) } : {}) } : null,
    use: v("use").value,
    effort: v("effort").value,
    notes: el.querySelector('[name="notes"]').value,
  };
}

async function act(path, body, ok) {
  try {
    const r = await api(path, body);
    if (r.rows) data = { ...data, ...r };
    said = ok(r) || "";
  } catch (e) {
    said = e.message;
  }
  drawWatches();
  setTimeout(() => {
    said = "";
  }, 8000);
}

function onChange(e) {
  const t = e.target;
  if (t.dataset.effort) {
    e.stopPropagation();
    return act("watches/save", { file: t.dataset.effort, change: { effort: t.value } }, () => `${t.dataset.effort.replace(/\.md$/, "")} looks ${t.value} from its next look.`);
  }
  if (t.dataset.on) {
    e.stopPropagation();
    return act("watches/save", { file: t.dataset.on, change: { on: t.checked } }, () => "");
  }
  if (t.name === "dkind") {
    const el = $("watchview");
    el.querySelector('[name="dday"]').hidden = t.value !== "weekly";
    el.querySelector('[name="dat"]').hidden = !t.value;
  }
}

function onClick(e) {
  const t = e.target;
  if (t.closest(".toggle") || t.closest(".weffort")) return;
  if (t.closest("[data-back]")) {
    open = null;
    adding = null;
    said = "";
    return drawWatches();
  }
  if (t.closest("[data-add]")) {
    open = "+";
    adding = null;
    said = "";
    return drawAdd();
  }
  const p = t.closest("[data-pick]");
  if (p) {
    adding = p.dataset.pick;
    return drawAdd();
  }
  if (t.closest("[data-create]")) {
    const typed = $("waddr")?.value.trim();
    const body = typed && !OFFER.includes(adding) ? { address: typed } : { site: adding };
    return act("watches/add", body, (r) => {
      open = r.added;
      const first = r.firstLook ? ` Its first look is at ${clock(r.firstLook)}.` : "";
      return r.signIn?.opened ? `Added Watches/${r.added}. It is open in Safari on its computer for you to sign in.${first}` : `Added Watches/${r.added}. ${r.signIn?.why || ""}${first}`;
    });
  }
  const one = $("watchview").querySelector(".wone")?.dataset.file;
  if (t.closest("[data-save]")) return act("watches/save", { file: one, change: form() }, () => `Saved to Watches/${one}.`);
  if (t.closest("[data-look]")) return act("watches/look", { file: one }, () => "It will look as soon as it is free.");
  if (t.closest("[data-signin]")) return act("watches/open", { file: one }, (r) => (r.opened ? "Open in Safari on its computer: sign in there yourself." : r.why));
  if (t.closest("[data-remove]")) {
    if (!confirm(`Remove the ${one.replace(/\.md$/, "")} watch? A copy is kept in Watches/.removed/.`)) return;
    return act("watches/remove", { file: one }, (r) => {
      open = null;
      return `Removed. A copy is in ${r.kept}.`;
    });
  }
  const row = t.closest("[data-open]");
  if (row) {
    open = row.dataset.open;
    said = "";
    drawOne(open);
    $("watchview").scrollTop = 0;
  }
}

// the add sheet types the "any site" field: keep what was typed as the pick
document.addEventListener("input", (e) => {
  if (e.target.id !== "waddr") return;
  adding = e.target.value.trim() || null;
  const b = $("watchview").querySelector("[data-create]");
  if (b) {
    b.disabled = !adding;
    b.textContent = adding ? `Add ${adding} and open it to sign in` : "Pick a site";
  }
});

export const watchesOpen = () => open;
