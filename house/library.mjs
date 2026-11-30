// His Library (Stage 20): every link he saved, in Sage first and now shared to Glass House, as one
// plain file per link in `Library/Links/` on its Desktop, like Watches/ and Team/: the folder is
// the list, the files are the truth. A file is a few "key: value" lines, an empty line, then
// sections ("## His note", "## What it is", "## The page"...). pi reads and greps them like any
// file; the house keeps a search index beside them (`Library/.index/`), rebuilt from the files.
//
// Search is by meaning (house/embed.mjs, a small model on its own CPU) and by words (BM25 over the
// same text), the two lists merged by reciprocal rank, so "the video model that runs in 2 steps"
// and "pi-H3" both find the same link.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.log("[library]", ...a);

export const HEADER_KEYS = ["address", "site", "saved", "from", "id", "title", "kind", "read"];

// ---------------------------------------------------------------- addresses

// The same page shared twice is one link: tracking bits dropped, twitter.com is x.com, youtu.be
// is youtube.com/watch.
export function normalUrl(raw) {
  let u;
  try {
    u = new URL(String(raw).trim());
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  u.protocol = "https:";
  u.hash = "";
  let host = u.hostname.toLowerCase().replace(/^(www\.|m\.|mobile\.)/, "");
  if (host === "twitter.com" || host === "fxtwitter.com" || host === "vxtwitter.com") host = "x.com";
  if (host === "youtu.be") {
    const v = u.pathname.slice(1).split("/")[0];
    u = new URL(`https://youtube.com/watch?v=${v}`);
    host = "youtube.com";
  }
  u.hostname = host;
  if (host === "x.com") u.search = ""; // ?s=12, ?t=…, ?a=… are who shared it, not what
  if (host === "youtube.com" && u.pathname.startsWith("/shorts/")) u = new URL(`https://youtube.com/watch?v=${u.pathname.split("/")[2]}`);
  for (const k of [...u.searchParams.keys()]) if (/^(utm_|fbclid|gclid|si$|is$|pp$|igsh|igshid|ref_src|ref_url|s$|t$|share|feature$|mc_)/.test(k) && !(host === "youtube.com" && k === "t")) u.searchParams.delete(k);
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) u.pathname = u.pathname.replace(/\/+$/, "");
  return u.toString();
}

export const siteOf = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};

