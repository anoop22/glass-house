// The specialists (DREAM 15): the coding apps installed on its computer, run headless on one task
// in one folder. pi stays the one mind; these are tools it hands work to, each spending one of
// Anoop's own plans. Three are installed: Claude Code, Codex and Antigravity (agy).
//
// Each run's JSON event stream is read as it comes, the way the Cutting Room reads Claude Code's
// (essay-studio/tools/cutting-room/cr/claude-cli.mjs; borrowed: the stream-json flags, the event
// shapes, cost from the result event, and starting Claude runs one at a time so two never refresh
// the same sign-in at once). Every harness's events become the same few items (text, tool, note),
// so the chat draws all three the same way.
//
// One writer per change (LESSONS rule 1): a run holds a lock on its folder while it works. Another
// run on an overlapping folder is refused, and pi's own write and edit tools are refused there
// (house/pi-ext/specialists.ts). Reading stays free. Locks are files, so the house and the page can
// see them; a lock whose process is gone is stale and ignored.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { runVisible } from "./visible.mjs";
import { visible } from "./workwin.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[specialists]", ...a);
const HOME = homedir();
const short = (s, n = 4000) => {
  s = typeof s === "string" ? s : s == null ? "" : JSON.stringify(s);
  return s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s;
};

// ---------------------------------------------------------------- the three harnesses
// plan: whose bill it is (the wallet's plan). goodAt: what pi is told, plainly.
export const HARNESSES = {
  "claude-code": {
    plan: "claude",
    bin: "claude",
    label: "Claude Code",
    goodAt: "Anthropic's coding agent on Anoop's Claude plan. Best for larger code changes across several files, careful refactors, and work that needs reading a lot of code first. It also has web search and web fetch of its own, so it is your research member for the open web (deep research).",
    args: ({ task, model }) => ["-p", task, "--output-format", "stream-json", "--verbose", "--include-partial-messages", ...(model ? ["--model", model] : []), "--dangerously-skip-permissions"],
  },
  codex: {
    plan: "chatgpt",
    bin: "codex",
    label: "Codex",
    goodAt: "OpenAI's coding agent on Anoop's ChatGPT plan. Good for focused code changes, fixing a failing test, and a second opinion or review of a change. It has live web search too, so it can be the research member for the open web on his ChatGPT plan.",
    // --search: its own live web search (the Responses web_search tool), so it can be the research member too
    args: ({ task, model, folder }) => ["--search", "exec", "--json", "--skip-git-repo-check", "--sandbox", "workspace-write", "-C", folder, ...(model ? ["-m", model] : []), task],
  },
  agy: {
    plan: "google",
    bin: "agy",
    label: "Antigravity (agy)",
    goodAt: "Google's agent on Anoop's Google plan. The only one with an image-making tool (generate_image), a browser and web search; ask for generate_image by name when you want a generated picture (left to itself it may draw one with code instead). Also takes code work on Gemini models, which spreads the load off the other two plans. Slower than the others.",
    args: ({ task, model }) => ["-p", task, "--output-format", "stream-json", ...(model ? ["--model", model] : []), "--dangerously-skip-permissions"],
  },
};

// ---------------------------------------------------------------- reading each stream
// A reader takes one parsed JSON event and updates the run: run.items (what the chat shows),
// run.final (the answer), run.usage, run.limits, run.sessionId, run.model, run.error.
function textItem(run) {
  const last = run.items.at(-1);
  if (last?.k === "text" && !last.done) return last;
  const t = { k: "text", text: "" };
  run.items.push(t);
  return t;
}
const toolById = (run, id) => run.items.find((i) => i.k === "tool" && i.id === id);
const endText = (run) => {
  const last = run.items.at(-1);
  if (last?.k === "text") last.done = true;
};

