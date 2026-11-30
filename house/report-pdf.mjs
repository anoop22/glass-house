// Reports as PDFs (Stage 19, RV-1, RV-2). Anoop, 24 Nov: reports came as markdown that "does not
// display well" in the message, and he wanted PDFs "because they can embed images and
// hyperlinks". The markdown stays on disk as the source; from it the house lays out a page (its
// headings, clickable links, tables, pictures, a chart of where it looked, the sources at the end,
// and the evidence as an appendix) and Make PDF (pdf/MakePDF.swift) prints it to a PDF on its
// screen, where he can watch it being made (Stage 18). The message itself gets a short summary.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { consoleLine } from "./console.mjs";
import { visible } from "./workwin.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[report-pdf]", ...a);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---------------------------------------------------------------- markdown to HTML
// Enough of CommonMark and GitHub's tables for what pi and the house write: headings, paragraphs,
// nested lists, quotes, code, rules, tables, pictures, links. Everything is escaped first, so
// nothing in a report becomes markup of its own.
const IMG_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };

// a picture beside the markdown is put inside the page itself, so the PDF carries it
export function imageSource(src, base) {
  if (/^(https?:|data:)/i.test(src)) return src;
  const f = isAbsolute(src) ? src : resolve(base || ".", src.replace(/^~\//, homedir() + "/"));
  const type = IMG_TYPES[extname(f).toLowerCase()];
  if (!type || !existsSync(f)) return null;
  return `data:${type};base64,${readFileSync(f).toString("base64")}`;
}

export function inline(s, ctx = {}) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let t = String(s);
  t = t.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  t = t.replace(/!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g, (_, alt, src, cap) => {
    const s2 = imageSource(src, ctx.base);
    if (!s2) return hold(`<span class="missing">[picture not found: ${esc(src)}]</span>`);
    return hold(`<figure><img src="${esc(s2)}" alt="${esc(alt)}">${cap || alt ? `<figcaption>${esc(cap || alt)}</figcaption>` : ""}</figure>`);
  });
  t = t.replace(/\[([^\]\n]+)\]\(((?:https?:|mailto:)[^\s)]+(?:\([^\s)]*\))?[^\s)]*)\)/g, (_, text, url) => {
    ctx.links?.push({ text: text.replace(/[*_`]/g, ""), url });
    return hold(`<a href="${esc(url)}">${inline(text, { ...ctx, links: null })}</a>`);
  });
  t = t.replace(/(^|[\s(])((?:https?:\/\/)[^\s<]+[^\s<.,;:!?)])/g, (_, pre, url) => {
    ctx.links?.push({ text: url, url });
    return pre + hold(`<a href="${esc(url)}">${esc(url.replace(/^https?:\/\/(www\.)?/, ""))}</a>`);
  });
  t = esc(t)
    .replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/__([^_\n]+)__/g, "<b>$1</b>")
    .replace(/(^|[\s(“"])\*([^*\n]+)\*(?=[\s).,;:!?”"]|$)/g, "$1<i>$2</i>")
    .replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,;:!?]|$)/g, "$1<i>$2</i>")
    .replace(/~~([^~\n]+)~~/g, "<s>$1</s>");
  return t.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[i]);
}

const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const indentOf = (l) => l.match(/^\s*/)[0].replace(/\t/g, "    ").length;

function list(lines, i, ctx) {
  const base = indentOf(lines[i]);
  const ordered = /^\s*\d/.test(lines[i]);
  const start = ordered ? Number(lines[i].match(/^\s*(\d+)/)[1]) : 1;
  const items = [];
  while (i < lines.length) {
    const l = lines[i];
    const m = l.match(LIST);
    if (m && indentOf(l) === base) {
      items.push({ text: [m[3]], sub: [] });
      i++;
    } else if (m && indentOf(l) > base && items.length) {
      const r = list(lines, i, ctx);
      items.at(-1).sub.push(r.html);
      i = r.i;
    } else if (l.trim() && indentOf(l) > base && items.length && !m) {
      items.at(-1).text.push(l.trim());
      i++;
    } else if (!l.trim() && i + 1 < lines.length && LIST.test(lines[i + 1]) && indentOf(lines[i + 1]) >= base) {
      i++;
    } else break;
  }
  const tag = ordered ? "ol" : "ul";
  const html = `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${items.map((it) => `<li>${inline(it.text.join(" "), ctx)}${it.sub.join("")}</li>`).join("")}</${tag}>`;
  return { html, i };
}

const cells = (l) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

export function mdToHtml(src, ctx = {}) {
  const lines = String(src ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (/^\s*```/.test(l)) {
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) body.push(lines[i++]);
      i++;
      out.push(`<pre><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = Math.min(6, h[1].length + (ctx.shift || 0));
      out.push(`<h${level}>${inline(h[2], ctx)}</h${level}>`);
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) {
      out.push("<hr>");
      i++;
      continue;
    }
    if (l.includes("|") && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
      const head = cells(l);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim()) rows.push(cells(lines[i++]));
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c, ctx)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c, ctx)}</td>`).join("")}</tr>`).join("")}</tbody></table>`);
      continue;
    }
    if (LIST.test(l)) {
      const r = list(lines, i, ctx);
      out.push(r.html);
      i = r.i;
      continue;
    }
    if (/^\s*>/.test(l)) {
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${mdToHtml(q.join("\n"), ctx)}</blockquote>`);
      continue;
    }
    if (!l.trim()) {
      i++;
      continue;
    }
    const p = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|>|([-*+]|\d+[.)])\s)/.test(lines[i])) p.push(lines[i++]);
    if (!p.length) p.push(lines[i++]);
    out.push(`<p>${p.map((x) => inline(x.trim(), ctx)).join(" ")}</p>`);
  }
  return out.join("\n");
}

// ---------------------------------------------------------------- a research report's parts
// report.md (house/research.mjs reportMd): "# <question>", a line on the run, then the sections.
export function splitResearch(text) {
  const s = String(text).replace(/\r\n/g, "\n");
  // only a run's own report: its second line says it was deep research (a note pi writes with a
  // title and an italic line under it is not a question)
  const m = s.match(/^#\s+([^\n]+)\n+(Deep research[^\n]*)\n/);
  if (!m) return { question: null, meta: null, body: s };
  return { question: m[1].trim(), meta: m[2].trim(), body: s.slice(m[0].length) };
}

// A title a person would give it: the question's first sentence, cut at a word.
export function shortTitle(text, n = 110) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const first = t.match(/^(.+?[.?!])(\s|$)/)?.[1] || t;
  if (first.length <= n) return first;
  return first.slice(0, n).replace(/\s+\S*$/, "") + "…";
}

// The sections of a markdown body, by their "## " headings.
export function sections(body) {
  const out = [];
  let cur = { title: null, text: [] };
  for (const l of String(body).split("\n")) {
    const h = l.match(/^##\s+(.*)/);
    if (h) {
      out.push(cur);
      cur = { title: h[1].trim(), text: [] };
    } else cur.text.push(l);
  }
  out.push(cur);
  return out.map((x) => ({ title: x.title, text: x.text.join("\n").trim() })).filter((x) => x.title || x.text);
}

// "- open web (Claude Code): 15 opened, 46 claims, 15 disagreeing" -> bars
export function placesRead(text) {
  const rows = [];
  for (const m of String(text).matchAll(/^\s*[-*]\s+(.+?):\s+(\d+)\s+opened(?:,\s+(\d+)\s+claims?)?/gm)) rows.push({ label: m[1], opened: Number(m[2]), claims: Number(m[3] || 0) });
  return rows;
}

export function barChart(rows, { title = "Where it looked" } = {}) {
  if (!rows.length) return "";
  const max = Math.max(1, ...rows.map((r) => Math.max(r.opened, r.claims)));
  const W = 480;
  const label = 170;
  const bar = W - label - 75;
  const rowH = 34;
  const H = rows.length * rowH + 28;
  const g = rows
    .map((r, i) => {
      const y = 22 + i * rowH;
      const w1 = Math.max(2, (r.opened / max) * bar);
      const w2 = Math.max(r.claims ? 2 : 0, (r.claims / max) * bar);
      return `<text x="0" y="${y + 11}" class="l">${esc(r.label.length > 30 ? r.label.slice(0, 29) + "…" : r.label)}</text>
<rect x="${label}" y="${y}" width="${w1}" height="11" rx="2" class="a"/><text x="${label + w1 + 5}" y="${y + 9.5}" class="n">${r.opened} read</text>
${r.claims ? `<rect x="${label}" y="${y + 14}" width="${w2}" height="11" rx="2" class="b"/><text x="${label + w2 + 5}" y="${y + 23.5}" class="n">${r.claims} claims</text>` : ""}`;
    })
    .join("\n");
  return `<figure class="chart"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${esc(title)}">
<style>.l{font:11px -apple-system,Helvetica,sans-serif;fill:#14213d}.n{font:10px -apple-system,Helvetica,sans-serif;fill:#6b7489}.a{fill:#2a6fdb}.b{fill:#9fc0f0}</style>
<rect x="0" y="2" width="9" height="9" rx="1.5" class="a"/><text x="13" y="10" class="n">places read</text><rect x="86" y="2" width="9" height="9" rx="1.5" class="b"/><text x="99" y="10" class="n">claims noted</text>
${g}</svg><figcaption>${esc(title)}</figcaption></figure>`;
}

// ---------------------------------------------------------------- the page
const CSS = `
@page { margin: 0; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; }
body { margin: 0; padding: 0 54px; font: 10.5pt/1.5 -apple-system, "Helvetica Neue", Helvetica, sans-serif; color: #14213d; }
header { padding: 18px 0 14px; border-bottom: 2px solid #14213d; margin-bottom: 14px; }
.brand { font-size: 8.5pt; letter-spacing: .08em; text-transform: uppercase; color: #6b7489; }
h1 { font-size: 20pt; line-height: 1.2; margin: 6px 0 6px; }
.meta { color: #6b7489; font-size: 9pt; margin: 0; }
.question { background: #f4f6fa; border-left: 3px solid #2a6fdb; padding: 9px 12px; margin: 12px 0 4px; font-size: 9.5pt; }
.question b { display: block; font-size: 8pt; letter-spacing: .06em; text-transform: uppercase; color: #6b7489; margin-bottom: 3px; }
h2 { font-size: 14pt; margin: 22px 0 6px; padding-bottom: 3px; border-bottom: 1px solid #e0e4ec; break-after: avoid; }
h3 { font-size: 11.5pt; margin: 16px 0 4px; break-after: avoid; }
h4, h5, h6 { font-size: 10.5pt; margin: 12px 0 3px; break-after: avoid; }
p { margin: 0 0 8px; orphans: 3; widows: 3; }
ul, ol { margin: 0 0 8px; padding-left: 20px; }
li { margin: 2px 0; }
a { color: #1f5fc4; text-decoration: none; border-bottom: 0.5px solid #9fc0f0; }
blockquote { margin: 8px 0; padding: 4px 12px; border-left: 3px solid #d5dbe6; color: #3b4660; }
code { font: 9pt ui-monospace, Menlo, monospace; background: #f4f6fa; padding: 0 3px; border-radius: 3px; }
pre { background: #f4f6fa; padding: 8px 10px; border-radius: 4px; white-space: pre-wrap; break-inside: avoid; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 8px 0 12px; font-size: 9pt; break-inside: avoid; }
th, td { border: 1px solid #e0e4ec; padding: 4px 6px; text-align: left; vertical-align: top; }
th { background: #f4f6fa; }
figure { margin: 10px 0 14px; text-align: center; break-inside: avoid; }
figure img { max-width: 100%; max-height: 420px; border-radius: 4px; }
figcaption { font-size: 8.5pt; color: #6b7489; margin-top: 4px; }
figure.chart svg { max-width: 100%; height: auto; }
hr { border: 0; border-top: 1px solid #e0e4ec; margin: 14px 0; }
.missing { color: #b23a3a; font-size: 9pt; }
.sources { page-break-before: always; }
.sources ol { font-size: 9pt; }
.sources li { margin: 3px 0; break-inside: avoid; }
.sources .dom { color: #6b7489; }
.appendix { page-break-before: always; font-size: 9pt; }
.appendix h2 { font-size: 12.5pt; }
.appendix h3 { font-size: 10.5pt; }
`;

const domainOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

export function sourcesHtml(links) {
  const seen = new Map();
  for (const l of links) {
    const key = l.url.replace(/#.*$/, "").replace(/\/$/, "");
    if (!seen.has(key)) seen.set(key, l);
  }
  if (!seen.size) return "";
  const items = [...seen.values()].map((l) => `<li><a href="${esc(l.url)}">${esc(l.text === l.url ? domainOf(l.url) : l.text)}</a> <span class="dom">· ${esc(domainOf(l.url))}</span></li>`);
  return `<section class="sources"><h2>Sources</h2><p class="meta">Every page this report links to, in the order it first appears (${seen.size}).</p><ol>${items.join("")}</ol></section>`;
}

// The whole page. kind "research" (from report.md and evidence.md) or "note" (any markdown).
export function reportHtml({ markdown, base = ".", title = null, brand = "Glass House", appendix = null, appendixTitle = "Appendix: the evidence", madeAt = new Date() }) {
  const links = [];
  const ctx = { base, links };
  const r = splitResearch(markdown);
  let head;
  let body = r.body;
  if (r.question) {
    head = `<div class="brand">${esc(brand)} · Research report</div><h1>${esc(title || shortTitle(r.question))}</h1>${r.meta ? `<p class="meta">${esc(r.meta)}</p>` : ""}<div class="question"><b>The question</b>${inline(r.question, ctx)}</div>`;
  } else {
    const h1 = String(markdown).match(/^#\s+(.+)$/m);
    if (h1) body = String(markdown).replace(h1[0], "");
    head = `<div class="brand">${esc(brand)} · ${esc(madeAt.toLocaleDateString("en-US", { day: "numeric", month: "long", year: "numeric" }))}</div><h1>${esc(title || h1?.[1] || "A note")}</h1>`;
  }
  const html = sections(body)
    .map((s) => {
      const text = mdToHtml(s.text, ctx);
      const chart = s.title && /how far it looked|where it looked/i.test(s.title) ? barChart(placesRead(s.text)) : "";
      return `${s.title ? `<h2>${inline(s.title, ctx)}</h2>` : ""}${text}${chart}`;
    })
    .join("\n");
  const sources = sourcesHtml(links);
  const app = appendix ? `<section class="appendix"><h2>${esc(appendixTitle)}</h2>${mdToHtml(String(appendix).replace(/^#\s+.*\n/, ""), { base, links: [], shift: 1 })}</section>` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title || shortTitle(r.question || "Report"))}</title><style>${CSS}</style></head><body><header>${head}</header>${html}${sources}${app}</body></html>`;
}

// ---------------------------------------------------------------- the summary in the message
// The message shows what he needs at a glance: the question in a line, the answer, what is in
// the PDF and how far it looked. The whole report is the PDF.
export function researchSummary(markdown, { pdfName = "the PDF" } = {}) {
  const r = splitResearch(markdown);
  const secs = sections(r.body);
  const found = secs.find((s) => /what it found/i.test(s.title || "")) || secs.find((s) => s.title) || { text: r.body };
  // the answer: the first sub-section of "What it found" when it has them, else its opening
  const subs = found.text.split(/\n(?=###\s)/);
  let answer = (/^###\s/.test(subs[0]) ? subs[0] : subs[0].trim() ? subs[0] : subs[1] || "").replace(/^###\s+.*\n/, "").trim();
  const paras = answer.split(/\n\s*\n/);
  if (answer.length > 1800) {
    answer = "";
    for (const p of paras) {
      if (answer && answer.length + p.length > 1800) break;
      answer += (answer ? "\n\n" : "") + p;
    }
  }
  const inside = secs.filter((s) => s.title).map((s) => s.title);
  const subHeads = [...found.text.matchAll(/^###\s+(.+)$/gm)].map((m) => m[1].trim());
  const far = secs.find((s) => /how far it looked/i.test(s.title || ""))?.text.split("\n")[0] || "";
  const out = [];
  if (r.question) out.push(`> ${shortTitle(r.question, 220)}`);
  if (r.meta) out.push(`*${r.meta}*`);
  out.push(answer);
  if (subHeads.length > 1 || inside.length) out.push(`**In the report (${pdfName}):** ${(subHeads.length > 1 ? subHeads : inside).join(" · ")}`);
  if (far) out.push(far);
  return out.filter(Boolean).join("\n\n");
}

// ---------------------------------------------------------------- making it
// Where Make PDF is: inside its computer ~/House/MakePDF.app; on the Mac, the one built in pdf/.
export function makerPath() {
  const env = process.env.GLASS_HOUSE_MAKEPDF;
  for (const p of [env, join(homedir(), "House/MakePDF.app/Contents/MacOS/MakePDF"), join(ROOT, "pdf/build/MakePDF.app/Contents/MacOS/MakePDF")]) if (p && existsSync(p)) return p;
  return null;
}

// Lays out the page and prints it to `out`. Resolves {ok, pages, links} or {ok: false, error}.
// The page goes in a temporary folder (its pictures are inside it), never beside his files.
export function printPdf(html, out, { title = null, hidden = !visible(), hold = 6, timeoutMs = 150000 } = {}) {
  const bin = makerPath();
  if (!bin) return Promise.resolve({ ok: false, error: "Make PDF is not installed here" });
  mkdirSync(dirname(out), { recursive: true });
  const tmp = join(tmpdir(), "glass-house-pdf");
  mkdirSync(tmp, { recursive: true });
  const page = join(tmp, `${Date.now()}-${basename(out).replace(/\.pdf$/i, "")}.html`);
  writeFileSync(page, html);
  rmSync(out + ".json", { force: true });
  const args = [page, out, "--hold", String(hold), ...(title ? ["--title", title] : []), ...(hidden ? ["--hidden"] : [])];
  const kind = /\.png$/i.test(out) ? "figure" : "PDF";
  consoleLine(`${kind}: making ${basename(out)}${hidden ? "" : " on the screen"}`);
  return new Promise((done) => {
    // through LaunchServices, so it reaches its screen whether the house or a shell asked; -W waits
    // for it to finish (its answer is the .json it writes)
    const app = bin.replace(/\/Contents\/MacOS\/[^/]+$/, "");
    const [cmd, argv] = app.endsWith(".app") ? ["/usr/bin/open", ["-n", "-W", app, "--args", ...args]] : [bin, args];
    execFile(cmd, argv, { timeout: timeoutMs }, (err, stdout) => {
      let r = null;
      try {
        r = JSON.parse(readFileSync(out + ".json", "utf8"));
      } catch {
        try {
          r = JSON.parse(String(stdout).trim().split("\n").at(-1));
        } catch {}
      }
      rmSync(out + ".json", { force: true });
      rmSync(page, { force: true });
      if (!r) r = { ok: false, error: err?.message || "Make PDF said nothing" };
      if (r.ok && !existsSync(out)) r = { ok: false, error: "no PDF was written" };
      consoleLine(r.ok ? (kind === "figure" ? `figure: ${basename(out)} drawn, ${r.width}x${r.height}` : `PDF: ${basename(out)} made, ${r.pages} pages, ${r.links} links`) : `${kind}: ${basename(out)} not made: ${r.error}`);
      debug(out, r);
      done(r);
    });
  });
}

// A research run's report: report.pdf beside report.md, from it and evidence.md.
export async function researchPdf(dir, opts = {}) {
  const md = readFileSync(join(dir, "report.md"), "utf8");
  const ev = existsSync(join(dir, "evidence.md")) ? readFileSync(join(dir, "evidence.md"), "utf8") : null;
  const title = shortTitle(splitResearch(md).question || "Research report");
  const out = join(dir, "report.pdf");
  const r = await printPdf(reportHtml({ markdown: md, base: dir, appendix: ev }), out, { title, ...opts });
  return { ...r, file: r.ok ? out : null, title };
}

// Any markdown file (a team's output, a digest, a note pi sends): a PDF of the same name beside it.
export async function markdownPdf(file, { title = null, out = null, ...opts } = {}) {
  const md = readFileSync(file, "utf8");
  const pdf = out || file.replace(/\.(md|markdown)$/i, "") + ".pdf";
  const r = await printPdf(reportHtml({ markdown: md, base: dirname(file), title }), pdf, { title: title || basename(file), ...opts });
  return { ...r, file: r.ok ? pdf : null };
}
