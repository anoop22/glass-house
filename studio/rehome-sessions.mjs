// pi's session files keep the folder they were started in (their first line's `cwd`), and pi will not
// resume one whose folder is gone. After the move every session said /Users/lume/Desktop, so pi
// exited at once and the house never came up (26 Nov). This rewrites that one field, from the old home
// to this one, in every session under a folder; nothing else in the files changes. The originals are in
// the dated backup taken before the move (MS-2).
//   node studio/rehome-sessions.mjs ~/Desktop/Sessions /Users/lume [--dry]
import { readdirSync, readFileSync, writeFileSync, statSync, renameSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const [dir, from, ...rest] = process.argv.slice(2);
if (!dir || !from) {
  console.error("usage: node studio/rehome-sessions.mjs <sessions folder> <old home> [--dry]");
  process.exit(1);
}
const to = homedir();
const dry = rest.includes("--dry");

function* files(d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    const p = join(d, e.name);
    if (e.isDirectory()) yield* files(p);
    else if (e.name.endsWith(".jsonl")) yield p;
  }
}

let changed = 0, seen = 0;
for (const f of files(dir)) {
  seen++;
  const text = readFileSync(f, "utf8");
  const nl = text.indexOf("\n");
  const first = nl < 0 ? text : text.slice(0, nl);
  let head;
  try {
    head = JSON.parse(first);
  } catch {
    continue;
  }
  if (head.type !== "session" || typeof head.cwd !== "string") continue;
  if (head.cwd !== from && !head.cwd.startsWith(from + "/")) continue;
  head.cwd = to + head.cwd.slice(from.length);
  changed++;
  console.log(f);
  if (dry) continue;
  // written beside it and renamed over it, so a session is never left half written; its time kept
  const { mtime, atime } = statSync(f);
  const tmp = f + ".rehome";
  writeFileSync(tmp, JSON.stringify(head) + (nl < 0 ? "" : text.slice(nl)));
  renameSync(tmp, f);
  try {
    utimesSync(f, atime, mtime);
  } catch {}
}
console.error(`${changed} of ${seen} sessions moved from ${from} to ${to}${dry ? " (dry run)" : ""}`);
