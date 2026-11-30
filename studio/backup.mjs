// The nightly backup on the Mac Studio (Stage 23, MS-9), in place of the VM's snapshots. Every
// night (launchd, com.glasshouse.backup, 03:30) everything the house knows is copied into a dated
// folder in ~/Glass House Backups (2026-11-27-0330). Files that did not change since the last
// backup are hard links to it, so a night costs only what changed. The newest KEEP are kept.
// Each backup ends with a manifest (studio/manifest.mjs format) of what it holds, so a restore
// can be checked file for file.
//   node studio/backup.mjs                 take one now
//   node studio/backup.mjs --restore <backup> <path under home> <to>
//                                          copy one folder back out, then check it against the
//                                          backup's manifest
// Run by the house's own Node, so the Desktop access he gives the house covers it.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const run = promisify(execFile);
const HOME = homedir();
const DEST = process.env.GLASS_HOUSE_BACKUPS || join(HOME, "Glass House Backups");
const KEEP = Number(process.env.GLASS_HOUSE_BACKUPS_KEEP || 14);
const MANIFEST = join(fileURLToPath(new URL(".", import.meta.url)), "manifest.mjs");
const NAME = /^\d{4}-\d\d-\d\d-\d{4}$/;
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

// what the house knows, under his home folder
const WHAT = [
  "Desktop",
  "House",
  ".pi",
  ".claude",
  ".claude.json",
  ".codex",
  ".gemini",
  "Glass House",
  "Library/Application Support/Glass House",
  "Library/Application Support/Glass House Keeper",
  "Library/LaunchAgents",
];
// in flight, not kept (unchanged files cost nothing after the first night, so little else is left out)
const SKIP = ["Library/Application Support/Glass House Keeper/computer/wall"];

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};
const backups = () => (existsSync(DEST) ? readdirSync(DEST).filter((n) => NAME.test(n)).sort() : []);

async function take() {
  mkdirSync(DEST, { recursive: true });
  const name = stamp();
  const prev = backups().filter((n) => n !== name).at(-1);
  const work = join(DEST, `.${name}.partial`);
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const t0 = Date.now();
  for (const what of WHAT) {
    const src = join(HOME, what);
    if (!existsSync(src)) continue;
    const dir = what.includes("/") ? join(work, what.split("/").slice(0, -1).join("/")) : work;
    mkdirSync(dir, { recursive: true });
    const args = ["-a"];
    for (const s of SKIP) if (s.startsWith(what + "/")) args.push(`--exclude=/${what.split("/").at(-1)}${s.slice(what.length)}`);
    // the same path in the night before: unchanged files become hard links to it
    if (prev) args.push(`--link-dest=${join(DEST, prev, what.includes("/") ? what.split("/").slice(0, -1).join("/") : "")}`);
    args.push(src, dir + "/");
    await run("/usr/bin/rsync", args, { maxBuffer: 1 << 26 }).catch((e) => log(`${what}: rsync said ${String(e.stderr || e.message).trim().slice(0, 400)}`));
  }
  const { stdout } = await run(process.execPath, [MANIFEST, work], { maxBuffer: 1 << 30 });
  writeFileSync(join(work, ".manifest.txt"), stdout);
  renameSync(work, join(DEST, name));
  const files = stdout.split("\n").filter(Boolean).length;
  log(`backup ${name} taken in ${Math.round((Date.now() - t0) / 1000)} s: ${files} files${prev ? `, unchanged ones linked to ${prev}` : ""}`);
  for (const old of backups().slice(0, -KEEP)) {
    rmSync(join(DEST, old), { recursive: true, force: true });
    log(`backup ${old} removed (keeping the newest ${KEEP})`);
  }
}

// One folder back out of a backup, checked against what the backup's manifest says it held.
async function restore(name, what, to) {
  const src = join(DEST, name, what);
  if (!existsSync(src)) throw new Error(`${what} is not in backup ${name}`);
  mkdirSync(to, { recursive: true });
  await run("/usr/bin/rsync", ["-a", src + "/", to + "/"]);
  const all = (await import("node:fs")).readFileSync(join(DEST, name, ".manifest.txt"), "utf8").split("\n").filter(Boolean);
  const prefix = what.replace(/\/$/, "") + "/";
  const want = all
    .map((l) => {
      const i = l.indexOf(" ", l.indexOf(" ") + 1);
      return [l.slice(0, i), l.slice(i + 1)];
    })
    .filter(([, p]) => p.startsWith(prefix))
    .map(([v, p]) => `${v} ${p.slice(prefix.length)}`)
    .sort();
  const { stdout } = await run(process.execPath, [MANIFEST, to], { maxBuffer: 1 << 30 });
  const got = stdout.split("\n").filter(Boolean).sort();
  const same = want.length === got.length && want.every((l, i) => l === got[i]);
  log(`restore of ${what} from ${name} into ${to}: ${got.length} files, ${same ? "every one the same as the backup's manifest" : "DIFFERENT from the backup's manifest"}`);
  if (!same) process.exitCode = 1;
}

const [cmd, ...rest] = process.argv.slice(2);
if (cmd === "--restore") await restore(...rest);
else await take();
