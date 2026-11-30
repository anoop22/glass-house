// pi extension loaded by the house inside its computer: his Library (Stage 20, SL-4). pi is told
// before every run that the Library is there (how many links, from where, his interests), and has
// `library` to search it by meaning and `library_save` to keep a link he gives it in the chat. The
// search is the house's own (GET /api/library/search), so there is one index and one model.
import { Type } from "typebox";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { libraryNote } from "../library-note.mjs";
import { emptyStartOn } from "../recall.mjs";

const URL_ = process.env.GLASS_HOUSE_URL || "";
const DIR = process.env.GLASS_HOUSE_LIBRARY || "";

export default function (pi: any) {
  pi.on("before_agent_start", (event: any) => {
    // every message starts empty: not in the prompt (a new link would change it); load_context "the library"
    if (emptyStartOn(process.env.GLASS_HOUSE_SESSIONS || "")) return;
    const n = libraryNote(DIR);
    if (!n) return;
    const files = event.systemPromptOptions.contextFiles;
    const path = join(DIR, "README.md");
    const at = files.findIndex((f: any) => f.path === path);
    if (at >= 0) files.splice(at, 1);
    files.push({ path, content: n });
  });

  pi.registerTool({
    name: "library",
    label: "Library",
    description:
      "Search Anoop's Library (the links he saved from X, YouTube, Reddit and the web) by meaning and by words. Give his words or yours; narrow by when he saved it (since/until as YYYY-MM-DD), site (x.com, youtube.com...) or kind (post, video, repo, paper, article, thread, page). Returns the best links with title, address, when saved, what it is, his note and the file to read for more. An empty query lists the newest.",
    parameters: Type.Object({
      query: Type.String({ description: "what to look for, in plain words" }),
      since: Type.Optional(Type.String({ description: "saved on or after, YYYY-MM-DD" })),
      until: Type.Optional(Type.String({ description: "saved on or before, YYYY-MM-DD" })),
      site: Type.Optional(Type.String()),
      kind: Type.Optional(Type.String()),
      limit: Type.Optional(Type.Number({ description: "how many, default 8, at most 30" })),
    }),
    async execute(_id: string, p: any) {
      if (!URL_) throw new Error("The Library is not reachable from here.");
      const q = new URLSearchParams({ q: p.query || "" });
      for (const k of ["since", "until", "site", "kind", "limit"]) if (p[k] != null && p[k] !== "") q.set(k, String(p[k]));
      const r = await fetch(`${URL_}/api/library/search?${q}`, { signal: AbortSignal.timeout(60000) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      const lines = (j.found || []).map(
        (l: any, i: number) =>
          `${i + 1}. ${l.title}\n   ${l.address}\n   saved ${l.saved} (${l.kind}, from ${l.from})${l.what ? `\n   what: ${l.what}` : ""}${l.note ? `\n   his note: ${l.note.replace(/\s+/g, " ").slice(0, 200)}` : ""}${l.sage_note ? `\n   note in Sage (Sage's card wrote it unless he typed it; don't call it his words): ${l.sage_note.replace(/\s+/g, " ").slice(0, 200)}` : ""}\n   file: ${l.file}`,
      );
      const text = lines.length ? `${lines.length} of ${j.total} links:\n\n${lines.join("\n\n")}` : `Nothing in his ${j.total} links fits that.`;
      return { content: [{ type: "text", text }], details: { query: p, found: (j.found || []).map((l: any) => ({ title: l.title, address: l.address, saved: l.saved })) } };
    },
  });

  pi.registerTool({
    name: "library_save",
    label: "Save to his Library",
    description: "Keep a link in Anoop's Library (when he gives you one to keep, or asks you to save it). It is read and described on your screen soon after.",
    parameters: Type.Object({ url: Type.String(), note: Type.Optional(Type.String({ description: "his words about it, if any" })) }),
    async execute(_id: string, p: any) {
      const r = await fetch(`${URL_}/api/library/add`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: p.url, note: p.note, from: "chat" }) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      return { content: [{ type: "text", text: `${j.added ? "Saved" : "Already in his Library; saved again"}: ${j.link.address} (${j.link.file}). The Library has ${j.total} links.` }], details: j };
    },
  });
}
