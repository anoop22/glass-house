// A manifest of a folder, to check a copy against its source (Stage 23, MS-2/MS-3): one line per
// regular file, "<sha256> <size> <path>", sorted by path. Sockets, links and folders are left out
// (links are listed as "LINK:<target> - <path>"). Unreadable files say so instead of a hash.
//   node studio/manifest.mjs <folder> [--only <relative path>]... [--skip <relative path prefix>]... > manifest.txt
//   node studio/manifest.mjs --compare <a.txt> <b.txt>    what differs, and a summary line
import { createHash } from "node:crypto";
import { createReadStream, lstatSync, readFileSync, readdirSync, readlinkSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);

if (args[0] === "--compare") {
  const read = (f) => new Map(readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => {
    const i = l.indexOf(" ", l.indexOf(" ") + 1);
    return [l.slice(i + 1), l.slice(0, i)];
  }));
  const a = read(args[1]);
  const b = read(args[2]);
  let same = 0;
  const out = [];
  for (const [p, v] of a) {
    if (!b.has(p)) out.push(`only in source: ${p}`);
    else if (b.get(p) !== v) out.push(`differs: ${p}`);
    else same++;
  }
  for (const p of b.keys()) if (!a.has(p)) out.push(`only in copy: ${p}`);
  for (const l of out) console.log(l);
  console.log(`${same} of ${a.size} source files the same in the copy; ${out.length} differences`);
  process.exit(out.length ? 1 : 0);
}

const root = args[0];
const skip = [];
const only = [];
for (let i = 1; i < args.length; i++) {
  if (args[i] === "--skip") skip.push(args[++i]);
  else if (args[i] === "--only") only.push(args[++i]);
}

function* walk(rel) {
  let names;
  try {
    names = readdirSync(join(root, rel)).sort();
  } catch {
    yield { rel, kind: "UNREADABLE-DIR" };
    return;
  }
  for (const n of names) {
    const r = rel ? `${rel}/${n}` : n;
    if (skip.some((s) => r === s || r.startsWith(s + "/"))) continue;
    let st;
    try {
      st = lstatSync(join(root, r));
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) yield { rel: r, kind: "LINK", target: readlinkSync(join(root, r)) };
    else if (st.isDirectory()) yield* walk(r);
    else if (st.isFile()) yield { rel: r, kind: "FILE", size: st.size };
  }
}

const hash = (file) =>
  new Promise((ok) => {
    const h = createHash("sha256");
    createReadStream(file).on("data", (d) => h.update(d)).on("end", () => ok(h.digest("hex"))).on("error", () => ok("UNREADABLE"));
  });

// with --only, just those paths under the folder (each a file or a folder), in the order given
function* entries() {
  if (!only.length) return yield* walk("");
  for (const r of only) {
    let st;
    try {
      st = lstatSync(join(root, r));
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) yield { rel: r, kind: "LINK", target: readlinkSync(join(root, r)) };
    else if (st.isDirectory()) yield* walk(r);
    else if (st.isFile()) yield { rel: r, kind: "FILE", size: st.size };
  }
}

for (const e of entries()) {
  if (e.kind === "LINK") process.stdout.write(`LINK:${encodeURIComponent(e.target)} - ${e.rel}\n`);
  else if (e.kind === "FILE") process.stdout.write(`${await hash(join(root, e.rel))} ${e.size} ${e.rel}\n`);
  else process.stdout.write(`UNREADABLE-DIR - ${e.rel}\n`);
}
