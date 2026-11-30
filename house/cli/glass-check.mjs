#!/usr/bin/env node
// Stage 18 checks, run inside its computer (lume ssh glass-house 'node ~/House/house/cli/glass-check.mjs …'):
//   terminal <window id>   the text a house Terminal shows now (through the screen helper), saved
//                          beside the window, so it can be set against the CLI's own log
//   shell <session file>   pi's bash calls in a session file, set against the pi shell log
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { ask } from "../screen.mjs";

const W = join(homedir(), "Library/Application Support/Glass House/work");
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
const [what, arg] = process.argv.slice(2);
if (what === "terminal") {
  let r;
  try {
    r = await ask({ cmd: "text", app: "Terminal", title: `/work/${arg}`, house: true });
  } catch {
    r = await ask({ cmd: "text", app: "Terminal", title: `GH-${arg}`, house: true });
  }
  writeFileSync(join(W, arg, "terminal-text.txt"), r.text);
  console.log(JSON.stringify({ chars: r.length }));
} else if (what === "shell") {
  const calls = [];
  // only calls since the pi shell log began (it did not exist before Stage 18)
  const { statSync } = await import("node:fs");
  const since = statSync(join(W, "pi-shell.log")).birthtimeMs;
  for (const l of readFileSync(arg, "utf8").split("\n")) {
    try {
      const o = JSON.parse(l);
      if (Date.parse(o.timestamp) < since) continue;
      for (const c of o.message?.content || []) if (c.type === "toolCall" && c.name === "bash") calls.push(c.arguments?.command);
    } catch {}
  }
  const log = strip(readFileSync(join(W, "pi-shell.log"), "utf8"));
  const shown = calls.filter((c) => log.includes(`$ ${String(c).trim()}`));
  console.log(JSON.stringify({ bashCalls: calls.length, inShellWindow: shown.length, missing: calls.filter((c) => !shown.includes(c)).map((c) => String(c).slice(0, 80)) }));
}

// watch: wait for the next run window, keep its text until it closes, then set it against the
// CLI's own transcript (Claude Code): its tool calls and its answer should all be on the screen.
if (what === "watch") {
  const { readdirSync, existsSync } = await import("node:fs");
  const before = new Set(readdirSync(W));
  let id = null;
  const until = Date.now() + 10 * 60000;
  while (!id && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 1000));
    id = readdirSync(W).find((n) => !before.has(n) && existsSync(join(W, n, "window.json")) && JSON.parse(readFileSync(join(W, n, "window.json"), "utf8")).kind === "run");
  }
  if (!id) throw new Error("no run window opened");
  let text = "";
  while (JSON.parse(readFileSync(join(W, id, "window.json"), "utf8")).state === "open") {
    try {
      const r = await ask({ cmd: "text", app: "Terminal", title: `/work/${id}`, house: true });
      if (r.text.length >= text.length * 0.5) text = r.text;
    } catch {}
    await new Promise((r) => setTimeout(r, 1500));
  }
  writeFileSync(join(W, id, "terminal-text.txt"), text);
  const cmd = readFileSync(join(W, id, "run.command"), "utf8");
  const sid = cmd.match(/--session-id ([0-9a-f-]{36})/)?.[1];
  const folder = cmd.match(/\ncd '([^']+)'/)?.[1];
  const out = { id, chars: text.length };
  if (sid && folder) {
    const log = join(homedir(), ".claude/projects", folder.replace(/[^a-zA-Z0-9]/g, "-"), `${sid}.jsonl`);
    const flat = (s) => strip(String(s)).replace(/\s+/g, "");
    const screen = flat(text);
    const tools = [];
    let answer = "";
    for (const l of readFileSync(log, "utf8").split("\n")) {
      try {
        const o = JSON.parse(l);
        if (o.type !== "assistant" || o.isSidechain) continue;
        for (const c of o.message?.content || []) {
          if (c.type === "tool_use") tools.push({ name: c.name, arg: String(c.input?.command || c.input?.url || c.input?.file_path || c.input?.query || c.input?.pattern || "").split("\n")[0].slice(0, 40) });
          if (c.type === "text" && c.text.trim()) answer = c.text.trim();
        }
      } catch {}
    }
    out.log = log.replace(homedir(), "~");
    out.toolsInLog = tools.length;
    // Claude Code shows each call by its own label (and groups reads: "Read 1 file, listed 1
    // directory"), and draws the answer's markdown, so labels and the answer without markdown are looked for
    const LABEL = { Bash: /Bash\(/, Read: /Read\d*file|Read\(/, Write: /Write\(/, Edit: /Update\(|Edit\(/, Glob: /listed|Search|Glob/, Grep: /Search|Grep/, LS: /listed/, WebFetch: /Fetch\(/, WebSearch: /WebSearch|Search\(/, Agent: /Agent|Task/, ToolSearch: /./ };
    out.toolsOnScreen = tools.filter((t) => (LABEL[t.name] || new RegExp(t.name)).test(screen)).length;
    const md = (s) => flat(s).replace(/[`*_#>]/g, "");
    out.answerOnScreen = md(screen).includes(md(answer).slice(0, 80));
    out.answerStart = answer.slice(0, 80);
  }
  console.log(JSON.stringify(out));
}
