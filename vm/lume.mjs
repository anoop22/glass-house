// Its computer: the macOS VM, run with lume. Everything here goes through the lume CLI, and
// lume's own files (~/.lume/<name>) are the only record of a VM. The one thing lume does not
// keep is which process runs it, so that pid is in a file.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, realpathSync, writeFileSync, rmSync, statSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[lume]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function vmConfig(env = process.env) {
  // "vm": a lume VM on this Mac; "host": this Mac itself is its computer (Stage 23, vm/host.mjs).
  // On a real Mac the house's own data folder is "Glass House" in the same account, so the
  // keeper keeps its files (the token, the keys, its logs) in a folder of their own.
  const computer = env.GLASS_HOUSE_COMPUTER === "host" ? "host" : "vm";
  const data = env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support", computer === "host" ? "Glass House Keeper" : "Glass House");
  const dir = join(data, "computer");
  const mine = env.GLASS_HOUSE_BOXES || join(homedir(), "Glass House");
  return {
    computer,
    name: env.GLASS_HOUSE_VM || (computer === "host" ? "this Mac" : "glass-house"),
    lume: env.GLASS_HOUSE_LUME || "/opt/homebrew/bin/lume",
    dir,
    pidFile: join(dir, "lume-run.pid"),
    log: join(dir, "lume-run.log"),
    // lume's VNC for the VM; macOS Screen Sharing's own port when this Mac is its computer
    vncPort: Number(env.GLASS_HOUSE_VNC_PORT || (computer === "host" ? 5900 : 5907)),
    // the nightly backups that replace snapshots on a real Mac (vm/backup.sh)
    backups: env.GLASS_HOUSE_BACKUPS || join(homedir(), "Glass House Backups"),
    vncPasswordFile: join(dir, "vnc-password"),
    // loaded into `lume run` so its VNC server listens on this Mac only (vm/local-bind.c)
    localBind: join(dir, "local-bind.dylib"),
    // the shared folder: plumbing only. Files cross in fresh folders inside it (see wall.mjs)
    wall: join(dir, "wall"),
    // what Anoop sees on the Mac
    inbox: join(mine, "Inbox"),
    outbox: join(mine, "Outbox"),
    // read-only mirror of his models file, whose real copy is Me/models.txt inside its computer
    modelsMirror: join(mine, "models.txt"),
    // the act-as-him judge's model: on the Mac only, so its computer can't change it
    judgeFile: join(mine, "judge.txt"),
    // a read-only mirror of his check-ins file, whose main copy is Me/check-ins.md inside its computer
    checkinsMirror: join(mine, "check-ins.md"),
    data,
    // his yes to an action held as him is signed here; the key never enters its computer (vm/actkey.mjs)
    actKey: join(data, "act-key"),
    // Apple push for his phone (vm/apns.mjs): the .p8 key he made, the team, the phone's token
    apns: join(data, "apns"),
    housePort: Number(env.GLASS_HOUSE_PORT || 4870),
    keeperPort: Number(env.GLASS_HOUSE_KEEPER_PORT || 4871),
    // the house's chat, relayed to this Mac's loopback (see keeper.mjs)
    relayPort: Number(env.GLASS_HOUSE_RELAY_PORT || 4872),
    // the door: screen and chat for a paired phone, through tailscale serve (see door.mjs)
    doorPort: Number(env.GLASS_HOUSE_DOOR_PORT || 4873),
    // the voice (voice/server.py), on this Mac only; the keeper serves it under /voice/
    voicePort: Number(env.GLASS_HOUSE_VOICE_PORT || 4874),
    voiceLog: join(data, "voice.log"),
    tokenFile: join(data, "phone-token"),
  };
}

export class Lume {
  constructor(cfg = vmConfig()) {
    this.cfg = cfg;
    mkdirSync(cfg.dir, { recursive: true });
    mkdirSync(cfg.wall, { recursive: true });
  }

  async cli(args, opts = {}) {
    const { stdout } = await run(this.cfg.lume, args, { timeout: opts.timeout || 120000, maxBuffer: 1 << 24 });
    return stdout;
  }

  async list() {
    return JSON.parse(await this.cli(["ls", "--format", "json"]));
  }

  async info(name = this.cfg.name) {
    try {
      return JSON.parse(await this.cli(["get", name, "--format", "json"]));
    } catch {
      return null;
    }
  }

  // The `lume run` process for this VM, if one is alive: from the pid file, checked against the
  // process table so a stale file or a reused pid is not mistaken for it.
  async runPid() {
    let pid = existsSync(this.cfg.pidFile) ? Number(readFileSync(this.cfg.pidFile, "utf8")) : 0;
    if (pid && (await this.isLumeRun(pid))) return pid;
    // started some other way (by hand, or before the pid file existed)
    const { stdout } = await run("/usr/bin/pgrep", ["-f", `lume run ${this.cfg.name}( |$)`]).catch(() => ({ stdout: "" }));
    pid = Number(stdout.trim().split("\n")[0]) || 0;
    return pid;
  }

