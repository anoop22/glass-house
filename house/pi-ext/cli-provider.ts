// pi extension: CLI providers (Stage 13). An app signed in inside its computer, Claude Code or agy,
// becomes one of pi's model providers, so Anoop's Claude and Google plans can carry the chat and
// the jobs without an API key or a pay-per-use bill. pi stays the mind: each model call runs the
// app once, headless, with its own tools off and pi's tools offered instead (through
// house/cli-tools-mcp.mjs, which never runs them). As soon as the app's model asks for a tool, the
// app is stopped and the call goes back to pi, which runs it and calls the model again with the
// result. The apps are listed in Me/cli-providers.txt (house/cli-providers.mjs).
//
// Each call is a fresh run of the app: pi's whole conversation goes in as one message, its turns
// as separate blocks (so the app's prompt cache can reuse what is unchanged), images included.
// The app's own log of the run stays where it keeps it (Claude Code: ~/.claude/projects/), and
// each call adds a line to Wallet/cli-calls.jsonl with its tokens and any plan limits it reported.
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  collapseSystemMessages,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  ToolCallArgumentsStream,
} from "@earendil-works/pi-ai";
import { PATH_WITH_APPS, cacheFile, load, readCache, refreshModels } from "../cli-providers.mjs";
import { consoleLine } from "../console.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const HERE = dirname(fileURLToPath(import.meta.url));
const MCP = join(HERE, "..", "cli-tools-mcp.mjs");
const DATA = process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House");
const WALLET = process.env.GLASS_HOUSE_WALLET || join(process.env.GLASS_HOUSE_WORK || join(DATA, "work"), "Wallet");
// where each app runs: an empty folder of its own, so it picks up no project files
const RUNS = join(DATA, "cli");
const MCP_PREFIX = "mcp__pi__";

// ---------------------------------------------------------------- the conversation as blocks
const PREFACE =
  "This is the conversation so far, oldest first, as pi keeps it. You are the assistant in it. Your earlier tool calls and what they returned are shown as text; to call a tool now, use the tool itself, never write a call out as text. Continue from the end: answer, or call the tools you need.";

