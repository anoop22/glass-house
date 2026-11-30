// What pi is told about his Library (Stage 20, SL-4): how many links, from where, his interests. Given before
// every run in the whole-conversation chat (house/pi-ext/library.ts); when every message starts empty it
// changes too often to sit in the prompt (a new link changes the counts), so it is loaded on demand
// (load_context "the library", house/context.mjs).
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export function libraryNote(DIR) {
  if (!DIR || !existsSync(join(DIR, "Links"))) return null;
  const files = readdirSync(join(DIR, "Links")).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  const sites = {};
  let read = 0;
  for (const n of files) {
    const head = readFileSync(join(DIR, "Links", n), "utf8").split("\n\n")[0];
    const site = /^site: (.*)$/m.exec(head)?.[1] || "?";
    sites[site] = (sites[site] || 0) + 1;
    if (!/^read: not yet/m.test(head)) read++;
  }
  const top = Object.entries(sites).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([s, c]) => `${s} ${c}`).join(", ");
  const newest = files.sort().slice(-1)[0]?.slice(0, 10) || "";
  let interests = "";
  try {
    interests = readFileSync(join(DIR, "interests.md"), "utf8")
      .split("\n")
      .filter((l) => l.startsWith("## "))
      .map((l) => l.slice(3))
      .join("; ");
  } catch {}
  return [
    "# His Library",
    "",
    `Anoop's Library is on your Desktop in Library/: ${files.length} links he saved (${top}), newest ${newest}; ${read} read and described.`,
    "They came from Sage (his iPhone app, copied once) and from sharing to Glass House on his iPhone and Mac. One file per link in Library/Links/: address, when he saved it, his note, and what it is.",
    "Search it with the `library` tool whenever it could help: he asks about something he shared or saw (\"the video about X I shared last month\"), a question touches what he follows, or you plan research, a digest, ideas or a video for him. Answer with the exact address and when he saved it. Keep a link he gives you in the chat with `library_save`.",
    interests ? `His interests, from what he shares (Library/interests.md): ${interests}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
