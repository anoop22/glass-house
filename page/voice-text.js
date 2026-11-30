// What of a written reply is said aloud: the words, not the markdown. Code blocks are left
// out (they are for reading), links keep their text, list items and headings become sentences.
// Shared by the page and the tests (no DOM here).

export function speakable(markdown) {
  return String(markdown || "")
    .replace(/```[\s\S]*?(```|$)/g, " ") // fenced code, finished or still being written
    .replace(/`([^`]*)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s{0,3}#{1,6}\s+(.*)$/gm, "$1.")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/gm, (_, item) => (/[.!?:;]$/.test(item.trim()) ? item : item + "."))
    .replace(/^\s*>\s?/gm, "")
    .replace(/^\s*\|.*\|\s*$/gm, " ") // tables are for reading too
    .replace(/(\*\*|__|\*|_|~~)(?=\S)([\s\S]*?\S)\1/g, "$2")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[ \t]*\n+[ \t]*/g, " ")
    .replace(/\s{2,}/g, " ")
    .replace(/\.\s*\./g, ".")
    .trim();
}

// Sentences, so the first one can be spoken while the rest are still being made. Short ones are
// joined to the next so the voice does not stop and start on every few words.
export function sentences(text, shortest = 40) {
  // a stop ends a sentence only before a space or the end, so "text.npr.org" and "2.5" stay whole
  const parts = String(text || "").split(/(?<=[.!?…]["'”’)\]]*)\s+/);
  const out = [];
  let held = "";
  for (const p of parts.map((s) => s.trim()).filter(Boolean)) {
    held = held ? `${held} ${p}` : p;
    if (held.length >= shortest) {
      out.push(held);
      held = "";
    }
  }
  if (held) out.push(held);
  return out;
}