  async isLumeRun(pid) {
    const { stdout } = await run("/bin/ps", ["-o", "command=", "-p", String(pid)]).catch(() => ({ stdout: "" }));
    return new RegExp(`lume run ${this.cfg.name}( |$)`).test(stdout.trim());
  }

  vncPassword() {
    if (!existsSync(this.cfg.vncPasswordFile)) {
      writeFileSync(this.cfg.vncPasswordFile, randomBytes(9).toString("base64url"), { mode: 0o600 });
    }
    return readFileSync(this.cfg.vncPasswordFile, "utf8").trim();
  }

  // The shim that keeps lume's VNC server on loopback, built from vm/local-bind.c when missing
  // or older than its source.
  async localBind() {
    const src = join(dirname(fileURLToPath(import.meta.url)), "local-bind.c");
    const lib = this.cfg.localBind;
    if (!existsSync(lib) || statSync(lib).mtimeMs < statSync(src).mtimeMs) {
      await run("/usr/bin/clang", ["-dynamiclib", "-O2", "-o", lib, src]);
    }
    return lib;
  }

  // The lume program itself. Homebrew's `lume` is a bash script that execs it, and macOS's bash
  // drops DYLD_* variables, so the shim would never reach lume through it.
  binary() {
    const path = realpathSync(this.cfg.lume);
    const head = readFileSync(path).subarray(0, 512).toString("latin1");
    const target = head.startsWith("#!") && /exec\s+"([^"]+)"/.exec(head);
    return target ? target[1] : path;
  }

  // Where the VNC server listens, from lsof: e.g. ["127.0.0.1:5907"], or ["*:5907"] if open to
  // the network (the shim not loaded, say after a lume update that hardens its signature).
  async vncListens() {
    const { stdout } = await run("/usr/sbin/lsof", ["-nP", `-iTCP:${this.cfg.vncPort}`, "-sTCP:LISTEN", "-Fn"]).catch(() => ({ stdout: "" }));
    return stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
  }

  // Starts the VM headless, with VNC on a fixed port and the wall folder shared. The process is
  // detached, writing to its own log, so it outlives whoever started it.
  async start() {
    if (await this.runPid()) return { already: true };
    const out = openSync(this.cfg.log, "a");
    const args = ["run", this.cfg.name, "--display", "none", "--vnc-port", String(this.cfg.vncPort),
      "--vnc-password", this.vncPassword(), "--shared-dir", `${this.cfg.wall}:rw`];
    const env = { ...process.env, DYLD_INSERT_LIBRARIES: await this.localBind(), GLASS_HOUSE_LOCAL_PORT: String(this.cfg.vncPort) };
    const child = spawn(this.binary(), args, { detached: true, stdio: ["ignore", out, out], env });
    child.unref();
    writeFileSync(this.cfg.pidFile, String(child.pid));
    debug("lume run", child.pid);
    return { pid: child.pid };
  }

  // The guest's address on the VM network, once it has one.
  async ip() {
    const i = await this.info();
    const vm = Array.isArray(i) ? i[0] : i;
    return vm?.ipAddress || vm?.ip || null;
  }

  async ssh(command, timeout = 60) {
    return this.cli(["ssh", this.cfg.name, command, "--timeout", String(timeout)], { timeout: (timeout + 15) * 1000 });
  }

  // Stopping for real: `lume stop` does nothing for a VM started with `lume run`. First ask macOS
  // inside to shut down (its disk is then clean), then SIGINT to `lume run`, then SIGKILL.
  async stop({ graceMs = 90000 } = {}) {
    const pid = await this.runPid();
    if (!pid) return { already: true };
    const gone = async (ms) => {
      for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) if (!(await this.isLumeRun(pid))) return true;
      return !(await this.isLumeRun(pid));
    };
    // the VM user's password is lume's default for its images and opens nothing outside the VM
    await this.ssh("echo lume | sudo -S shutdown -h now", 20).catch((e) => debug("shutdown over ssh:", e.message));
    let how = "shut down";
    if (!(await gone(graceMs))) {
      how = "SIGINT";
      process.kill(pid, "SIGINT");
      if (!(await gone(15000))) {
        how = "SIGKILL";
        process.kill(pid, "SIGKILL");
        await gone(5000);
      }
    }
    rmSync(this.cfg.pidFile, { force: true });
    return { stopped: true, how };
  }
}