export function kindOf(url) {
  const s = siteOf(url);
  const p = (() => {
    try {
      return new URL(url).pathname;
    } catch {
      return "";
    }
  })();
  if (/youtube\.com$/.test(s) && /watch|live/.test(p)) return "video";
  if (s === "x.com" && /\/status\//.test(p)) return "post";
  if (/reddit\.com$/.test(s)) return "thread";
  if (s === "github.com") return "repo";
  if (/arxiv\.org$/.test(s)) return "paper";
  return "page";
}

// ---------------------------------------------------------------- files

const slug = (t) =>
  String(t || "link")
    .replace(/[\/\\:*?"<>|\n\r\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 70)
    .trim() || "link";

const stamp = (d) => {
  const x = new Date(d);
  const p = (n) => String(n).padStart(2, "0");
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())} ${p(x.getHours())}:${p(x.getMinutes())}`;
};

export function parseLink(text, file = null) {
  const [head, ...rest] = String(text).split(/\n\n/);
  const link = { file, sections: {} };
  for (const line of head.split("\n")) {
    const m = /^([a-z ]+):\s?(.*)$/.exec(line);
    if (m) link[m[1].trim()] = m[2].trim();
  }
  const body = rest.join("\n\n");
  const parts = body.split(/^## /m);
  for (const p of parts) {
    if (!p.trim()) continue;
    const nl = p.indexOf("\n");
    const name = (nl < 0 ? p : p.slice(0, nl)).trim();
    link.sections[name] = (nl < 0 ? "" : p.slice(nl + 1)).trim();
  }
  return link;
}

export function linkText(link) {
  const head = HEADER_KEYS.filter((k) => link[k]).map((k) => `${k}: ${String(link[k]).replace(/\n/g, " ")}`);
  const order = ["His note", "Note in Sage", "Sage's description", "The page's own description", "What it is", "Key moments", "The page", "Transcript"];
  const names = [...order.filter((n) => link.sections?.[n]), ...Object.keys(link.sections || {}).filter((n) => !order.includes(n) && link.sections[n])];
  return head.join("\n") + "\n\n" + names.map((n) => `## ${n}\n${String(link.sections[n]).trim().replace(/^##/gm, " ##")}\n`).join("\n");
}

export class Library {
  constructor(dir) {
    this.dir = dir;
    this.links = join(dir, "Links");
    this.indexDir = join(dir, ".index");
  }

  ensure() {
    mkdirSync(this.links, { recursive: true });
    mkdirSync(this.indexDir, { recursive: true });
    const readme = join(this.dir, "README.md");
    if (!existsSync(readme)) writeFileSync(readme, README);
  }

  all() {
    if (!existsSync(this.links)) return [];
    return readdirSync(this.links)
      .filter((n) => n.endsWith(".md") && !n.startsWith("."))
      .map((n) => parseLink(readFileSync(join(this.links, n), "utf8"), n))
      .sort((a, b) => String(b.saved).localeCompare(String(a.saved)));
  }

  byUrl() {
    const m = new Map();
    for (const l of this.all()) m.set(normalUrl(l.address) || l.address, l);
    return m;
  }

  get(id) {
    return this.all().find((l) => l.id === id || l.file === id) || null;
  }

  write(link) {
    this.ensure();
    if (!link.file) {
      const base = `${stamp(link.saved).slice(0, 10)} ${slug(link.title || link.site)}`;
      let name = `${base}.md`;
      for (let n = 2; existsSync(join(this.links, name)); n++) name = `${base} ${n}.md`;
      link.file = name;
    }
    const tmp = join(this.links, `.${link.file}.tmp`);
    writeFileSync(tmp, linkText(link));
    renameSync(tmp, join(this.links, link.file));
    return link;
  }

  // One link in: a new file, or (the same page again) the earlier one brought up to date: the newer
  // save time, any new note added under the old. Returns { link, added }.
  add({ url, title = null, note = null, saved = new Date(), from = "Glass House", summary = null, about = null, id = null }) {
    const address = normalUrl(url);
    if (!address) throw Object.assign(new Error(`not a web address: ${String(url).slice(0, 80)}`), { status: 400 });
    const earlier = this.byUrl().get(address);
    note = note && String(note).trim() ? String(note).trim() : null;
    // Sage's share card fills its note with an AI description unless he typed over it, so a note
    // from Sage is not assumed to be his own words
    const noteName = from === "Sage" ? "Note in Sage" : "His note";
    if (earlier) {
      if (new Date(saved) > new Date(earlier.saved)) earlier.saved = stamp(saved);
      const had = earlier.sections[noteName] || "";
      if (note && !had.includes(note)) earlier.sections[noteName] = [had, note].filter(Boolean).join("\n\n");
      if (!earlier.title && title) earlier.title = title;
      if (about && !earlier.sections["Sage's description"]) earlier.sections["Sage's description"] = about;
      if (summary && !earlier.sections["The page's own description"]) earlier.sections["The page's own description"] = summary;
      if (!String(earlier.from).includes(from)) earlier.from = `${earlier.from}, ${from}`;
      this.write(earlier);
      return { link: earlier, added: false };
    }
    const link = {
      address,
      site: siteOf(address),
      saved: stamp(saved),
      from,
      id: id || randomUUID(),
      title: title ? String(title).replace(/\s+/g, " ").trim() : "",
      kind: kindOf(address),
      read: "not yet",
      sections: {},
    };
    if (note) link.sections[noteName] = note;
    if (about) link.sections["Sage's description"] = about;
    if (summary) link.sections["The page's own description"] = summary;
    this.write(link);
    return { link, added: true };
  }

  // A link saved with no title is named after its site until it is read; then the file takes its
  // real title, so the folder reads as a list of what he saved.
  retitle(link) {
    if (!link.file || !link.title) return link;
    const base = `${stamp(link.saved).slice(0, 10)} ${slug(link.site)}`;
    if (!new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?\\.md$`).test(link.file)) return link;
    const old = join(this.links, link.file);
    link.file = null;
    this.write(link);
    if (existsSync(old) && old !== join(this.links, link.file)) rmSync(old);
    return link;
  }

  // At start: addresses kept before a rule for them existed are brought to today's rules, and read
  // links still named after their site take their titles. Returns how many changed.
  tidy() {
    let n = 0;
    for (const l of this.all()) {
      const a = normalUrl(l.address);
      const file = l.file;
      let changed = false;
      if (a && a !== l.address) {
        l.address = a;
        this.write(l);
        changed = true;
      }
      // before 24 Nov 19:30 a note from Sage was filed as his own
      if (String(l.from).startsWith("Sage") && l.sections["His note"] && !l.sections["Note in Sage"] && !/iPhone|Mac|chat/.test(l.from)) {
        l.sections["Note in Sage"] = l.sections["His note"];
        delete l.sections["His note"];
        this.write(l);
        changed = true;
      }
      if (l.read && l.read !== "not yet") this.retitle(l);
      if (changed || l.file !== file) n++;
    }
    return n;
  }

  // Links Sage sent before the door kept its fields (24 Nov, 19:25Z: filed as from iPhone, the note
  // as his, the save time as the send time) are put right from Sage's own row: from Sage, its save
  // time, its note as the note in Sage, its descriptions. Only the addresses given are touched.
  repairFromSage(rows, onlyUrls) {
    const only = new Set([...onlyUrls].map((u) => normalUrl(u)));
    const by = this.byUrl();
    let fixed = 0;
    for (const r of rows) {
      const key = normalUrl(r.url);
      if (!only.has(key)) continue;
      const l = by.get(key);
      if (!l || !/iPhone/.test(l.from)) continue;
      l.from = String(l.from).split(", ").filter((x) => x !== "iPhone").join(", ") || "Sage";
      if (!/Sage/.test(l.from)) l.from = `Sage, ${l.from}`;
      if (r.saved) l.saved = stamp(new Date(r.saved));
      const his = l.sections["His note"];
      const sageNote = l.sections["Note in Sage"] || "";
      if (his) {
        const parts = his.split(/\n\n/).filter((p) => p.trim() && !sageNote.includes(p.trim()) && p.trim() !== String(r.note || "").trim());
        if (!sageNote && r.note) l.sections["Note in Sage"] = r.note;
        if (parts.length) l.sections["His note"] = parts.join("\n\n");
        else delete l.sections["His note"];
      } else if (!sageNote && r.note) l.sections["Note in Sage"] = r.note;
      if (r.about && !l.sections["Sage's description"]) l.sections["Sage's description"] = r.about;
      if (r.summary && !l.sections["The page's own description"]) l.sections["The page's own description"] = r.summary;
      if (!l.title && r.title) l.title = r.title;
      this.write(l);
      fixed++;
    }
    return fixed;
  }

  unread() {
    return this.all()
      .filter((l) => !l.read || l.read === "not yet")
      .sort((a, b) => String(a.saved).localeCompare(String(b.saved)));
  }

  counts() {
    const all = this.all();
    const sites = {};
    for (const l of all) sites[l.site] = (sites[l.site] || 0) + 1;
    return {
      links: all.length,
      read: all.filter((l) => l.read && l.read !== "not yet").length,
      sites: Object.entries(sites).sort((a, b) => b[1] - a[1]),
      newest: all[0]?.saved || null,
    };
  }

  // ---------------------------------------------------------------- search

  // The words a link is found by.
  static textOf(l) {
    const s = l.sections || {};
    return [l.title, l.site, s["What it is"], s["Key moments"], s["His note"], s["Note in Sage"], s["Sage's description"], s["The page's own description"], (s["The page"] || "").slice(0, 1500), (s["Transcript"] || "").slice(0, 1500)]
      .filter(Boolean)
      .join("\n");
  }

  vectorsFile() {
    return join(this.indexDir, "vectors.json");
  }
  readVectors() {
    try {
      return JSON.parse(readFileSync(this.vectorsFile(), "utf8"));
    } catch {
      return { model: null, items: {} };
    }
  }

  // Embeds every link whose text changed since it was last embedded. Returns how many were done.
  async index(embed, model = "") {
    this.ensure();
    const v = this.readVectors();
    if (v.model !== model) v.items = {};
    v.model = model;
    const all = this.all();
    const todo = [];
    for (const l of all) {
      const text = Library.textOf(l);
      const hash = createHash("sha1").update(text).digest("hex").slice(0, 16);
      if (v.items[l.id]?.hash !== hash) todo.push({ l, text, hash });
    }
    const ids = new Set(all.map((l) => l.id));
    for (const k of Object.keys(v.items)) if (!ids.has(k)) delete v.items[k];
    for (let i = 0; i < todo.length; i += 16) {
      const batch = todo.slice(i, i + 16);
      const vecs = await embed(batch.map((t) => t.text));
      batch.forEach((t, j) => (v.items[t.l.id] = { hash: t.hash, v: vecs[j] }));
    }
    if (todo.length || !existsSync(this.vectorsFile())) writeFileSync(this.vectorsFile(), JSON.stringify(v));
    debug("indexed", todo.length);
    return todo.length;
  }

  // His words to the links that fit them best. since/until are dates ("2026-11-01"); site and kind
  // narrow the list. embed may be null (words only).
  async search(query, { embed = null, limit = 8, since = null, until = null, site = null, kind = null } = {}) {
    let all = this.all();
    if (since) all = all.filter((l) => String(l.saved) >= String(since));
    if (until) all = all.filter((l) => String(l.saved).slice(0, 10) <= String(until));
    if (site) all = all.filter((l) => l.site.includes(String(site).toLowerCase().replace(/^www\./, "")));
    if (kind) all = all.filter((l) => l.kind === kind);
    if (!String(query || "").trim()) return all.slice(0, limit).map((l) => ({ link: l, score: 0, how: "newest" }));
    const words = bm25(all, query);
    let meaning = [];
    if (embed) {
      try {
        const v = this.readVectors();
        const [q] = await embed([query], { query: true });
        meaning = all
          .filter((l) => v.items[l.id])
          .map((l) => ({ l, s: cos(q, v.items[l.id].v) }))
          .sort((a, b) => b.s - a.s);
      } catch (e) {
        debug("meaning search failed", e.message);
      }
    }
    const score = new Map();
    const K = 60;
    words.forEach((x, i) => score.set(x.l.id, { l: x.l, s: 1 / (K + i), words: x.s }));
    meaning.slice(0, 40).forEach((x, i) => {
      const e = score.get(x.l.id) || { l: x.l, s: 0 };
      e.s += 1 / (K + i);
      e.meaning = x.s;
      score.set(x.l.id, e);
    });
    return [...score.values()]
      .sort((a, b) => b.s - a.s)
      .slice(0, limit)
      .map((e) => ({ link: e.l, score: Math.round(e.s * 1e4) / 1e4, meaning: e.meaning != null ? Math.round(e.meaning * 100) / 100 : null, words: e.words != null ? Math.round(e.words * 100) / 100 : null }));
  }
}

const cos = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
};

const STOP = new Set("a an and are as at be by for from has have how i in is it its me my of on or that the this to was what when where which who why with you your about find show link video post shared share saved".split(" "));
const tokens = (t) =>
  String(t || "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ing|ed|es|s)$/, "") || w);

function bm25(links, query) {
  const q = [...new Set(tokens(query))];
  if (!q.length) return [];
  const docs = links.map((l) => ({ l, t: tokens(Library.textOf(l)) }));
  const avg = docs.reduce((s, d) => s + d.t.length, 0) / Math.max(1, docs.length);
  const df = {};
  for (const d of docs) for (const w of new Set(d.t)) df[w] = (df[w] || 0) + 1;
  const N = docs.length;
  return docs
    .map((d) => {
      const tf = {};
      for (const w of d.t) tf[w] = (tf[w] || 0) + 1;
      let s = 0;
      for (const w of q) {
        if (!tf[w]) continue;
        const idf = Math.log(1 + (N - df[w] + 0.5) / (df[w] + 0.5));
        s += (idf * tf[w] * 2.2) / (tf[w] + 1.2 * (0.25 + 0.75 * (d.t.length / avg)));
      }
      return { l: d.l, s };
    })
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s);
}

// A search result as pi and the app see it: enough to answer with, and the file for the rest.
export function shortLink(r) {
  const l = r.link || r;
  const s = l.sections || {};
  return {
    title: l.title || l.site,
    address: l.address,
    saved: l.saved,
    site: l.site,
    kind: l.kind,
    from: l.from,
    what: (s["What it is"] || s["Sage's description"] || s["The page's own description"] || "").slice(0, 400),
    note: (s["His note"] || "").slice(0, 300),
    sage_note: (s["Note in Sage"] || "").slice(0, 300),
    file: `Library/Links/${l.file}`,
    ...(r.meaning != null ? { meaning: r.meaning } : {}),
    ...(r.words != null ? { words: r.words } : {}),
  };
}

const README = `# His Library

Every link Anoop saved: first the ones he kept in Sage (his iPhone app; copied once, read only, on
24 Nov 2026), then each one he shares to Glass House from his iPhone or Mac.

- \`Links/\`: one file per link. The top lines are its address, site, when he saved it, where it
  came from (Sage, iPhone, Mac, chat), its title, kind (post, video, repo, page...) and when it was
  read. Below: his note (what he typed when sharing to Glass House), the note in Sage (Sage's share
  card wrote an AI description there unless he typed his own, so it may not be his words), Sage's
  description, and once read, "What it is" in plain words and the page
  (or a video's transcript) as it was read on its screen.
- \`interests.md\`: what he shares about, worked out from these links, each interest with the links
  that show it. Watches, digests and deep research use it.
- \`.index/\`: the search index (made by the house from the files; safe to delete).

Search it by meaning with the \`library\` tool. The files are the truth: edit a note here and the
search follows.
`;
