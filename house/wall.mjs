// The wall between the Mac and its computer. Files cross it only through lume's shared folder,
// and always inside a fresh, uniquely named folder: the guest may see a stale view of a folder it
// has seen before (Pet's lesson), never of one that did not exist a moment ago. The side that
// sends moves the file into `<wall>/<in|out>-<time>-<random>/`; the side that receives copies
// it out to where it belongs and removes that folder. The same code runs on both sides.
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, watch } from "node:fs";
import { randomBytes } from "node:crypto";
import { basename, extname, join } from "node:path";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const FOLDER = /^(in|out)-[0-9TZ-]+-[0-9a-f]{6}$/;

// "report.pdf" -> "report 2.pdf" when the name is taken, as Finder does.
export function freeName(dir, name) {
  if (!existsSync(join(dir, name))) return name;
  const ext = extname(name);
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 2; ; n++) if (!existsSync(join(dir, `${stem} ${n}${ext}`))) return `${stem} ${n}${ext}`;
}

function move(from, to) {
  try {
    renameSync(from, to);
  } catch (e) {
    if (e.code !== "EXDEV") throw e;
    cpSync(from, to, { recursive: true, preserveTimestamps: true });
    rmSync(from, { recursive: true, force: true });
  }
}

// Moves `file` across: into a new folder in the wall. Returns that folder's name.
export function send(file, wall, way) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const folder = `${way}-${stamp}-${randomBytes(3).toString("hex")}`;
  mkdirSync(join(wall, folder));
  move(file, join(wall, folder, basename(file)));
  return folder;
}

// Takes everything out of one wall folder into `dest`, then removes the folder.
export function receive(wall, folder, dest) {
  if (!FOLDER.test(folder)) throw new Error(`not a wall folder: ${folder}`);
  const src = join(wall, folder);
  if (!existsSync(src)) return [];
  mkdirSync(dest, { recursive: true });
  const names = [];
  for (const name of readdirSync(src)) {
    if (name.startsWith(".")) continue;
    const to = freeName(dest, name);
    cpSync(join(src, name), join(dest, to), { recursive: true, preserveTimestamps: true });
    names.push(to);
  }
  rmSync(src, { recursive: true, force: true });
  return names;
}

// Wall folders of one direction waiting to be received (after a restart, nothing is lost).
export const waiting = (wall, way) => (existsSync(wall) ? readdirSync(wall).filter((f) => FOLDER.test(f) && f.startsWith(`${way}-`)).sort() : []);

// A file or folder dropped into `dir` is handed to `onDrop` once it has stopped growing (a copy
// in Finder writes it bit by bit). Dot files are left alone. Whatever is already there counts as
// dropped, so a drop made while nobody was watching still goes.
export function watchDrops(dir, onDrop, { settleMs = 800 } = {}) {
  mkdirSync(dir, { recursive: true });
  const busy = new Set();
  const size = (p) => {
    try {
      const s = statSync(p);
      if (!s.isDirectory()) return `${s.size}:${s.mtimeMs}`;
      return readdirSync(p, { recursive: true }).map((f) => size(join(p, f))).join("|") + `:${s.mtimeMs}`;
    } catch {
      return null;
    }
  };
  const look = async (name) => {
    if (!name || name.startsWith(".") || busy.has(name)) return;
    const p = join(dir, name);
    busy.add(name);
    try {
      let before = size(p);
      while (before !== null) {
        await sleep(settleMs);
        const now = size(p);
        if (now === before) break;
        before = now;
      }
      if (before !== null) await onDrop(p);
    } catch (e) {
      console.error(`wall: ${name}: ${e.message}`);
    } finally {
      busy.delete(name);
    }
  };
  const watcher = watch(dir, (_, name) => look(name && name.split("/")[0]));
  for (const name of readdirSync(dir)) look(name);
  return watcher;
}