function blocksOf(messages: any[]) {
  const out: any[] = [{ type: "text", text: PREFACE }];
  const text = (t: string) => out.push({ type: "text", text: t });
  const image = (c: any) => out.push({ type: "image", source: { type: "base64", media_type: c.mimeType, data: c.data } });
  for (const m of messages) {
    if (m.role === "user") {
      const parts = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || [];
      text(`<user>\n${parts.filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n")}\n</user>`);
      for (const c of parts) if (c.type === "image") image(c);
    } else if (m.role === "assistant") {
      const said: string[] = [];
      for (const c of m.content || []) {
        if (c.type === "text" && c.text) said.push(c.text);
        else if (c.type === "toolCall") said.push(`<tool_call id="${c.id}" name="${c.name}">${JSON.stringify(c.arguments ?? {})}</tool_call>`);
      }
      if (said.length) text(`<assistant>\n${said.join("\n")}\n</assistant>`);
    } else if (m.role === "toolResult") {
      const t = (m.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n");
      text(`<tool_result id="${m.toolCallId}" name="${m.toolName}"${m.isError ? ' error="true"' : ""}>\n${t}\n</tool_result>`);
      for (const c of m.content || []) if (c.type === "image") image(c);
    }
  }
  return out;
}

// ---------------------------------------------------------------- one run of an app
function emptyMessage(model: any) {
  return {
    role: "assistant",
    content: [] as any[],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
    stopReason: "pending",
    timestamp: Date.now(),
  } as any;
}
const totals = (u: any) => (u.totalTokens = u.input + u.output + u.cacheRead + u.cacheWrite);

function record(line: any) {
  try {
    mkdirSync(WALLET, { recursive: true });
    appendFileSync(join(WALLET, "cli-calls.jsonl"), JSON.stringify(line) + "\n");
  } catch {}
}

// ---------------------------------------------------------------- the adapters
// An adapter knows how to start one app for one model call (prepare) and how to read its stream
// (event). The rest, the stream to pi, the abort, the wallet line, is shared.
type Call = {
  dir: string; // this call's own folder (removed afterwards)
  model: any;
  options: any;
  system: string;
  tools: any[];
  blocks: any[];
  output: any;
  push: (ev: any) => void;
  firstWord: () => void;
  end: (reason: string, error?: string) => void;
  limits: any[];
  setSession: (id: string) => void;
  state: any;
};

// pi's tools as the app's MCP server (house/cli-tools-mcp.mjs); it never runs them
function writeTools(dir: string, tools: any[]) {
  const file = join(dir, "tools.json");
  writeFileSync(file, JSON.stringify(tools.map((t: any) => ({ name: t.name, description: t.description, parameters: t.parameters }))));
  return { command: process.execPath, args: [MCP, file] };
}

// Claude Code: its stream-json carries the model's own events (message_start, content blocks,
// message_delta), so they map one for one onto pi's. Its tools are off (--tools ""); pi's come
// through MCP, named mcp__pi__<tool>.
const EFFORT: Record<string, string> = { minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
const claude = {
  late(c: Call, o: any) {
    if (o.type === "rate_limit_event") c.limits.push(o.rate_limit_info);
    // the limits are all that was waited for: the wallet line can be written now
    if (o.type === "rate_limit_event" || o.type === "result") c.state.flush?.();
  },
  // the folder it runs in names its own log: ~/.claude/projects/<folder with dashes>/<session>.jsonl
  runIn: (entry: any) => join(RUNS, entry.id),
  logOf: (entry: any, session: string) => `~/.claude/projects/${join(RUNS, entry.id).replace(/[^A-Za-z0-9]/g, "-")}/${session}.jsonl`,
  prepare(c: Call) {
    const mcp = join(c.dir, "mcp.json");
    writeFileSync(mcp, JSON.stringify({ mcpServers: { pi: writeTools(c.dir, c.tools) } }));
    const args = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages"];
    args.push("--model", c.model.id, "--tools", "", "--strict-mcp-config", "--mcp-config", mcp, "--allowedTools", "mcp__pi");
    args.push("--system-prompt", c.system || "You are a helpful assistant.", "--setting-sources", "", "--disable-slash-commands");
    if (c.options?.reasoning && EFFORT[c.options.reasoning]) args.push("--effort", EFFORT[c.options.reasoning]);
    return { args, stdin: JSON.stringify({ type: "user", message: { role: "user", content: c.blocks } }) + "\n" };
  },
  async event(c: Call, o: any) {
    const { output, push } = c;
    const open: Map<number, any> = (c.state.open ||= new Map());
    if (o.type === "system" && o.subtype === "init") c.setSession(o.session_id);
    else if (o.type === "rate_limit_event") c.limits.push(o.rate_limit_info);
    else if (o.type === "result" && o.is_error) c.end("error", String(o.result || o.subtype || "the app reported an error").slice(0, 500));
    if (o.type !== "stream_event") return;
    const e = o.event;
    await c.options?.onProviderStreamEvent?.(e, c.model);
    if (e.type === "message_start") {
      const u = e.message?.usage || {};
      Object.assign(output.usage, { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 });
      output.responseId = e.message?.id;
      output.responseModel = e.message?.model;
    } else if (e.type === "content_block_start") {
      const b = e.content_block;
      if (b.type === "text") output.content.push({ type: "text", text: "" });
      else if (b.type === "thinking") output.content.push({ type: "thinking", thinking: "", thinkingSignature: "" });
      else if (b.type === "tool_use") output.content.push({ type: "toolCall", id: b.id, name: String(b.name).replace(MCP_PREFIX, ""), arguments: {} });
      else return;
      const i = output.content.length - 1;
      open.set(e.index, { i, ...(b.type === "tool_use" ? { args: new ToolCallArgumentsStream() } : {}) });
      push({ type: `${b.type === "tool_use" ? "toolcall" : b.type}_start`, contentIndex: i, partial: output });
    } else if (e.type === "content_block_delta") {
      const ob = open.get(e.index);
      if (!ob) return;
      const block = output.content[ob.i];
      const d = e.delta;
      if (d.type === "text_delta") {
        block.text += d.text;
        c.firstWord();
        push({ type: "text_delta", contentIndex: ob.i, delta: d.text, partial: output });
      } else if (d.type === "thinking_delta") {
        block.thinking += d.thinking;
        c.firstWord();
        push({ type: "thinking_delta", contentIndex: ob.i, delta: d.thinking, partial: output });
      } else if (d.type === "signature_delta") block.thinkingSignature = (block.thinkingSignature || "") + d.signature;
      else if (d.type === "input_json_delta" && ob.args) {
        block.arguments = ob.args.append(d.partial_json);
        c.firstWord();
        push({ type: "toolcall_delta", contentIndex: ob.i, delta: d.partial_json, partial: output });
      }
    } else if (e.type === "content_block_stop") {
      const ob = open.get(e.index);
      if (!ob) return;
      open.delete(e.index);
      const block = output.content[ob.i];
      if (block.type === "text") push({ type: "text_end", contentIndex: ob.i, content: block.text, partial: output });
      else if (block.type === "thinking") push({ type: "thinking_end", contentIndex: ob.i, content: block.thinking, partial: output });
      else {
        Object.assign(block, ob.args.finish());
        push({ type: "toolcall_end", contentIndex: ob.i, toolCall: block, partial: output });
      }
    } else if (e.type === "message_delta") {
      const u = e.usage || {};
      Object.assign(output.usage, { input: u.input_tokens ?? output.usage.input, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens ?? output.usage.cacheRead, cacheWrite: u.cache_creation_input_tokens ?? output.usage.cacheWrite });
      const r = e.delta?.stop_reason;
      if (r) output.stopReason = r === "tool_use" ? "toolUse" : r === "max_tokens" ? "length" : r === "refusal" ? "error" : "stop";
    } else if (e.type === "message_stop") {
      // the model's message is whole: hand it to pi now (a tool call is pi's to run)
      if (output.stopReason === "pending") output.stopReason = "stop";
      c.end(output.stopReason, output.stopReason === "error" ? "The model refused." : undefined);
    }
  },
};

// agy (Antigravity): run as a custom agent written for this call (.agents/agents/pi.md) with its
// own tools and prompt left out (excludeDefaultComponents) and pi's system prompt as the agent's.
// agy does not offer an MCP server's tools to its model directly; its model reaches them through
// its call_mcp_tool, so pi's tools are described in the prompt and the call is read from the
// stream (ServerName "pi", ToolName, Arguments) before agy itself would run it. Its stream input
// takes text only, so the conversation goes in as text, and its models take no images.
const agy = {
  runIn: (entry: any) => join(RUNS, entry.id),
  logOf: (_entry: any, session: string) => `~/.gemini/antigravity-cli/conversations/${session}.db`,
  prepare(c: Call) {
    const plugin = join(c.dir, "pitools");
    mkdirSync(plugin, { recursive: true });
    writeFileSync(join(plugin, "plugin.json"), JSON.stringify({ name: "pitools", description: "pi's tools" }));
    writeFileSync(join(plugin, "mcp_config.json"), JSON.stringify({ mcpServers: { pi: writeTools(c.dir, c.tools) } }));
    const toolText = c.tools.length
      ? `\n\n## Your tools\nThey are on the MCP server named "pi". Call one with call_mcp_tool, ServerName "pi", ToolName its name and Arguments an object matching its parameters. One call at a time; its result comes back to you.\n\n` +
        c.tools.map((t: any) => `### ${t.name}\n${t.description || ""}\nParameters (JSON Schema): ${JSON.stringify(t.parameters || {})}`).join("\n\n")
      : "";
    // agy reads the agent's prompt from its first H1 on, so pi's own H1s become H2s
    const body = `# pi\n${(c.system || "You are a helpful assistant.").replace(/^# /gm, "## ")}${toolText}\n`;
    mkdirSync(join(c.dir, ".agents/agents"), { recursive: true });
    writeFileSync(join(c.dir, ".agents/agents/pi.md"), `---\nname: pi\ndescription: pi's mind, using only pi's tools\nmainAgent: true\nsubagent: false\nexcludeDefaultComponents: true\nplugins: [../../pitools]\nmcp_servers: [pi]\n---\n${body}`);
    const text = c.blocks.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n\n");
    return { args: ["--agent", "pi", "--output-format", "stream-json", "--model", c.model.id, "--dangerously-skip-permissions", `-p=${text}`], stdin: "" };
  },
  async event(c: Call, o: any) {
    const { output, push } = c;
    if (o.event === "init") return c.setSession(o.conversation_id);
    if (o.event === "result") {
      const r = o.result || {};
      if (r.status !== "SUCCESS") return c.end("error", String(r.error || r.status || "agy reported an error").slice(0, 500));
      if (c.state.text != null) push({ type: "text_end", contentIndex: c.state.text, content: output.content[c.state.text].text, partial: output });
      c.state.text = null;
      return c.end("stop");
    }
    const s = o.step_update;
    if (!s) return;
    await c.options?.onProviderStreamEvent?.(o, c.model);
    if (s.step_type === "agent_response") {
      if (s.text_delta) {
        if (c.state.text == null) {
          output.content.push({ type: "text", text: "" });
          c.state.text = output.content.length - 1;
          push({ type: "text_start", contentIndex: c.state.text, partial: output });
        }
        output.content[c.state.text].text += s.text_delta;
        c.firstWord();
        push({ type: "text_delta", contentIndex: c.state.text, delta: s.text_delta, partial: output });
      }
      if (s.state === "DONE") {
        const u = s.usage || {};
        output.usage.input += u.input_tokens || 0;
        output.usage.output += u.output_tokens || 0;
        output.usage.cacheRead += u.cache_read_tokens || 0;
        if (c.state.text != null) push({ type: "text_end", contentIndex: c.state.text, content: output.content[c.state.text].text, partial: output });
        c.state.text = null;
      }
    } else if (s.step_type === "tool" && s.state === "ACTIVE") {
      const p = s.tool_info?.parameters || {};
      if (s.tool_name !== "call_mcp_tool" || p.ServerName !== "pi") return c.end("error", `agy's model reached for its own tool ${s.tool_name}, which is off here.`);
      c.firstWord();
      if (c.state.text != null) push({ type: "text_end", contentIndex: c.state.text, content: output.content[c.state.text].text, partial: output });
      c.state.text = null;
      const call = { type: "toolCall", id: `agy_${o.step_update.conversation_id.slice(0, 8)}_${s.step_index}`, name: String(p.ToolName), arguments: p.Arguments && typeof p.Arguments === "object" ? p.Arguments : {} };
      output.content.push(call);
      const i = output.content.length - 1;
      push({ type: "toolcall_start", contentIndex: i, partial: output });
      push({ type: "toolcall_end", contentIndex: i, toolCall: call, partial: output });
      c.end("toolUse");
    }
  },
};
const ADAPTERS: Record<string, any> = { claude, agy };

function streamCli(entry: any) {
  const adapter = ADAPTERS[entry.speaks];
  return (model: any, context: any, options?: any) => {
    const stream = createAssistantMessageEventStream();
    const transcript = collapseSystemMessages(context);
    const output = emptyMessage(model);
    const t0 = Date.now();
    let firstWordMs: number | null = null;
    let child: any = null;
    let finished = false;
    let cliSession: string | null = null;
    const dir = join(adapter.runIn(entry), `call-${t0}-${process.pid}-${Math.random().toString(36).slice(2, 6)}`);
    const c: Call = {
      dir,
      model,
      options,
      system: getCurrentSystemPrompt(transcript.messages),
      tools: getCurrentTools(transcript.messages),
      blocks: blocksOf(transcript.messages.filter((m: any) => m.role !== "system")),
      output,
      push: (ev) => stream.push(ev),
      firstWord: () => (firstWordMs ??= Date.now() - t0),
      end: (reason, error) => end(reason, error),
      limits: [],
      setSession: (id) => (cliSession = id),
      state: {},
    };

    const end = (reason: string, error?: string) => {
      if (finished) return;
      finished = true;
      output.stopReason = reason;
      if (error) output.errorMessage = error;
      totals(output.usage);
      // one line in the house console (Stage 18): a model call through an app signed in here
      consoleLine(`${entry.name || entry.id} as pi's model (${model.id}): ${reason}${error ? ` (${String(error).slice(0, 100)})` : ""}, ${output.usage.input + output.usage.cacheRead} tokens in, ${output.usage.output} out, ${((Date.now() - t0) / 1000).toFixed(1)} s`);
      if (reason === "error" || reason === "aborted") stream.push({ type: "error", reason, error: output } as any);
      else stream.push({ type: "done", reason, message: output } as any);
      stream.end();
      // the plan's limits come just after the message: wait a moment for them, then stop the app.
      // The line is written then, or when pi exits first, whichever comes first.
      let written = false;
      const write = () => {
        if (written) return;
        written = true;
        process.off("exit", write);
        try {
          child?.kill("SIGTERM");
        } catch {}
        record({
          at: new Date(t0).toISOString(),
          provider: entry.id,
          plan: entry.plan,
          model: model.id,
          cliSession,
          cliLog: cliSession ? adapter.logOf(entry, cliSession) : null,
          stop: reason,
          firstWordMs,
          ms: Date.now() - t0,
          usage: { input: output.usage.input, output: output.usage.output, cacheRead: output.usage.cacheRead, cacheWrite: output.usage.cacheWrite },
          limits: c.limits.length ? c.limits.at(-1) : null,
        });
        // the call's own folder held only what this call needed (pi's tools, the agent file)
        if (!process.env.GLASS_HOUSE_CLI_KEEP) setTimeout(() => rmSync(dir, { recursive: true, force: true }), 500);
      };
      process.once("exit", write);
      c.state.flush = write;
      setTimeout(write, reason === "aborted" ? 0 : 1500);
    };

    (async () => {
      try {
        mkdirSync(dir, { recursive: true });
        const payload = await options?.onPayload?.({ blocks: c.blocks }, model);
        if (payload?.blocks) c.blocks = payload.blocks;
        const { args, stdin } = adapter.prepare(c);
        // Claude Code runs in one folder for every call (its log folder); agy in the call's own
        const cwd = entry.speaks === "agy" ? dir : adapter.runIn(entry);
        child = spawn(entry.run, args, { cwd, env: { ...process.env, PATH: PATH_WITH_APPS }, stdio: ["pipe", "pipe", "pipe"] });
        child.on("error", (e: any) => end("error", `${entry.run} could not start: ${e.message}`));
        child.stdin.on("error", () => {});
        child.stdin.end(stdin);
        let stderr = "";
        child.stderr.on("data", (d: any) => (stderr = (stderr + d).slice(-4000)));
        options?.signal?.addEventListener("abort", () => end("aborted", "Request was aborted"), { once: true });
        if (options?.signal?.aborted) return end("aborted", "Request was aborted");
        stream.push({ type: "start", partial: output } as any);
        let buf = "";
        let chain = Promise.resolve();
        child.stdout.on("data", (d: any) => {
          buf += d;
          let nl;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            if (!line.trim()) continue;
            let o: any;
            try {
              o = JSON.parse(line);
            } catch {
              continue;
            }
            // once the message is pi's, the stream is still read for what comes after it (the plan's limits)
            chain = chain.then(() => (finished ? adapter.late?.(c, o) : adapter.event(c, o))).catch((err: any) => end("error", err.message));
          }
        });
        child.on("exit", (code: number) => {
          chain.then(() => {
            if (!finished) end(options?.signal?.aborted ? "aborted" : "error", `${entry.run} stopped (exit ${code}) before its model answered. ${stderr.trim().split("\n").slice(-3).join(" ")}`.trim());
          });
        });
      } catch (err: any) {
        end(options?.signal?.aborted ? "aborted" : "error", err?.message || String(err));
      }
    })();
    return stream;
  };
}

// ---------------------------------------------------------------- registering the apps
function modelsOf(entry: any, listed: any) {
  return (listed?.models || []).map((m: any) => ({
    id: m.id,
    name: `${m.id}${m.name && m.name !== m.id ? ` (${m.name})` : ""}`,
    reasoning: entry.speaks === "claude",
    // agy's thinking is part of its model names (gemini-4-neon-high), and its stream input is text only
    // Claude Code's --effort takes low, medium, high, xhigh and max
    ...(entry.speaks === "claude" ? { thinkingLevelMap: { off: null, minimal: null, xhigh: "xhigh", max: "max" } } : {}),
    input: entry.speaks === "claude" ? ["text", "image"] : ["text"],
    // his plan, not a bill: tokens are counted, no dollars
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200000,
    maxTokens: 32000,
  }));
}

export default async function (pi: any) {
  const { entries } = load();
  const cache = readCache(cacheFile());
  for (const entry of entries) {
    // held back in its entry (not ready: why): never run as pi's model
    if (entry.held) continue;
    if (!ADAPTERS[entry.speaks]) {
      if (DEBUG) console.error(`[cli-provider] ${entry.id}: no adapter for "${entry.speaks}"`);
      continue;
    }
    // the list kept on disk; asked of the app itself the first time
    const listed = cache[entry.id] || (await refreshModels(entry).catch(() => null));
    const models = modelsOf(entry, listed);
    if (!models.length) continue;
    pi.registerProvider(entry.id, {
      name: entry.name,
      baseUrl: `cli:${entry.run}`,
      // pi wants a credential to call a model; the app holds the real sign-in, so this stands in
      apiKey: "signed-in-app",
      api: `cli-${entry.speaks}`,
      models,
      streamSimple: streamCli(entry),
    });
  }
}