export const readers = {
  "claude-code"(run, o) {
    if (o.type === "system" && o.subtype === "init") {
      run.sessionId = o.session_id;
      run.model = o.model || run.model;
    } else if (o.type === "stream_event") {
      const e = o.event || {};
      if (e.type === "content_block_delta" && e.delta?.type === "text_delta") {
        textItem(run).text += e.delta.text;
        run.sawDeltas = true;
      } else if (e.type === "message_stop") endText(run);
    } else if (o.type === "assistant") {
      for (const c of o.message?.content || []) {
        if (c.type === "tool_use") {
          endText(run);
          run.items.push({ k: "tool", id: c.id, name: c.name, input: c.input || {}, output: "", status: "running" });
        } else if (c.type === "text" && c.text && !run.sawDeltas) {
          textItem(run).text += c.text;
          endText(run);
        }
      }
    } else if (o.type === "user") {
      for (const c of o.message?.content || []) {
        if (c.type !== "tool_result") continue;
        const t = toolById(run, c.tool_use_id);
        if (!t) continue;
        const out = typeof c.content === "string" ? c.content : (c.content || []).map((x) => x.text || (x.type === "image" ? "[image]" : "")).join("");
        Object.assign(t, { output: short(out), status: c.is_error ? "error" : "ok" });
      }
    } else if (o.type === "rate_limit_event" || /rate_limit/.test(o.type || "")) {
      run.limits.push({ at: new Date().toISOString(), ...(o.rate_limit_info || o) });
    } else if (o.type === "result") {
      run.sessionId = o.session_id || run.sessionId;
      run.final = typeof o.result === "string" ? o.result : run.final;
      if (o.is_error) run.error = short(o.result || o.subtype || "Claude Code reported an error", 600);
      const u = o.usage || {};
      run.usage = {
        input: u.input_tokens || 0,
        output: u.output_tokens || 0,
        cacheRead: u.cache_read_input_tokens || 0,
        cacheWrite: u.cache_creation_input_tokens || 0,
        cost: +o.total_cost_usd || 0,
      };
      if (o.modelUsage && Object.keys(o.modelUsage).length) run.model = Object.keys(o.modelUsage).join("+");
      if (o.permission_denials?.length) run.items.push({ k: "note", text: `Permission denied ${o.permission_denials.length}×: ${short(o.permission_denials, 400)}` });
    }
  },

  codex(run, o) {
    if (o.type === "thread.started") run.sessionId = o.thread_id;
    else if (o.type === "item.started" || o.type === "item.updated" || o.type === "item.completed") {
      const it = o.item || {};
      const done = o.type === "item.completed";
      if (it.type === "agent_message") {
        let t = run.items.find((i) => i.k === "text" && i.id === it.id);
        if (!t) run.items.push((t = { k: "text", id: it.id, text: "" }));
        t.text = it.text || t.text;
        if (done) {
          t.done = true;
          run.final = it.text || run.final;
        }
      } else if (it.type === "reasoning") {
        // its thinking: kept short, as pi's own thinking is folded
        let t = run.items.find((i) => i.k === "thinking" && i.id === it.id);
        if (!t) run.items.push((t = { k: "thinking", id: it.id, text: "" }));
        t.text = short(it.text || t.text, 2000);
      } else if (it.type === "error") {
        run.items.push({ k: "note", text: it.message || "error" });
      } else if (it.id) {
        let t = toolById(run, it.id);
        if (!t) run.items.push((t = { k: "tool", id: it.id, name: it.type, input: {}, output: "", status: "running" }));
        if (it.type === "command_execution") {
          t.input = { command: it.command };
          t.output = short(it.aggregated_output || "");
          if (done) t.status = it.exit_code === 0 || it.status === "completed" ? "ok" : "error";
        } else if (it.type === "file_change") {
          t.input = { changes: (it.changes || []).map((c) => `${c.kind} ${c.path}`) };
          if (done) t.status = it.status === "failed" ? "error" : "ok";
        } else {
          const { id, type, status, ...rest } = it;
          t.input = rest;
          if (done) t.status = status === "failed" ? "error" : "ok";
        }
      }
    } else if (o.type === "turn.completed") {
      const u = o.usage || {};
      // Codex's input_tokens include the cached ones
      run.usage = { input: (u.input_tokens || 0) - (u.cached_input_tokens || 0), output: u.output_tokens || 0, cacheRead: u.cached_input_tokens || 0, cacheWrite: 0, cost: 0 };
    } else if (o.type === "turn.failed" || o.type === "error") {
      run.error = short(o.error?.message || o.message || "Codex reported an error", 600);
    }
  },

  agy(run, o) {
    if (o.event === "init") {
      run.sessionId = o.conversation_id;
      run.cwd = o.init?.cwd;
    } else if (o.event === "step_update") {
      const s = o.step_update || {};
      const id = `step-${s.step_index}`;
      if (s.step_type === "agent_response") {
        let t = run.items.find((i) => i.k === "text" && i.id === id);
        if (!t) run.items.push((t = { k: "text", id, text: "" }));
        if (s.text_delta) t.text += s.text_delta;
        if (s.state === "DONE") t.done = true;
      } else if (s.step_type === "tool") {
        let t = toolById(run, id);
        if (!t) run.items.push((t = { k: "tool", id, name: s.tool_name || s.tool_info?.name || "tool", input: {}, output: "", status: "running" }));
        t.input = s.tool_info?.parameters || t.input;
        if (s.tool_info?.output != null) t.output = short(s.tool_info.output);
        if (s.state === "DONE") t.status = "ok";
        else if (s.state && s.state !== "ACTIVE") t.status = "error";
      }
    } else if (o.event === "result") {
      const r = o.result || {};
      run.final = r.response ?? run.final;
      if (r.status && r.status !== "SUCCESS") run.error = `agy ended with ${r.status}`;
      const u = r.usage || {};
      run.usage = { input: (u.input_tokens || 0), output: (u.output_tokens || 0) + (u.thinking_tokens || 0), cacheRead: u.cache_read_tokens || 0, cacheWrite: 0, cost: 0 };
    }
  },
};

