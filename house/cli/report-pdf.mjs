#!/usr/bin/env node
// Reports as PDFs by hand (Stage 19), inside its computer:
//   report-pdf.mjs make <file.md> [--hidden]     a PDF beside the markdown
//   report-pdf.mjs research <Research/run folder>  report.pdf from report.md and evidence.md
//   report-pdf.mjs redo <mail id>                 an old message given its PDF in place (the old one
//                                                 kept in Mail/.before/): a research run's report with
//                                                 a summary, or each markdown file it carries
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { markdownPdf, researchPdf, researchSummary } from "../report-pdf.mjs";
import { readMail, rewrite } from "../mailbox.mjs";

const [what, arg, ...rest] = process.argv.slice(2);
const hidden = rest.includes("--hidden") ? { hidden: true } : {};
const MAIL = process.env.GLASS_HOUSE_MAIL || join(homedir(), "Desktop/Mail");
if (what === "make") console.log(await markdownPdf(resolve(arg), hidden));
else if (what === "research") console.log(await researchPdf(resolve(arg), hidden));
else if (what === "redo") {
  const m = readMail(MAIL, arg);
  if (!m) throw new Error(`no message ${arg}`);
  const dir = join(MAIL, arg);
  // a message with markdown files that is not a research run: each file as a PDF, the words kept
  if (!(existsSync(join(dir, "report.md")) && existsSync(join(dir, "evidence.md")))) {
    const files = [];
    for (const name of m.files) {
      if (!/\.(md|markdown)$/i.test(name)) {
        files.push(name);
        continue;
      }
      const r = await markdownPdf(join(dir, name), hidden);
      files.push(r.ok ? basename(r.file) : name);
    }
    rewrite(MAIL, arg, { files });
    console.log({ redone: arg, files });
    process.exit(0);
  }
  const r = await researchPdf(dir, hidden);
  if (!r.ok) throw new Error(`no PDF: ${r.error}`);
  const body = researchSummary(readFileSync(join(dir, "report.md"), "utf8"), { pdfName: "report.pdf" });
  rewrite(MAIL, arg, { body, files: ["report.pdf"] });
  console.log({ redone: arg, pages: r.pages, links: r.links });
} else {
  console.error("usage: report-pdf.mjs make <file.md> | research <folder> | redo <mail id>");
  process.exit(2);
}
