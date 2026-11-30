// Its computer when it is a real Mac (Stage 23): the Mac Studio the keeper runs on. The keeper
// talks to this exactly as it talks to lume (vm/lume.mjs), but there is nothing to boot: the
// machine is on whenever the keeper is, the house listens on its loopback, and the screen is
// macOS's own Screen Sharing (VNC on 5900), reached from here on localhost.
//
// It is never shut down from the keeper: the Studio is his machine. Snapshots are replaced by the
// nightly backup (vm/backup.sh); the dated backups are listed where snapshots were.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

// a backup folder's name: 2026-11-27-0330
const BACKUP = /^(\d{4})-(\d\d)-(\d\d)-(\d\d)(\d\d)$/;

// Glass House on the Studio is these launchd agents beside the keeper (studio/setup.sh writes them;
// studio/glass-house.sh starts, stops and shows them together). The screen helper first: the house
// asks it for pictures as soon as it runs.
export const AGENTS = ["screen", "house", "figure", "live", "nightly", "backup"];

export class Host {
  constructor(cfg) {
    this.cfg = cfg;
    mkdirSync(cfg.dir, { recursive: true });
    mkdirSync(cfg.wall, { recursive: true });
  }

  // The machine itself runs: the keeper's own pid stands for it.
  async runPid() {
    return process.pid;
  }

  async isLumeRun() {
    return false;
  }

  async ip() {
    return "127.0.0.1";
  }

  // "Starting" it is making sure the house's launchd job is loaded and running, with its helpers.
  async start() {
    const loaded = await this.ensureAgents();
    return { already: !loaded.includes("house") };
  }

  // Every Glass House agent that isn't loaded is loaded again, and the ones loaded are named. The
  // keeper does this when it starts: on 27 Nov Glass House was stopped as a whole for a test and
  // only the house and the keeper were started again, which left the screen helper, figure, live
  // view, nightly pass and backup off until someone noticed (pi couldn't see the screen).
  async ensureAgents(labels = AGENTS) {
    const domain = `gui/${process.getuid()}`;
    const done = [];
    for (const name of labels) {
      const label = `com.glasshouse.${name}`;
      const plist = join(process.env.HOME, "Library/LaunchAgents", `${label}.plist`);
      if (!existsSync(plist)) continue;
      if (await run("/bin/launchctl", ["print", `${domain}/${label}`]).then(() => true, () => false)) continue;
      // a job just booted out may not be gone yet, and bootstrap then fails with error 5: try again
      for (let i = 0; i < 5; i++) {
        if (await run("/bin/launchctl", ["bootstrap", domain, plist]).then(() => true, () => false)) {
          done.push(name);
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    return done;
  }

  async stop() {
    throw Object.assign(new Error("Its computer is the Mac Studio itself: it isn't shut down from here."), { status: 409 });
  }

  // The password he gave Screen Sharing for VNC viewers (System Settings > General > Sharing >
  // Screen Sharing > (i) > VNC viewers may control screen with password), kept in a 0600 file.
  vncPassword() {
    try {
      return readFileSync(this.cfg.vncPasswordFile, "utf8").trim();
    } catch {
      return null;
    }
  }

  async vncListens() {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${this.cfg.vncPort}`, "-sTCP:LISTEN", "-Fn"]).catch(() => ({ stdout: "" }));
    return [...new Set(stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1)))];
  }

  // The nightly backups, newest first, in the shape the snapshot list had.
  async backups() {
    const dir = this.cfg.backups;
    if (!dir || !existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((n) => BACKUP.test(n))
      .map((n) => {
        const [, y, mo, d, h, mi] = n.match(BACKUP);
        return { name: n, at: new Date(+y, mo - 1, +d, +h, +mi).toISOString(), backup: true };
      })
      .sort((a, b) => (a.at < b.at ? 1 : -1));
  }

  async list() {
    return [];
  }

  async ssh(command, timeout = 60) {
    const { stdout } = await run("/bin/zsh", ["-c", command], { timeout: timeout * 1000, maxBuffer: 1 << 24 });
    return stdout;
  }
}