// Where each harness keeps its own record of the run, inside its computer (openable there).
export function logOf(harness, run) {
  if (!run.sessionId) return null;
  if (harness === "claude-code") {
    let cwd = run.folder;
    try {
      cwd = realpathSync(cwd);
    } catch {}
    return join(HOME, ".claude/projects", cwd.replace(/[^a-zA-Z0-9]/g, "-"), `${run.sessionId}.jsonl`);
  }
  if (harness === "codex") {
    const root = join(HOME, ".codex/sessions");
    // newest day folders first; the file name ends with the thread id
    try {
      for (const y of readdirSync(root).sort().reverse())
        for (const m of readdirSync(join(root, y)).sort().reverse())
          for (const d of readdirSync(join(root, y, m)).sort().reverse()) {
            const f = readdirSync(join(root, y, m, d)).find((n) => n.endsWith(`${run.sessionId}.jsonl`));
            if (f) return join(root, y, m, d, f);
          }
    } catch {}
    return null;
  }
  if (harness === "agy") return join(HOME, ".gemini/antigravity-cli/conversations", `${run.sessionId}.db`);
  return null;
}

// Codex keeps its plan's limits in its own log (token_count events: the 5-hour and weekly windows,
// as percent used). The latest one after a run is what the plan said then. Nothing is invented: a
// harness that reports no limits has none here.
export function codexLimits(logFile) {
  if (!logFile) return [];
  let last = null;
  try {
    for (const line of readFileSync(logFile, "utf8").split("\n")) {
      if (!line.includes('"rate_limits"')) continue;
      try {
        const r = JSON.parse(line).payload?.rate_limits;
        if (r) last = r;
      } catch {}
    }
  } catch {}
  if (!last) return [];
  const win = (w, name) => (w ? { window: name, minutes: w.window_minutes, usedPercent: w.used_percent, resetsAt: w.resets_at ? new Date(w.resets_at * 1000).toISOString() : null } : null);
  return [win(last.primary, "primary"), win(last.secondary, "secondary"), last.plan_type ? { plan: last.plan_type } : null, last.rate_limit_reached_type ? { reached: last.rate_limit_reached_type } : null].filter(Boolean);
}

// The model Codex's own log says it ran on (its turn_context record).
export function codexModel(logFile) {
  if (!logFile) return null;
  let model = null;
  try {
    for (const line of readFileSync(logFile, "utf8").split("\n")) {
      if (!line.includes('"turn_context"')) continue;
      try {
        const p = JSON.parse(line).payload;
        if (p?.model) model = p.model;
      } catch {}
    }
  } catch {}
  return model;
}

