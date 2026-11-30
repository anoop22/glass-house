// Figures for reports (Stage 15, DR-13). Anoop, 24 Nov: pictures are the default, "why would I
// not want a rich image/diagram/graphics rich document". pi writes a diagram or chart as SVG (it
// knows how; nothing to install), and Make PDF draws it on its screen in the work column, keeps it
// as a PNG beside the report and shows it for a moment. The report then takes it with
// ![caption](figures/<name>.png), and the PDF (Stage 19) carries it.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { esc, printPdf } from "./report-pdf.mjs";

const slug = (s) =>
  String(s || "figure")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "figure";

// The page a figure is drawn on: the SVG (or HTML) as pi wrote it, on white, in the house's quiet
// type, inside #figure so Make PDF keeps exactly its size.
export function figurePage({ title, svg, html }) {
  const body = svg ? String(svg) : String(html || "");
  return `<!doctype html><meta charset="utf-8"><title>${esc(title)}</title>
<style>html,body{margin:0;background:#fff}#figure{display:inline-block;padding:20px;font:14px -apple-system,"Helvetica Neue",sans-serif;color:#14213d}#figure svg{display:block;max-width:none}</style>
<div id="figure">${body}</div>`;
}

// Draws one figure into <dir>/figures/. Resolves {ok, file, rel, width, height} or {ok:false, error}.
export async function drawFigure(dir, { title, svg, html }, opts = {}) {
  if (!svg && !html) return { ok: false, error: "give the figure as svg (or html)" };
  if (svg && !/<svg[\s>]/i.test(svg)) return { ok: false, error: "svg must be an <svg> element" };
  const folder = join(dir, "figures");
  mkdirSync(folder, { recursive: true });
  // named by its title; figures drawn at the same moment (a code-mode script) never share a name
  let name = `${slug(title)}.png`;
  for (let i = 2; existsSync(join(folder, name)); i++) name = `${slug(title)}-${i}.png`;
  const file = join(folder, name);
  const r = await printPdf(figurePage({ title, svg, html }), file, { title, hold: 3, ...opts });
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, file, rel: `figures/${name}`, width: r.width, height: r.height };
}
