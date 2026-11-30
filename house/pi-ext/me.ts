// pi extension loaded by the house inside its computer (-e, with GLASS_HOUSE_ME set): the plain
// files in Desktop/Me are its context files. They are read again before every run, so what is in
// the folder is what it is told, and an edit shows from the next run on. pi records each change
// as a system message patching its project_context section, which "what it was told" shows.
//
// Each file is held to a size cap by code (CAPS in ../memory.mjs): soul.md 3,000 characters,
// about-anoop.md 4,000. A file over its cap is shown only in part, with a note saying so at the cut,
// never silently.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { capped } from "../memory.mjs";

const ME = process.env.GLASS_HOUSE_ME;
// the watch files (Stage 14): one per watched account, his notes on what to look for in each; pi
// is given them too, so it knows them and can change one when he asks
const WATCHES = process.env.GLASS_HOUSE_WATCHES;
// who it is first, then what it knows; any other .md file in Me/ after these, by name
const ORDER = ["soul.md", "about-anoop.md", "what-i-know.md", "things-i-got-wrong.md", "dreams.md"];

export function meFiles(dir: string) {
  if (!dir || !existsSync(dir)) return [];
  const names = readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  names.sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
  return names.map((n) => ({ path: join(dir, n), content: capped(n, readFileSync(join(dir, n), "utf8")).content }));
}

export function watchFiles(dir: string) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".md") && !n.startsWith("."))
    .sort()
    .map((n) => ({ path: join(dir, n), content: readFileSync(join(dir, n), "utf8").slice(0, 4000) }));
}

// When every message starts empty (Sessions/notes/fresh.json, 28 Nov) only a few small files stay in the
// prompt (how it wakes, its soul, about him: fixed, so the cache keeps them); the house loads what a
// message needs, and load_context loads any other. Null: not empty, every file as before.
const KEEP = ["soul.md", "about-anoop.md"];
// how it wakes is read first in each message instead (house/context.mjs), never in the prompt: a change to
// the prompt makes a local model re-read a whole long conversation (28 Nov: 118K tokens, 3.5 minutes)
const NEVER = ["how-i-wake.md"];
function kept(): string[] | null {
  try {
    const s = JSON.parse(readFileSync(join(process.env.GLASS_HOUSE_SESSIONS || "", "notes", "fresh.json"), "utf8"));
    if (s.on !== true || s.mode === "window") return null;
    return Array.isArray(s.keep) ? s.keep.map(String) : KEEP;
  } catch {
    return null;
  }
}

export default function (pi: any) {
  pi.on("before_agent_start", (event: any) => {
    const files = event.systemPromptOptions.contextFiles;
    const keep = kept();
    const me = meFiles(ME as string).filter((f) => !NEVER.includes(basename(f.path)));
    const mine = keep ? me.filter((f) => keep.includes(basename(f.path))).sort((a, b) => keep.indexOf(basename(a.path)) - keep.indexOf(basename(b.path))) : [...me, ...watchFiles(WATCHES as string)];
    const paths = new Set(mine.map((f) => f.path));
    const others = files.filter((f: any) => !paths.has(f.path));
    files.splice(0, files.length, ...mine, ...others);
  });
}
