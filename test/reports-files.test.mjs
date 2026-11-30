// Stage 19: files sent with their type and in ranges; reports laid out from markdown; the summary.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRange, sendFile, typeOf } from "../house/files.mjs";
import { mdToHtml, placesRead, reportHtml, researchSummary, shortTitle, splitResearch } from "../house/report-pdf.mjs";

test("types: video, sound, PDF and pictures are named, not octet-stream", () => {
  assert.equal(typeOf("glass-house-promo.mp4"), "video/mp4");
  assert.equal(typeOf("jingle.mp3"), "audio/mpeg");
  assert.equal(typeOf("welcome.wav"), "audio/wav");
  assert.equal(typeOf("report.pdf"), "application/pdf");
  assert.equal(typeOf("x.PNG"), "image/png");
  assert.equal(typeOf("x.bin"), "application/octet-stream");
});

test("ranges", () => {
  assert.deepEqual(parseRange("bytes=0-1", 100), { start: 0, end: 1 });
  assert.deepEqual(parseRange("bytes=90-", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
  assert.deepEqual(parseRange("bytes=0-500", 100), { start: 0, end: 99 });
  assert.deepEqual(parseRange("bytes=200-", 100), { unsatisfiable: true });
  assert.equal(parseRange(undefined, 100), null);
  assert.equal(parseRange("bytes=0-1,5-6", 100), null);
});

test("a file answers a range with 206 and its length, as players ask", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-files-"));
  const f = join(dir, "clip.mp4");
  writeFileSync(f, Buffer.from("0123456789"));
  const srv = createServer((req, res) => sendFile(req, res, f)).listen(0);
  const port = srv.address().port;
  const part = await fetch(`http://127.0.0.1:${port}/`, { headers: { Range: "bytes=2-4" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-type"), "video/mp4");
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(part.headers.get("accept-ranges"), "bytes");
  assert.equal(await part.text(), "234");
  const whole = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-length"), "10");
  assert.equal(await whole.text(), "0123456789");
  const bad = await fetch(`http://127.0.0.1:${port}/`, { headers: { Range: "bytes=50-" } });
  assert.equal(bad.status, 416);
  srv.close();
});

test("markdown: nested lists, tables, links kept, everything escaped", () => {
  const links = [];
  const h = mdToHtml("## Head\n\n- one [a](https://a.example/x)\n  - inner <b>\n- two\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n---\n\n> quote", { links });
  assert.match(h, /<h2>Head<\/h2>/);
  assert.match(h, /<ul><li>one <a href="https:\/\/a.example\/x">a<\/a><ul><li>inner &lt;b&gt;<\/li><\/ul><\/li><li>two<\/li><\/ul>/);
  assert.match(h, /<table><thead><tr><th>x<\/th><th>y<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  assert.match(h, /<hr>/);
  assert.match(h, /<blockquote><p>quote<\/p><\/blockquote>/);
  assert.deepEqual(links, [{ text: "a", url: "https://a.example/x" }]);
});

test("a picture beside the markdown goes inside the page", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-md-"));
  writeFileSync(join(dir, "p.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const h = mdToHtml("![A chart](p.png)\n\n![gone](nope.png)", { base: dir });
  assert.match(h, /<img src="data:image\/png;base64,iVBORw=="/);
  assert.match(h, /picture not found: nope.png/);
});

const REPORT = `# What is the best Mac for 70B models? I want a long answer with every detail.

Deep research, standard, 15-minute budget: 11:33 to 11:37 (4.4 minutes).

## What it found

### The answer for you

**The Mac Studio M5 Max** is the pick. [Apple](https://apple.com/mac-studio)

### Prices

More words.

## What disagrees

- Some say wait.

## How far it looked

12 places read on 9 sites.

- open web (Claude Code): 10 opened, 20 claims
- signed in: reddit.com: 2 opened, 3 claims
`;

test("a research report: its parts, a short title, the places read", () => {
  const r = splitResearch(REPORT);
  assert.equal(r.question, "What is the best Mac for 70B models? I want a long answer with every detail.");
  assert.match(r.meta, /^Deep research/);
  assert.equal(shortTitle(r.question), "What is the best Mac for 70B models?");
  assert.deepEqual(placesRead(REPORT), [
    { label: "open web (Claude Code)", opened: 10, claims: 20 },
    { label: "signed in: reddit.com", opened: 2, claims: 3 },
  ]);
  const html = reportHtml({ markdown: REPORT, appendix: "# Evidence\n\n- s1 [x](https://x.example)" });
  assert.match(html, /<h1>What is the best Mac for 70B models\?<\/h1>/);
  assert.match(html, /class="question"/);
  assert.match(html, /<figure class="chart">/);
  assert.match(html, /<section class="sources"><h2>Sources<\/h2>/);
  assert.match(html, /<section class="appendix">/);
});

test("the message gets a summary: the question in a line, the answer, what is inside", () => {
  const s = researchSummary(REPORT, { pdfName: "report.pdf" });
  assert.match(s, /^> What is the best Mac for 70B models\?/);
  assert.match(s, /\*\*The Mac Studio M5 Max\*\* is the pick/);
  assert.match(s, /\*\*In the report \(report.pdf\):\*\* The answer for you · Prices/);
  assert.match(s, /12 places read on 9 sites\./);
  assert.doesNotMatch(s, /More words/);
});

// Stage 19 broke the page for ten minutes with a name declared twice: every page script must parse.
test("every page script parses", async () => {
  const { execFileSync } = await import("node:child_process");
  const { readdirSync } = await import("node:fs");
  for (const f of readdirSync("page").filter((n) => n.endsWith(".js"))) execFileSync(process.execPath, ["--check", join("page", f)]);
});

test("a note with a title and an italic line is not taken for a research question", () => {
  const r = splitResearch("# Long Lake's philosophy\n\n*Research note, 24 November 2026.*\n\n## The answer\n\nWords.");
  assert.equal(r.question, null);
  const html = reportHtml({ markdown: "# Long Lake's philosophy\n\n*Research note.*\n\n## The answer\n\nWords." });
  assert.match(html, /<h1>Long Lake&#39;s philosophy<\/h1>/);
  assert.doesNotMatch(html, /The question/);
});
