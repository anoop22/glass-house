// A CLI's stream-json, printed for a person to read in its Terminal (Stage 18). Used for the runs
// that cannot be the interactive CLI (agy), and for anything else that streams JSON events.
//   <cli> --output-format stream-json … | tee stream.jsonl | node show.mjs <harness>
// It reads the stream with the same readers the house uses, so the screen and the chat agree.
import { createInterface } from "node:readline";
import { readers } from "../specialists.mjs";

const harness = process.argv[2] || "claude-code";
const read = readers[harness];
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;
const firstArg = (i) => {
  for (const k of ["command", "CommandLine", "query", "url", "Url", "file_path", "path", "TargetFile", "AbsolutePath", "pattern", "prompt", "description"]) if (i?.[k]) return String(i[k]).split("\n")[0].slice(0, 120);
  const s = JSON.stringify(i || {});
  return s === "{}" ? "" : s.slice(0, 120);
};

const run = { items: [], limits: [], final: "" };
const shown = new Map(); // item → { text: chars printed, status }
let lastPrint = Date.now();
const out = (s) => {
  process.stdout.write(s);
  lastPrint = Date.now();
};
const started = Date.now();

function render() {
  for (const it of run.items) {
    const s = shown.get(it) || { n: 0, status: null };
    if (it.k === "text") {
      if (it.text.length > s.n) {
        out(it.text.slice(s.n));
        s.n = it.text.length;
      }
      if (it.done && !s.ended) {
        out("\n");
        s.ended = true;
      }
    } else if (it.k === "thinking") {
      if (!s.n && it.text) {
        out(dim(`(thinking) ${it.text.replace(/\s+/g, " ").slice(0, 160)}\n`));
        s.n = 1;
      }
    } else if (it.k === "tool") {
      if (!s.status) out(cyan(`› ${it.name} ${firstArg(it.input)}\n`));
      if (it.status !== "running" && s.status !== it.status) {
        out(dim(`  ${it.status === "error" ? "✕" : "✓"} ${String(it.output || "").replace(/\s+/g, " ").slice(0, 160)}\n`));
      }
      s.status = it.status;
    } else if (it.k === "note" && !s.n) {
      out(`! ${it.text}\n`);
      s.n = 1;
    }
    shown.set(it, s);
  }
}

// a quiet line now and then while nothing comes, so the window never looks frozen
const beat = setInterval(() => {
  if (Date.now() - lastPrint > 8000) out(dim(`· still working (${Math.round((Date.now() - started) / 1000)} s)\n`));
}, 2000);

for await (const line of createInterface({ input: process.stdin })) {
  let o;
  try {
    o = JSON.parse(line);
  } catch {
    continue;
  }
  try {
    read(run, o);
  } catch {}
  render();
}
clearInterval(beat);
out(bold(`\n— done in ${Math.round((Date.now() - started) / 1000)} s${run.error ? `, with an error: ${run.error}` : ""}\n`));
