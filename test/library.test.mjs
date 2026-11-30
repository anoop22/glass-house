// Stage 20: his Library as files, the same page shared twice staying one link, search by words
// and by meaning (a stand-in embedder here; the real one runs inside its computer), and the
// interests file read back.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library, kindOf, normalUrl, parseLink, linkText, shortLink } from "../house/library.mjs";
import { readInterests, interestsBrief } from "../house/interests.mjs";
import { htmlText, postText, statusId, videoId, timedTranscript, clock, seconds, spread } from "../house/library-read.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-library-"));

test("addresses: tracking dropped, twitter is x, youtu.be is youtube", () => {
  assert.equal(normalUrl("https://twitter.com/a/status/123?s=12&t=abc"), "https://x.com/a/status/123");
  assert.equal(normalUrl("https://x.com/a/status/123?a=CSJ4&s=12"), "https://x.com/a/status/123");
  assert.equal(normalUrl("https://youtu.be/dQw4w9WgXcQ?si=xyz"), "https://youtube.com/watch?v=dQw4w9WgXcQ");
  assert.equal(normalUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42&si=1"), "https://youtube.com/watch?v=dQw4w9WgXcQ&t=42");
  assert.equal(normalUrl("https://m.youtube.com/shorts/abcdefghijk"), "https://youtube.com/watch?v=abcdefghijk");
  assert.equal(normalUrl("https://example.com/post/?utm_source=x&id=4"), "https://example.com/post?id=4");
  assert.equal(normalUrl("ftp://x"), null);
  assert.equal(kindOf("https://x.com/a/status/1"), "post");
  assert.equal(kindOf("https://youtube.com/watch?v=1"), "video");
  assert.equal(statusId("https://x.com/a/status/2122725653833244769"), "2122725653833244769");
  assert.equal(videoId("https://youtube.com/watch?v=dQw4w9WgXcQ"), "dQw4w9WgXcQ");
});

test("a link is one plain file; the same page again adds the note and keeps one file", () => {
  const lib = new Library(tmp());
  const a = lib.add({ url: "https://x.com/jacsebl/status/2122725653833244769?s=12", title: "The bitter lesson is coming for software engineering", note: "coding agents will find the abstractions", saved: new Date("2026-11-20T10:00:00"), from: "Sage" });
  assert.equal(a.added, true);
  const b = lib.add({ url: "https://twitter.com/jacsebl/status/2122725653833244769", note: "make a video on this", from: "iPhone", saved: new Date("2026-11-24T09:00:00") });
  assert.equal(b.added, false);
  const files = readdirSync(lib.links);
  assert.equal(files.length, 1);
  assert.match(files[0], /^2026-11-20 The bitter lesson/);
  const text = readFileSync(join(lib.links, files[0]), "utf8");
  assert.match(text, /^address: https:\/\/x\.com\/jacsebl\/status\/2122725653833244769$/m);
  assert.match(text, /^from: Sage, iPhone$/m);
  assert.match(text, /^saved: 2026-11-24 09:00$/m);
  assert.match(text, /## Note in Sage\ncoding agents will find the abstractions/);
  assert.match(text, /## His note\nmake a video on this/);
  // a page whose text has its own "## " lines can't break the file into false sections
  const l = lib.all()[0];
  l.sections["The page"] = "## Not a section\nwords";
  lib.write(l);
  const back = parseLink(readFileSync(join(lib.links, files[0]), "utf8"));
  assert.equal(Object.keys(back.sections).includes("Not a section"), false);
  assert.equal(lib.unread().length, 1);
  assert.equal(shortLink(lib.all()[0]).file, `Library/Links/${files[0]}`);
});

test("search: words find the named thing; meaning finds what has none of the words; dates narrow it", async () => {
  const lib = new Library(tmp());
  const add = (url, title, what, saved) => {
    const { link } = lib.add({ url, title, saved: new Date(saved) });
    link.sections["What it is"] = what;
    lib.write(link);
  };
  add("https://x.com/h/status/1", "pi-H3 open video model", "A fast open-source video generation model running in two to four steps.", "2026-11-21T10:00:00");
  add("https://x.com/o/status/2", "Kuroko turn-taking model", "A small open-weights model that decides when a voice agent should speak.", "2026-11-19T10:00:00");
  add("https://x.com/g/status/3", "Swarm riding", "Principles for engineering with many coding agents at once in the cloud.", "2026-10-10T10:00:00");
  // a stand-in for the meaning model: each text as which of three ideas it is about
  const ideas = [/video|film|clip/i, /voice|speak|talk|conversation/i, /agent|swarm|coding/i];
  const embed = async (texts) =>
    texts.map((t) => {
      const v = ideas.map((r) => (r.test(t) ? 1 : 0));
      const n = Math.hypot(...v) || 1;
      return v.map((x) => x / n);
    });
  assert.equal(await lib.index(embed, "test"), 3);
  assert.equal(await lib.index(embed, "test"), 0, "nothing changed, nothing embedded again");
  const words = await lib.search("pi-H3", {});
  assert.equal(words[0].link.title, "pi-H3 open video model");
  const meaning = await lib.search("when should the assistant talk in a conversation", { embed });
  assert.equal(meaning[0].link.title, "Kuroko turn-taking model");
  const lastMonth = await lib.search("agents", { embed, since: "2026-11-01" });
  assert.ok(!lastMonth.some((r) => r.link.title === "Swarm riding"));
  const newest = await lib.search("", { limit: 1 });
  assert.equal(newest[0].link.title, "pi-H3 open video model");
});

test("reading helpers: a post as text, a page's words", () => {
  const t = postText({ author: { name: "Jacob", screen_name: "jacsebl" }, text: "Engineers want to encode their ideas", raw_text: { facets: [{ type: "url", replacement: "https://x.com/i/article/1" }] }, likes: 110, media: { all: [{ type: "video", duration: 31.2 }] } });
  assert.match(t, /@jacsebl/);
  assert.match(t, /Links: https:\/\/x\.com\/i\/article\/1/);
  assert.match(t, /Media: video 31 s/);
  const h = htmlText('<html><head><title>A &amp; B</title><meta name="description" content="about it"></head><body><script>x()</script><p>One</p><p>Two</p></body></html>');
  assert.equal(h.title, "A & B");
  assert.equal(h.description, "about it");
  assert.match(h.text, /One\s*\n\s*Two/);
});

test("the interests file is read back with its shared links", () => {
  const d = tmp();
  writeFileSync(
    join(d, "interests.md"),
    "# His interests\n\n## Open video models\n\n- **Why**: he saves new video models\n- **Look for**: open weights, speed\n- **Search**: Google: open video model · X: video model open weights · YouTube: AI video model\n- **From what he shared**: [2026-11-21 pi-H3.md](Links/2026-11-21%20pi-H3.md) · [2026-11-20 x.md](Links/x.md)\n",
  );
  const r = readInterests(d);
  assert.equal(r.items[0].name, "Open video models");
  assert.deepEqual(r.items[0].links, ["2026-11-21 pi-H3.md", "2026-11-20 x.md"]);
  assert.equal(r.items[0].search.X, "video model open weights");
  assert.match(interestsBrief(d), /Open video models: open weights, speed \(shared: 2026-11-21 pi-H3\.md/);
});

test("a link saved with no title is renamed by its title once read", () => {
  const lib = new Library(tmp());
  const { link } = lib.add({ url: "https://youtube.com/watch?v=rbu7Zu5X1zI&is=abc", saved: new Date("2026-11-24T19:03:00") });
  assert.equal(link.file, "2026-11-24 youtube.com.md");
  assert.equal(link.address, "https://youtube.com/watch?v=rbu7Zu5X1zI");
  link.title = "How I animate 3Blue1Brown";
  lib.write(link);
  lib.retitle(link);
  assert.deepEqual(readdirSync(lib.links), ["2026-11-24 How I animate 3Blue1Brown.md"]);
  lib.retitle(link);
  assert.equal(readdirSync(lib.links).length, 1, "a titled file stays as it is");
});

test("a transcript keeps its times, about every 30 s, so ideas can be pointed at", () => {
  const ev = [0, 4, 12, 31, 40, 95, 3700].map((s, i) => ({ tStartMs: s * 1000, segs: [{ utf8: `w${i}` }] }));
  assert.equal(timedTranscript(ev), "[0:00] w0 w1 w2\n[0:31] w3 w4\n[1:35] w5\n[1:01:40] w6");
  assert.equal(clock(3700), "1:01:40");
  assert.equal(seconds("1:01:40"), 3700);
  assert.equal(seconds("2:39"), 159);
  const long = "a".repeat(100) + "M".repeat(100) + "z".repeat(100);
  const s = spread(long, 90);
  assert.ok(s.startsWith("a") && s.includes("M") && s.endsWith("z"));
});

test("links Sage sent before its fields were kept are put right from Sage's rows", () => {
  const lib = new Library(tmp());
  lib.add({ url: "https://x.com/a/status/1?s=12", note: "AI description from Sage's card", saved: new Date("2026-11-24T19:25:06Z"), from: "iPhone" });
  lib.add({ url: "https://x.com/b/status/2", note: "my own words", saved: new Date("2026-11-24T19:01:00Z"), from: "iPhone" });
  const n = lib.repairFromSage([{ url: "https://x.com/a/status/1", note: "AI description from Sage's card", about: "Sage says", summary: "page says", saved: "2026-11-10T10:00:00Z", title: "A" }], ["https://x.com/a/status/1?s=12"]);
  assert.equal(n, 1);
  const a = lib.all().find((l) => l.address.endsWith("/1"));
  assert.equal(a.from, "Sage");
  assert.equal(a.sections["His note"], undefined);
  assert.equal(a.sections["Note in Sage"], "AI description from Sage's card");
  assert.equal(a.sections["Sage's description"], "Sage says");
  assert.match(a.saved, /^2026-11-10/);
  const b = lib.all().find((l) => l.address.endsWith("/2"));
  assert.equal(b.from, "iPhone", "a link not in the batch is left alone");
});