// The limits in words, for the ledger and the step.
export function limitsLine(limits = []) {
  const parts = [];
  for (const l of limits) {
    if (l.window) parts.push(`${l.usedPercent}% of the ${l.minutes >= 1440 ? `${Math.round(l.minutes / 1440)}-day` : `${Math.round(l.minutes / 60)}-hour`} limit used`);
    else if (l.plan) parts.push(`plan ${l.plan}`);
    else if (l.reached) parts.push(`limit reached: ${l.reached}`);
    else if (l.status || l.rateLimitType) {
      // Claude Code's rate_limit_event: which window, whether it allows runs, how full, when it resets
      const win = String(l.rateLimitType || "").replace("five_hour", "5-hour").replace("seven_day", "7-day").replace(/_/g, " ");
      const resets = l.resetsAt ? new Date(l.resetsAt * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "";
      parts.push(`${win ? `${win} limit` : "limit"}: ${l.status || "?"}${l.utilization != null ? `, ${Math.round(l.utilization * 100)}% used` : ""}${resets ? `, resets ${resets}` : ""}`);
    }
  }
  // Claude Code repeats the same event during a run: each window said once
  return [...new Set(parts)].join("; ");
}

// ---------------------------------------------------------------- one writer per change
const within = (a, b) => a === b || a.startsWith(b.endsWith(sep) ? b : b + sep);
export const overlaps = (a, b) => within(a, b) || within(b, a);
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const real = (p) => {
  try {
    return realpathSync(p);
  } catch {
    // a path not made yet: its nearest existing parent, made real, plus the rest
    const parts = resolve(p).split(sep);
    for (let i = parts.length - 1; i > 0; i--) {
      const head = parts.slice(0, i).join(sep) || sep;
      if (existsSync(head)) return join(realpathSync(head), ...parts.slice(i));
    }
    return resolve(p);
  }
};

export class Locks {
  constructor(dir) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
  }
  // the live locks (a lock left by a process that is gone is removed)
  list() {
    const out = [];
    for (const n of readdirSync(this.dir).filter((n) => n.endsWith(".json"))) {
      const f = join(this.dir, n);
      try {
        const l = JSON.parse(readFileSync(f, "utf8"));
        if (l.pid && !alive(l.pid)) {
          rmSync(f, { force: true });
          continue;
        }
        out.push(l);
      } catch {}
    }
    return out;
  }
  // the lock a path falls under, if any
  holding(path) {
    const p = real(path);
    return this.list().find((l) => within(p, l.folder)) || null;
  }
  // take the folder for one writer, or say who has it
  acquire({ id, folder, holder, pid = process.pid }) {
    const f = real(folder);
    const clash = this.list().find((l) => overlaps(f, l.folder));
    if (clash) return { ok: false, clash };
    const lock = { id, folder: f, holder, pid, since: new Date().toISOString() };
    // wx: two takers at the same moment cannot both write the same name
    writeFileSync(join(this.dir, `${id}.json`), JSON.stringify(lock), { flag: "wx" });
    const again = this.list().filter((l) => l.id !== id && overlaps(f, l.folder));
    if (again.length) {
      this.release(id);
      return { ok: false, clash: again[0] };
    }
    return { ok: true, lock };
  }
  release(id) {
    rmSync(join(this.dir, `${id}.json`), { force: true });
  }
}

// ---------------------------------------------------------------- the wallet's record
// One JSON line per run in Wallet/specialist-runs.jsonl; wallet.mjs puts each in the ledger.
export function recordRun(wallet, rec) {
  mkdirSync(wallet, { recursive: true });
  appendFileSync(join(wallet, "specialist-runs.jsonl"), JSON.stringify(rec) + "\n");
}

// ---------------------------------------------------------------- running one
// Claude Code refreshes its sign-in on its first API call; two starting together can sign it out
// (the Cutting Room met this on 14 Nov). Runs of one harness start one at a time: the next is
// spawned once the one before has said anything, or ended, or a minute has passed.
const startGates = {};

