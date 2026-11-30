// His interests, from what he shares (Stage 20, SL-5). One small model call over his whole
// Library (titles, what each is, topics, his notes) writes `Library/interests.md`: each interest in
// his terms, what to look for and how to rank it, what to search for on Google, X, Reddit and
// YouTube, and the shared links that show it, by file name, so every use can say which shared
// items shaped it. Written again when the Library grows by a tenth or a week has passed; watches,
// digests, deep research and the content ideas read the file (it is plain: he can edit it, and
// an edit holds until the next rewrite, which is told his edits).
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { oneShot, jsonIn } from "./oneshot.mjs";
import { chosen } from "./models-file.mjs";
import { consoleLine } from "./console.mjs";

export const interestsFile = (libraryDir) => join(libraryDir, "interests.md");

export function readInterests(libraryDir) {
  const f = interestsFile(libraryDir);
  if (!existsSync(f)) return null;
  const text = readFileSync(f, "utf8");
  const items = [];
  let cur = null;
  for (const line of text.split("\n")) {
    const h = /^## (.+)$/.exec(line);
    if (h) {
      cur = { name: h[1].trim(), why: "", lookFor: "", search: {}, links: [] };
      items.push(cur);
      continue;
    }
    if (!cur) continue;
    const kv = /^- \*\*([^*]+)\*\*:?\s*(.*)$/.exec(line);
    if (kv) {
      const k = kv[1].toLowerCase().replace(/:$/, "");
      if (k === "why") cur.why = kv[2];
      else if (k === "look for") cur.lookFor = kv[2];
      else if (k.startsWith("search")) {
        for (const part of kv[2].split(" · ")) {
          const m = /^(Google|X|Reddit|YouTube):\s*(.+)$/.exec(part.trim());
          if (m) cur.search[m[1]] = m[2].trim();
        }
      } else if (k === "from what he shared") cur.links = kv[2].split(" · ").map((s) => s.replace(/^\[|\]\(.*$|\]$/g, "").trim()).filter(Boolean);
    }
  }
  return { text, items, changedAt: statSync(f).mtime.toISOString() };
}

// The interests as a few lines for a prompt: the names, what to look for, and the shared links.
export function interestsBrief(libraryDir, { max = 8 } = {}) {
  const r = readInterests(libraryDir);
  if (!r?.items.length) return "";
  return [
    "His interests, from what he shares (Library/interests.md). Use them to choose what to look for and to rank it; when one shaped a find, name the interest and the shared link (its file in Library/Links/) in `shaped_by`.",
    ...r.items.slice(0, max).map((i) => `- ${i.name}: ${i.lookFor || i.why}${i.links.length ? ` (shared: ${i.links.slice(0, 3).join("; ")})` : ""}`),
  ].join("\n");
}

export async function writeInterests({ cfg, library }) {
  const all = library.all();
  if (!all.length) return { written: false, why: "the Library is empty" };
  const before = readInterests(cfg.library);
  const lines = all.map((l) => {
    const s = l.sections || {};
    return `[${l.file}] ${l.saved.slice(0, 10)} ${l.site} | ${l.title} | ${(s["What it is"] || s["Sage's description"] || s["His note"] || s["Note in Sage"] || "").replace(/\s+/g, " ").slice(0, 260)}${s.Topics ? ` | topics: ${s.Topics}` : ""}`;
  });
  const prompt = [
    `These are the ${all.length} links Anoop Sharma saved from X, YouTube, Reddit and the web (newest first). Work out what he is interested in, from what he chose to save.`,
    lines.join("\n").slice(0, 60000),
    before?.text ? `The interests file as it is now (he may have edited it: keep his edits):\n${before.text.slice(0, 6000)}` : "",
    'Answer with JSON only: {"interests": [{"name": "a short name in plain words", "why": "one sentence: what about it he keeps saving", "look_for": "what new things would matter to him here and how to rank them (what makes one more important)", "search": {"Google": "a search", "X": "a search on X", "Reddit": "a search, with subreddits if fitting", "YouTube": "a search"}, "links": ["the [file] names of 2-6 links that show this interest best"]}]} with 6 to 12 interests, the strongest first.',
  ]
    .filter(Boolean)
    .join("\n\n");
  const model = chosen(cfg.modelsResolved, "nightly")?.model || cfg.model;
  const r = await oneShot({ prompt, model, what: "library: his interests", wallet: cfg.wallet, piCli: cfg.piCli, piAgentDir: cfg.piAgentDir, node: cfg.node, timeoutMs: 240000 });
  const j = jsonIn(r.text);
  if (!j?.interests?.length) throw new Error("the model gave no interests");
  const known = new Set(all.map((l) => l.file));
  const out = [
    "# His interests, from what he shares",
    "",
    `Worked out by the house from the ${all.length} links in his Library on ${new Date().toISOString().slice(0, 10)}. Edit freely: the next rewrite keeps your edits.`,
    "Watches, digests, deep research and the content ideas read this file and name the shared links that shaped what they found.",
    "",
  ];
  for (const i of j.interests) {
    const links = (i.links || []).map((x) => String(x).replace(/^\[|\]$/g, "")).filter((x) => known.has(x));
    out.push(`## ${i.name}`, "", `- **Why**: ${i.why || ""}`, `- **Look for**: ${i.look_for || ""}`);
    const s = i.search || {};
    out.push(`- **Search**: ${["Google", "X", "Reddit", "YouTube"].filter((k) => s[k]).map((k) => `${k}: ${String(s[k]).replace(/·/g, "-")}`).join(" · ")}`);
    out.push(`- **From what he shared**: ${links.map((x) => `[${x}](Links/${encodeURI(x)})`).join(" · ")}`, "");
  }
  writeFileSync(interestsFile(cfg.library), out.join("\n"));
  consoleLine(`library: wrote his interests (${j.interests.length}) from ${all.length} links`);
  return { written: true, interests: j.interests.length, links: all.length };
}
