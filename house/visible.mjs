// A specialist run on its screen (Stage 18, GL-2). Anoop's pick in the GL-1 spike: the real
// interactive CLI in a Terminal, the way a person would type `claude` and give it the task, with the
// house reading the CLI's own record of the run as it is written. Nothing the CLI does is hidden
// from the screen, and the chat step still fills in live from that record.
//
// - Claude Code: `claude --session-id <id> "<task>"`. Its transcript is
//   ~/.claude/projects/<folder>/<id>.jsonl; a Stop hook (in this run's own --settings) says the
//   turn is over.
// - Codex: `codex -C <folder> "<task>"`. Its record is the newest rollout file for that folder in
//   ~/.codex/sessions; `task_complete` in it says the turn is over.
// - Antigravity (agy): its record is a database, so its run stays the stream-json one, shown in the
//   Terminal through a readable printer (house/cli/show.mjs) and read from the tee'd stream file.
//
// When the turn is over the house ends the CLI, the window says so for a few seconds and closes.
// Stop ends what the window runs.
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { WORKWIN, closeWindow, exited, follow, helper, openWindow, shq, stopWindow } from "./workwin.mjs";
import { sourceShower, urlsOf } from "./sources.mjs";
import { consoleLine } from "./console.mjs";

const HOME = homedir();
const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[visible]", ...a);
const short = (s, n = 4000) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);
const realOf = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
};

// ---------------------------------------------------------------- reading each CLI's own record
// Claude Code's transcript: the same assistant/user messages as its stream (without the partial
// text), one line per content block, each repeating the message's usage.
export function claudeTranscriptReader(baseReader) {
  const seen = new Set();
  return (run, o) => {
    if (o.isSidechain) return; // a sub-agent's own steps: its call shows as one tool
    // an error Claude Code gives up on (a model it cannot use, a limit reached): interactive, it
    // would wait for the next message; for the house the turn is over
    if (o.type === "assistant" && o.isApiErrorMessage) {
      const t = (o.message?.content || []).map((c) => c.text || "").join(" ").trim();
      run.error = short(t || o.error || "Claude Code reported an error", 600);
      run.turnDone = true;
      return;
    }
    if (o.type === "assistant") {
      const m = o.message || {};
      run.model = m.model && m.model !== "<synthetic>" ? m.model : run.model;
      if (m.id && !seen.has(m.id) && m.usage) {
        seen.add(m.id);
        const u = m.usage;
        run.usage ||= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
        run.usage.input += u.input_tokens || 0;
        run.usage.output += u.output_tokens || 0;
        run.usage.cacheRead += u.cache_read_input_tokens || 0;
        run.usage.cacheWrite += u.cache_creation_input_tokens || 0;
      }
      baseReader(run, { type: "assistant", message: m });
      const texts = (m.content || []).filter((c) => c.type === "text" && c.text?.trim());
      if (texts.length) run.final = texts.at(-1).text;
    } else if (o.type === "user") baseReader(run, { type: "user", message: o.message });
    if (o.sessionId) run.sessionId = o.sessionId;
  };
}

// Codex's rollout file.
export function codexRolloutReader() {
  return (run, o) => {
    const p = o.payload || {};
    if (o.type === "session_meta") run.sessionId = p.id || p.session_id || run.sessionId;
    else if (o.type === "turn_context" && p.model) run.model = p.model;
    else if (o.type === "response_item") {
      if (p.type === "message" && p.role === "assistant") {
        const text = (p.content || []).map((c) => c.text || "").join("");
        if (text.trim()) run.items.push({ k: "text", id: p.id, text, done: true });
        if (p.phase === "final_answer") run.final = text;
      } else if (/_call$/.test(p.type || "")) {
        let input = p.arguments ?? p.input ?? p.action ?? {};
        if (typeof input === "string") {
          try {
            input = JSON.parse(input);
          } catch {
            // the exec tool's input is a script; its command is what a person would want to see
            const cmd = input.match(/cmd:\s*"((?:[^"\\]|\\.)*)"/);
            input = cmd ? { command: JSON.parse(`"${cmd[1]}"`) } : { input: input.slice(0, 400) };
          }
        }
        run.items.push({ k: "tool", id: p.call_id || p.id, name: p.name || p.type.replace(/_call$/, ""), input, output: "", status: p.type === "web_search_call" ? "ok" : "running" });
      } else if (/_call_output$/.test(p.type || "")) {
        const t = run.items.find((i) => i.k === "tool" && i.id === p.call_id);
        if (t) {
          const out = typeof p.output === "string" ? p.output : (p.output || []).map((x) => x.text || "").join("");
          Object.assign(t, { output: short(out), status: /exit code: [1-9]|"success":\s*false/i.test(out) ? "error" : "ok" });
        }
      }
    } else if (o.type === "event_msg") {
      if (p.type === "token_count" && p.info?.total_token_usage) {
        const u = p.info.total_token_usage;
        run.usage = { input: (u.input_tokens || 0) - (u.cached_input_tokens || 0), output: u.output_tokens || 0, cacheRead: u.cached_input_tokens || 0, cacheWrite: 0, cost: 0 };
      } else if (p.type === "task_complete") {
        run.final = p.last_agent_message ?? run.final;
        run.turnDone = true;
      } else if (p.type === "turn_aborted") {
        run.error = short(p.message || p.reason || "Codex stopped the turn", 600);
        run.turnDone = true;
      } else if (p.type === "error") run.error = short(p.message || "Codex reported an error", 600);
    }
  };
}

