// pi as a child process in RPC mode: JSONL commands in on stdin, responses and events out on
// stdout. Every record in and out is appended to a log file so what happened is on disk, not in
// anyone's report. Stopping means closing stdin (pi then exits 0 on its own).
import { spawn, execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { createWriteStream, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { lineSplitter, frame } from "./framing.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;

export class Pi extends EventEmitter {
  constructor(cfg) {
    super();
    this.cfg = cfg;
    this.child = null;
    this.pending = new Map();
    this.n = 0;
    this.stopping = false;
  }

  get up() {
    return !!this.child && this.child.exitCode === null && !this.stopping;
  }

  // Resume `sessionFile` if it exists on disk; otherwise start a new conversation on `model`.
  start({ sessionFile, model } = {}) {
    const { cfg } = this;
    for (const d of [cfg.sessions, cfg.work, cfg.logs]) mkdirSync(d, { recursive: true });
    const args = [cfg.piCli, "--mode", "rpc", "--session-dir", cfg.sessions, "--no-mcp", "--no-skills", "--no-extensions"];
    for (const e of cfg.extensions) args.push("-e", e);
    if (existsSync(cfg.skills)) args.push("--skill", cfg.skills);
    const resuming = sessionFile && existsSync(sessionFile);
    if (resuming) args.push("--session", sessionFile);
    else if (model) args.push("--model", model);
    this.stopping = false;
    const child = spawn(cfg.node, args, {
      cwd: cfg.work,
      env: {
        ...process.env,
        // house/bin first: its screencapture goes through the screen helper (see that file)
        PATH: `${cfg.bin}:${dirname(cfg.node)}:${process.env.PATH}`,
        PI_CODING_AGENT_DIR: cfg.piAgentDir,
        // the specialists extension: where streams, the wallet and the locks are
        GLASS_HOUSE_SESSIONS: cfg.sessions,
        GLASS_HOUSE_WALLET: cfg.wallet,
        GLASS_HOUSE_LOCKS: cfg.locks,
        // the screen work and the specialists read their model from here at each use
        GLASS_HOUSE_MODELS_RESOLVED: cfg.modelsResolved,
        // the act-as-Anoop check (house/actgate.mjs): which sites, and where his yeses wait
        GLASS_HOUSE_CHECKINS_FILE: cfg.checkinsFile,
        GLASS_HOUSE_WATCHES: cfg.watchesDir,
        // the judge's model, as the keeper set it from the Mac (see house/config.mjs)
        GLASS_HOUSE_JUDGE_MODEL: cfg.judgeModel,
        GLASS_HOUSE_WAITING: cfg.waiting,
        // deep research: the chat's run going now (house/research-run.mjs)
        GLASS_HOUSE_RESEARCH_NOW: cfg.researchNow,
        GLASS_HOUSE_RESEARCH_QUEUE: cfg.researchQueue,
        GLASS_HOUSE_RESEARCH_BRIEFS: cfg.researchBriefs,
        // the team: its folder, where music and speech asked of the Mac wait, and its Inbox
        GLASS_HOUSE_TEAM: cfg.teamDir,
        GLASS_HOUSE_MAKES: cfg.makes,
        GLASS_HOUSE_INBOX: cfg.inbox,
        GLASS_HOUSE_WORK: cfg.work,
        GLASS_HOUSE_DATA: cfg.data,
        // the house itself, for tools that ask it (the Library's search keeps one index and model)
        GLASS_HOUSE_URL: `http://${cfg.host}:${cfg.port}`,
        GLASS_HOUSE_LIBRARY: cfg.library,
        PI_SKIP_VERSION_CHECK: "1",
        PI_TELEMETRY: "0",
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    const t0 = Date.now();
    const log = createWriteStream(join(cfg.logs, `pi-${new Date(t0).toISOString().replace(/[:.]/g, "-")}-${child.pid}.jsonl`));
    this.log = (dir, rec) => log.write(JSON.stringify({ t: Date.now() - t0, dir, rec }) + "\n");
    this.log("start", { args: args.slice(1), cwd: cfg.work, pid: child.pid });
    writeFileSync(cfg.piPidFile, String(child.pid));

    child.stdout.on(
      "data",
      lineSplitter((line) => {
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          this.log("bad", line);
          return;
        }
        this.log("out", rec);
        if (rec.type === "response" && rec.id && this.pending.has(rec.id)) {
          const p = this.pending.get(rec.id);
          this.pending.delete(rec.id);
          p.resolve(rec);
          return;
        }
        this.emit("event", rec);
      }),
    );
    child.stderr.on("data", (d) => {
      this.log("stderr", d.toString());
      if (DEBUG) process.stderr.write(`[pi] ${d}`);
    });
    child.stdin.on("error", () => {}); // a write after pi died; the exit handler deals with it
    child.on("exit", (code, signal) => {
      const expected = this.stopping;
      this.log("exit", { code, signal, expected });
      log.end();
      if (this.child === child) this.child = null;
      try {
        if (readFileSync(cfg.piPidFile, "utf8") === String(child.pid)) rmSync(cfg.piPidFile);
      } catch {}
      for (const p of this.pending.values()) p.reject(new Error("pi exited"));
      this.pending.clear();
      this.emit("exit", { code, signal, expected });
    });
    return child;
  }

  send(cmd) {
    if (!this.up) return Promise.reject(new Error("pi is not running"));
    const id = `h${++this.n}`;
    const full = { id, ...cmd };
    this.log("in", full);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.child.stdin.write(frame(full));
    });
  }

  // Close stdin and wait; pi finishes and exits 0. A stuck pi is signalled after a grace period.
  async stop(graceMs = 5000) {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    this.stopping = true;
    const exited = new Promise((res) => child.once("exit", res));
    child.stdin.end();
    const t = setTimeout(() => child.kill("SIGTERM"), graceMs);
    const k = setTimeout(() => child.kill("SIGKILL"), graceMs * 2);
    await exited;
    clearTimeout(t);
    clearTimeout(k);
  }
}

// A pi left behind by a house that was killed is still writing to the conversation file. Two
// writers on one file would corrupt it, so the new house ends the old pi before starting its own.
export function endOrphanPi(cfg) {
  let pid;
  try {
    pid = Number(readFileSync(cfg.piPidFile, "utf8"));
  } catch {
    return null;
  }
  // pi renames its process to "pi", and other pi agents may run on this Mac, so the pid is only
  // ours if that process is a pi working in our scratch folder.
  let cmd = "";
  let cwd = "";
  try {
    cmd = execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).trim();
    cwd = execFileSync("lsof", ["-a", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" })
      .split("\n")
      .find((l) => l.startsWith("n"))
      ?.slice(1);
  } catch {}
  if ((cmd === "pi" || cmd.includes(cfg.piCli)) && cwd && realpathSync(cwd) === realpathSync(cfg.work)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {}
  } else pid = null; // the pid was reused by something else, or pi is already gone
  rmSync(cfg.piPidFile, { force: true });
  return pid;
}
