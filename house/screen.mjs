// The house's side of the screen helper (screen/Screen.swift): one JSON line to its Unix socket,
// one JSON line back. The helper does one request at a time, so callers simply wait their turn.
//   node house/screen.mjs info            (a quick check from a shell inside its computer)
//   node house/screen.mjs shot out.jpg
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SOCKET = process.env.GLASS_HOUSE_SCREEN_SOCKET || join(homedir(), "House/screen.sock");

export function ask(req, { socket = SOCKET, timeoutMs = 30000 } = {}) {
  return new Promise((resolve, reject) => {
    const c = createConnection(socket);
    let buf = "";
    const t = setTimeout(() => {
      c.destroy();
      reject(new Error(`the screen helper did not answer "${req.cmd}" in ${timeoutMs / 1000} s`));
    }, timeoutMs);
    c.on("connect", () => c.write(JSON.stringify(req) + "\n"));
    c.on("data", (d) => (buf += d));
    c.on("end", () => {
      clearTimeout(t);
      try {
        const r = JSON.parse(buf);
        if (r.ok) resolve(r);
        else reject(new Error(r.error || "the screen helper failed"));
      } catch {
        reject(new Error("the screen helper gave no answer"));
      }
    });
    c.on("error", (e) => {
      clearTimeout(t);
      reject(new Error(e.code === "ENOENT" || e.code === "ECONNREFUSED" ? "the screen helper is not running" : e.message));
    });
  });
}

// How different two 64x48 grey thumbnails are: the share of cells that changed clearly. A blinking
// caret or a ticking clock moves a cell by far less than the threshold.
export function changed(a, b, threshold = 24) {
  if (!a || !b) return 1;
  const x = Buffer.from(a, "base64");
  const y = Buffer.from(b, "base64");
  if (x.length !== y.length) return 1;
  let n = 0;
  for (let i = 0; i < x.length; i++) if (Math.abs(x[i] - y[i]) > threshold) n++;
  return n / x.length;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, out] = process.argv.slice(2);
  const r = await ask({ cmd: cmd || "info" });
  if (r.jpeg && out) {
    writeFileSync(out, Buffer.from(r.jpeg, "base64"));
    delete r.jpeg;
    delete r.thumb;
    r.file = out;
  }
  console.log(JSON.stringify(r));
}
