// Lists every path under a folder that can actually be read, NUL-separated, for `tar --null -T -`
// (Stage 23). macOS lets a directory listing show files it then refuses to open (privacy-protected
// app containers); bsdtar writes such a file's header before finding that out, and the stream is
// broken from there on. Folders are listed too (tar is run with -n), so empty ones come across.
//   node studio/readable.mjs <folder> [relative path]...   (paths relative to the folder)
import { closeSync, lstatSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";

const [root, ...only] = process.argv.slice(2);
const skipped = [];
const out = (p) => process.stdout.write(p + "\0");
function visit(rel) {
  const abs = join(root, rel);
  let st;
  try {
    st = lstatSync(abs);
  } catch {
    return;
  }
  if (st.isSymbolicLink()) return out(rel);
  if (st.isDirectory()) {
    let names;
    try {
      names = readdirSync(abs);
    } catch {
      return skipped.push(rel);
    }
    out(rel);
    for (const n of names.sort()) visit(rel === "." ? n : `${rel}/${n}`);
    return;
  }
  if (!st.isFile()) return; // sockets, pipes
  try {
    closeSync(openSync(abs, "r"));
    out(rel);
  } catch {
    skipped.push(rel);
  }
}
for (const r of only.length ? only : ["."]) visit(r);
for (const s of skipped) process.stderr.write(`not readable, left out: ${s}\n`);