// The rollout Codex writes for this run: the first one for this folder that began after it started.
function findRollout(folder, since) {
  const root = join(HOME, ".codex/sessions");
  const days = [0, 1].map((back) => {
    const d = new Date(since - back * 86400e3);
    return join(root, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0"));
  });
  const want = realOf(folder);
  for (const dir of days) {
    let names = [];
    try {
      names = readdirSync(dir).filter((n) => n.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const n of names) {
      const f = join(dir, n);
      try {
        if (statSync(f).birthtimeMs < since - 2000) continue;
        const first = JSON.parse(readFileSync(f, "utf8").split("\n")[0]);
        if (realOf(first.payload?.cwd || "") === want) return f;
      } catch {}
    }
  }
  return null;
}

// Claude Code asks once whether a folder is trusted, and an answer for a folder holds for the
// folders inside it. The house answers it once for its whole Desktop (its computer is the boundary,
// as with --dangerously-skip-permissions), so runs in new folders never stop at the question. One
// entry per folder was tried first: with runs starting side by side, another Claude Code saving its
// own state over ~/.claude.json lost the entry, and a run sat at the question (24 Nov).
const WORK_ROOT = process.env.GLASS_HOUSE_WORK || join(HOME, "Desktop");
function trusted(d, key) {
  for (let p = key; p && p !== "/"; p = p.slice(0, p.lastIndexOf("/")) || "/") if (d.projects?.[p]?.hasTrustDialogAccepted) return true;
  return false;
}
// A folder inside a git repository is asked about at the repository's root (24 Nov: Projects/tally,
// its own repository, asked although its Desktop was trusted), so that root is trusted too.
function gitRoot(p) {
  for (let d = p; d && d !== "/"; d = d.slice(0, d.lastIndexOf("/")) || "/") if (existsSync(join(d, ".git"))) return d;
  return null;
}
function trustFolder(folder) {
  const f = join(HOME, ".claude.json");
  const key = realOf(folder);
  const root = realOf(WORK_ROOT);
  const repo = gitRoot(key);
  const want = [...new Set([key === root || key.startsWith(root + "/") ? root : key, ...(repo ? [repo] : [])])];
  const holds = (d) => want.every((k) => d.projects?.[k]?.hasTrustDialogAccepted) || (!repo && trusted(d, key));
  try {
    // another Claude Code saving its own state can write over the entry: write, wait a moment,
    // read again, until it holds
    for (let i = 0; i < 5; i++) {
      const d = JSON.parse(readFileSync(f, "utf8"));
      if (holds(d)) return true;
      d.projects ||= {};
      for (const k of want) d.projects[k] = { ...(d.projects[k] || {}), hasTrustDialogAccepted: true };
      writeFileSync(f + ".gh-tmp", JSON.stringify(d, null, 2));
      renameSync(f + ".gh-tmp", f);
      const t = Date.now() + 300;
      while (Date.now() < t);
    }
  } catch (e) {
    debug("trust", e.message);
  }
  return false;
}

// ---------------------------------------------------------------- one run in a Terminal
// h: the harness entry; run: the run record (filled in here); flush(force); opened(): the start gate
export function runVisible({ id, harness, h, task, folder, model, run, flush, opened, signal, readers, title }) {
  return new Promise((done) => {
    const since = Date.now();
    let src = null; // the record being followed
    let tail = null;
    let finished = false;
    let reader;
    // the pages it reads, opened in Safari as it reads them (GL-3)
    const pages = sourceShower({ who: (title || h.label).split(" · ")[0], log: (t) => consoleLine(t) });
    const subs = new Map(); // Claude Code's sub-agents: their transcripts, followed for the pages they read
    let body;
    const sid = randomUUID();
    const label = title || `${h.label} · ${task.split("\n")[0].slice(0, 60)}`;

    if (harness === "claude-code") {
      trustFolder(folder);
      run.sessionId = sid;
      reader = claudeTranscriptReader(readers["claude-code"]);
      src = join(HOME, ".claude/projects", realOf(folder).replace(/[^a-zA-Z0-9]/g, "-"), `${sid}.jsonl`);
    } else if (harness === "codex") reader = codexRolloutReader();
    else reader = readers[harness];

    const D = join(WORKWIN, id);
    mkdirSync(D, { recursive: true });
    writeFileSync(join(D, "task.txt"), task);
    const m = model ? model : null;
    if (harness === "claude-code") {
      writeFileSync(
        join(D, "settings.json"),
        JSON.stringify({
          skipDangerousModePermissionPrompt: true,
          hooks: { Stop: [{ hooks: [{ type: "command", command: `date +%s > ${shq(join(D, "turn-done"))}` }] }] },
          // what the plan's limits are, as Claude Code tells its status line
          statusLine: { type: "command", command: `cat > ${shq(join(D, "status.json"))}; echo` },
        }),
      );
      body = `cd ${shq(folder)}\nclaude --session-id ${sid}${m ? ` --model ${shq(m)}` : ""} --dangerously-skip-permissions --settings ${shq(join(D, "settings.json"))} "$(cat ${shq(join(D, "task.txt"))})"`;
    } else if (harness === "codex") {
      body = `cd ${shq(folder)}\ncodex --search --dangerously-bypass-approvals-and-sandbox -C ${shq(folder)}${m ? ` -m ${shq(m)}` : ""} "$(cat ${shq(join(D, "task.txt"))})"`;
    } else {
      src = join(D, "stream.jsonl");
      const show = new URL("./cli/show.mjs", import.meta.url).pathname;
      const args = h.args({ task: "__TASK__", model: m, folder }).map((a) => (a === "__TASK__" ? `"$(cat ${shq(join(D, "task.txt"))})"` : shq(a)));
      body = `cd ${shq(folder)}\necho ${shq(`${h.label}: ${task.split("\n")[0].slice(0, 200)}`)}\necho\n${h.bin} ${args.join(" ")} 2>${shq(join(D, "stderr.txt"))} | tee ${shq(src)} | ${shq(process.execPath)} ${shq(show)} ${harness}\necho "\${pipestatus[1]}" > ${shq(join(D, "exit-code"))}`;
    }
    openWindow({
      id,
      title: label,
      kind: "run",
      // Claude Code puts its own words in the title; its session id is there too
      altTitle: harness === "claude-code" ? sid : null,
      meta: { harness, folder, member: run.member || null },
      body,
    });
    run.command = harness === "claude-code" ? `claude --session-id ${sid} … (interactive, in a Terminal on its screen)` : harness === "codex" ? "codex … (interactive, in a Terminal on its screen)" : `${h.bin} … (in a Terminal on its screen)`;
    run.window = { id, title: label, dir: D };
    flush(true);

    const onLine = (line) => {
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        return;
      }
      opened();
      try {
        reader(run, o);
        for (const it of run.items) for (const u of urlsOf(it)) pages.add(u);
      } catch (e) {
        debug("reader", e.message);
      }
      flush(false);
    };

    const finish = (status, error) => {
      if (finished) return;
      finished = true;
      clearInterval(watch);
      signal?.removeEventListener?.("abort", onAbort);
      tail?.stop();
      for (const t of subs.values()) t.stop();
      pages.end().catch(() => {});
      run.pages = pages.shown;
      opened();
      run.ended = new Date().toISOString();
      run.durationMs = Date.parse(run.ended) - Date.parse(run.started);
      if (error && !run.error) run.error = error;
      if (harness === "claude-code") {
        // the plan's limits, if its status line was told them
        try {
          const st = JSON.parse(readFileSync(join(D, "status.json"), "utf8"));
          if (st.cost?.total_cost_usd != null && run.usage) run.usage.cost = +st.cost.total_cost_usd || 0;
          const rl = st.rate_limits || st.rateLimits;
          if (rl) for (const [k, v] of Object.entries(rl)) if (v && typeof v === "object") run.limits.push({ rateLimitType: k, status: "allowed", utilization: (v.used_percentage ?? v.usedPercent ?? 0) / 100, resetsAt: v.resets_at || v.resetsAt });
        } catch {}
      }
      if (harness === "agy") {
        try {
          run.exitCode = Number(readFileSync(join(D, "exit-code"), "utf8").trim());
        } catch {}
        const err = existsSync(join(D, "stderr.txt")) ? readFileSync(join(D, "stderr.txt"), "utf8").trim().split("\n").slice(-4).join("\n").slice(0, 600) : "";
        if (!run.error && !run.final && err && status !== "stopped") run.error = err;
      }
      for (const t of run.items) if (t.k === "tool" && t.status === "running") t.status = status === "stopped" ? "error" : "ok";
      run.status = status === "stopped" ? "stopped" : run.error ? "error" : "ok";
      // end the CLI (an interactive one waits for more); the script then gives the window its
      // token back and exits, so the window can be found and closed
      stopWindow(id);
      closeWindow(id, { afterMs: status === "stopped" ? 2500 : 8000 });
      flush(true);
      done(run);
    };

    const onAbort = () => finish("stopped");
    signal?.addEventListener?.("abort", onAbort, { once: true });
    if (signal?.aborted) return onAbort();

    let quietSince = Date.now();
    let askedAt = 0;
    const watch = setInterval(() => {
      if (!src && harness === "codex") src = findRollout(folder, since);
      if (harness === "claude-code" && src) {
        // sub-agents (Claude Code's Agent tool) keep their own transcripts beside the run's
        const dir = join(src.replace(/\.jsonl$/, ""), "subagents");
        try {
          for (const n of readdirSync(dir).filter((x) => x.endsWith(".jsonl")))
            if (!subs.has(n))
              subs.set(
                n,
                follow(join(dir, n), (line) => {
                  try {
                    const o = JSON.parse(line);
                    for (const c of o.message?.content || []) if (c.type === "tool_use") for (const u of urlsOf({ k: "tool", name: c.name, input: c.input })) pages.add(u);
                  } catch {}
                }),
              );
        } catch {}
      }
      if (src && !tail && existsSync(src)) tail = follow(src, onLine);
      tail?.now();
      if (harness === "claude-code" && existsSync(join(D, "turn-done"))) {
        // the Stop hook comes as the last lines are written: one more read, then done
        setTimeout(() => {
          tail?.now();
          finish("ok");
        }, 600);
        clearInterval(watch);
        return;
      }
      if (run.turnDone) return finish("ok");
      if (exited(id)) {
        tail?.now();
        if (harness === "agy") return finish("ok");
        return finish("error", `${h.label}'s window closed before it finished.`);
      }
      // nothing from the CLI after 20 s: if its window shows a question it is waiting on (Claude
      // Code's folder trust, say), the run ends now with the question in words, not five minutes later
      if (!run.items.length && Date.now() - quietSince > 20000 && Date.now() - askedAt > 10000) {
        askedAt = Date.now();
        helper({ cmd: "text", app: "com.apple.Terminal", title: `/work/${id}`, last: 3000 })
          .then((r) => {
            const t = String(r.text || "");
            if (/trust this folder|Do you trust/i.test(t)) {
              if (harness === "claude-code") trustFolder(folder);
              finish("error", `${h.label} stopped at its "do you trust this folder" question on the screen. The folder is trusted now: hand it over again.`);
            } else if (/\b(Enter to confirm|Press Enter|\(y\/n\)|\[y\/N\])/i.test(t)) finish("error", `${h.label} is waiting on a question on its screen: ${t.trim().split("\n").slice(-6).join(" ").slice(0, 300)}`);
          })
          .catch(() => {});
      }
      // nothing at all after three minutes: the CLI is stuck on something on its screen
      if (!run.items.length && Date.now() - quietSince > 300000) finish("error", `${h.label} showed nothing for five minutes (a prompt on its screen?).`);
    }, 400);
  });
}
