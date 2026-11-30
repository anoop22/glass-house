// The voice on this Mac (voice/server.py; docs/voice.md says why the Mac): the keeper starts it
// if nothing answers on its port, and passes /voice/* requests to it from the chat relay (the
// Mac app) and the door (a paired phone). It listens on 127.0.0.1 only and keeps no state the
// keeper needs: whether it answers /health is whether it is there.
import { spawn } from "node:child_process";
import { existsSync, openSync } from "node:fs";
import { request } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

export class Voice {
  constructor(cfg, log = () => {}) {
    this.port = cfg.voicePort;
    this.logFile = cfg.voiceLog;
    this.log = log;
    this.starting = null;
  }

  async health() {
    try {
      const r = await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1500) });
      return await r.json();
    } catch {
      return null;
    }
  }

  // Started detached with its own log, so a keeper restart does not cost the 20 s it takes to
  // load the models again.
  async ensure() {
    if (this.starting || (await this.health())) return;
    const python = join(ROOT, "voice/venv/bin/python");
    if (!existsSync(python)) return this.log("voice: no voice/venv; see README (Talking)");
    const out = openSync(this.logFile.replace(/\.log$/, "-server.log"), "a");
    const child = spawn(python, [join(ROOT, "voice/server.py")], {
      detached: true,
      stdio: ["ignore", out, out],
      env: { ...process.env, GLASS_HOUSE_VOICE_PORT: String(this.port), GLASS_HOUSE_VOICE_LOG: this.logFile },
    });
    child.unref();
    this.log(`voice: started (pid ${child.pid})`);
    this.starting = setTimeout(() => (this.starting = null), 60000);
  }

  // /voice/hear -> /hear on the voice service, as it is (body streamed both ways).
  pass(req, res) {
    const path = req.url.replace(/^\/voice/, "") || "/";
    const headers = { "content-type": req.headers["content-type"] || "application/octet-stream" };
    for (const h of ["content-length", "x-glass-house-source", "x-glass-house-final"]) if (req.headers[h]) headers[h] = req.headers[h];
    const up = request({ host: "127.0.0.1", port: this.port, method: req.method, path, headers }, (r) => {
      res.writeHead(r.statusCode, { "Content-Type": r.headers["content-type"] || "application/json", "Cache-Control": "no-store", ...(r.headers["content-length"] ? { "Content-Length": r.headers["content-length"] } : {}) });
      r.pipe(res);
    });
    up.on("error", () => {
      if (!res.headersSent) res.writeHead(503, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "the voice is not running" }));
      this.ensure();
    });
    res.on("close", () => up.destroy());
    req.pipe(up);
  }
}
