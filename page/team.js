// The team (Stage 16): its members as filed in Team/ on its Desktop, one row each, the quiet way
// the watches show. Read only: the files are the truth, and a new member is a new file (he adds one
// in its Finder, or asks pi). A row opens to the member's whole file and its runs.
import { esc } from "./md.js";

const $ = (id) => document.getElementById(id);
let api = null;
let rows = null;
let open = null;
const day = (iso) => {
  if (!iso) return "never";
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" });
};
const kinds = (list) => list.map((x) => `<span class="tkind" title="${esc(x)}">${esc(x)}</span>`).join("");
const spendShort = (s) => esc(String(s || "").split("(")[0].trim());

export function initTeam(apiFn) {
  api = apiFn;
  $("teamview").addEventListener("click", (e) => {
    const r = e.target.closest("[data-member]");
    if (e.target.closest("[data-teamback]")) {
      open = null;
      return draw();
    }
    if (r) {
      open = r.dataset.member;
      draw();
    }
  });
  new ResizeObserver(([e]) => $("teamview").classList.toggle("narrow", e.contentRect.width > 0 && e.contentRect.width < 560)).observe($("teamview"));
}

export async function drawTeam() {
  const r = await api("team").catch((e) => ({ error: e.message }));
  if (r.error && !rows) {
    // the house away (a fetch that failed, or the relay's 502/503): plain words, not the error
    const away = /fetch|network|load failed|bad gateway|service unavailable|not running/i.test(r.error);
    $("teamview").innerHTML = `<div class="none">${esc(away ? "Can't reach the house just now. The team shows here when it's back." : r.error)}</div>`;
    return;
  }
  if (!r.error) rows = r.rows;
  draw();
}

function draw() {
  if (open) {
    const m = rows.find((x) => x.file === open);
    if (m) return drawOne(m);
    open = null;
  }
  $("teamview").innerHTML = `<div class="tintro">Who it can give work to. One file each in <code>Team/</code> on its Desktop; a new file is a new member.</div>
  <table class="wtable ttable"><thead><tr><th>Member</th><th>Model</th><th>Good at</th><th>Takes in</th><th>Makes</th><th>Spends</th><th>Runs</th></tr></thead><tbody>
  ${rows
    .map(
      (m) => `<tr class="wrow${m.problems.length ? " bad" : ""}" data-member="${esc(m.file)}">
      <td class="tname"><b>${esc(m.name)}</b><small>${esc(m.app || "")}${m.role ? ` · ${esc(m.role)}` : ""}</small></td>
      <td class="tmodel">${esc(m.model || "")}</td>
      <td class="tgood"><span>${esc((m.goodAt || "").replace(/\s*\(Anoop, \d+ \w+\)/, ""))}</span></td>
      <td>${kinds(m.takesIn)}</td><td>${kinds(m.makes)}</td>
      <td class="tspend">${spendShort(m.spends)}</td>
      <td class="truns">${m.runs ? `${m.runs} · ${esc(day(m.lastUsed))}` : `<span class="faint">never</span>`}</td></tr>`,
    )
    .join("")}
  </tbody></table>`;
}

function drawOne(m) {
  $("teamview").innerHTML = `<div class="tone">
    <button class="link" data-teamback>‹ Team</button>
    <h3>${esc(m.name)}</h3>
    <dl>
      <dt>App</dt><dd>${esc(m.app || "")}${m.role ? ` (${esc(m.role)})` : ""}</dd>
      <dt>Model</dt><dd>${esc(m.model || "")}</dd>
      <dt>Good at</dt><dd>${esc(m.goodAt || "")}</dd>
      <dt>Takes in</dt><dd>${kinds(m.takesIn)}</dd>
      <dt>Makes</dt><dd>${kinds(m.makes)}</dd>
      <dt>Spends</dt><dd>${esc(m.spends || "")}</dd>
      <dt>Runs</dt><dd>${m.runs ? `${m.runs}, last ${esc(day(m.lastUsed))}` : "never used"}</dd>
    </dl>
    ${m.notes ? `<p class="tnotes">${esc(m.notes)}</p>` : ""}
    ${m.problems.length ? `<p class="warn">${esc(m.problems.join("; "))}</p>` : ""}
    <p class="faint">Team/${esc(m.file)}</p>
  </div>`;
}