// Stage 18: by default the run happens in a Terminal on its screen (house/visible.mjs); `screen:
// false` (or GLASS_HOUSE_VISIBLE=0) runs it headless, as before.
export function runHarness({ harness, task, folder, model, onUpdate = () => {}, signal, env = process.env, streamFile, screen = true, windowId, title }) {
  const h = HARNESSES[harness];
  if (!h) throw new Error(`No harness ${harness}. There are: ${Object.keys(HARNESSES).join(", ")}.`);
  // model: Anoop's choice for this app (his models file), or one pi named; none lets the app use its own default
  const run = { harness, plan: h.plan, folder, task, model: model || null, items: [], final: "", usage: null, limits: [], sessionId: null, error: null, started: new Date().toISOString(), status: "running" };
  let lastFlush = 0;
  const flush = (force) => {
    const now = Date.now();
    if (!force && now - lastFlush < 250) return;
    lastFlush = now;
    if (streamFile) {
      try {
        writeFileSync(streamFile + ".tmp", JSON.stringify(run));
        // rename is atomic: a reader never sees half a file
        renameSync(streamFile + ".tmp", streamFile);
      } catch (e) {
        debug("stream file", e.message);
      }
    }
    onUpdate(run);
  };
  return new Promise(async (done) => {
    const before = startGates[harness] || Promise.resolve();
    let release;
    startGates[harness] = new Promise((r) => (release = r));
    await before;
    const gateTimer = setTimeout(release, 60_000);
    const opened = () => {
      clearTimeout(gateTimer);
      release();
    };
    if (signal?.aborted) {
      opened();
      run.status = "stopped";
      run.error = "Stopped before it started.";
      flush(true);
      return done(run);
    }
    if (screen && visible()) {
      const r = await runVisible({ id: windowId || `run-${Date.now().toString(36)}`, harness, h, task, folder, model: run.model, run, flush, opened, signal, readers, title });
      r.log = logOf(harness, r);
      if (harness === "codex") {
        r.limits = codexLimits(r.log);
        r.model = codexModel(r.log) || r.model;
      }
      flush(true);
      return done(r);
    }
    const args = h.args({ task, model: run.model, folder });
    run.command = [h.bin, ...args.map((a) => (a === task ? "<task>" : a))].join(" ");
    // where the installers put them inside its computer (SP-1); Codex runs on the house's own Node
    const PATH = [env.PATH, join(HOME, ".local/bin"), join(HOME, ".npm-global/bin"), dirname(process.execPath)].filter(Boolean).join(":");
    const child = spawn(h.bin, args, { cwd: folder, env: { ...env, PATH }, stdio: ["ignore", "pipe", "pipe"] });
    run.pid = child.pid;
    let buf = "";
    let err = "";
    const onAbort = () => {
      run.status = "stopped";
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5000).unref?.();
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
    child.stdout.on("data", (d) => {
      opened();
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let o;
        try {
          o = JSON.parse(line);
        } catch {
          continue;
        }
        try {
          readers[harness](run, o);
        } catch (e) {
          debug("reader", e.message);
        }
        flush(false);
      }
    });
    child.stderr.on("data", (d) => {
      err += d;
      if (err.length > 20000) err = err.slice(-10000);
    });
    child.on("error", (e) => {
      run.error = `Could not start ${h.label}: ${e.message}`;
    });
    child.on("close", (code, sig) => {
      opened();
      signal?.removeEventListener?.("abort", onAbort);
      run.exitCode = code;
      run.ended = new Date().toISOString();
      run.durationMs = Date.parse(run.ended) - Date.parse(run.started);
      run.log = logOf(harness, run);
      if (harness === "codex") {
        run.limits = codexLimits(run.log);
        // which model answered, as Codex's own log says (its event stream does not)
        run.model = codexModel(run.log) || run.model;
      }
      const tail = err.trim().split("\n").slice(-4).join("\n").slice(0, 600);
      // agy exits 0 even when a permission was denied; an empty answer with words on stderr is a failure
      if (!run.error && !run.final && tail && run.status !== "stopped") run.error = tail;
      if (!run.error && code !== 0 && run.status !== "stopped") run.error = `${h.label} exited ${code ?? sig}${tail ? `: ${tail}` : ""}`;
      for (const t of run.items) if (t.k === "tool" && t.status === "running") t.status = run.status === "stopped" ? "error" : "ok";
      if (run.status !== "stopped") run.status = run.error ? "error" : "ok";
      flush(true);
      done(run);
    });
  });
}

// Read a kept stream back (the house shows a run that pi never got to finish, after a restart).
export function readStream(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// The run, as the words pi gets back.
export function summary(run) {
  const tools = run.items.filter((i) => i.k === "tool");
  const lines = [];
  lines.push(`${HARNESSES[run.harness]?.label || run.harness} ${run.status === "ok" ? "finished" : run.status === "stopped" ? "was stopped" : "failed"} in ${Math.round((run.durationMs || 0) / 1000)} s on ${run.model}, in ${run.folder}.`);
  if (run.error) lines.push(`Error: ${run.error}`);
  if (tools.length) lines.push(`It made ${tools.length} tool call${tools.length === 1 ? "" : "s"}: ${[...new Set(tools.map((t) => t.name))].join(", ")}.`);
  if (run.usage) lines.push(`Usage: ${run.usage.input + run.usage.cacheRead + run.usage.cacheWrite} tokens in (${run.usage.cacheRead} read from cache${run.usage.cacheWrite ? `, ${run.usage.cacheWrite} written to it` : ""}), ${run.usage.output} out${run.usage.cost ? `, $${run.usage.cost.toFixed(4)} at API prices (on his plan, not billed)` : ""}.`);
  const lim = limitsLine(run.limits);
  if (lim) lines.push(`Plan limits it reported: ${lim}.`);
  if (run.log) lines.push(`Its own log: ${run.log.replace(HOME, "~")}`);
  // a run stopped before its answer (cut off by a research's clock) still gives what it had said
  const said = run.items.filter((i) => i.k === "text" && i.text?.trim()).map((i) => i.text.trim()).join("\n\n");
  lines.push("", "Its answer:", run.final?.trim() || (said ? `(stopped before a final answer; what it had said)\n${short(said, 12000)}` : "(none)"));
  lines.push("", "Check the result yourself before you rely on it: read the diff (git diff) and run the test.");
  return lines.join("\n");
}

export const harnessHelp = () =>
  Object.entries(HARNESSES)
    .map(([k, h]) => `- ${k}: ${h.goodAt}`)
    .join("\n");
