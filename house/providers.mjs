// Providers for the Settings sheet (Stage 13, PV-1 and PV-5): which are ready to use, which can be
// added and how, and the sign-in flows themselves. Three kinds:
//   - pi's sign-in providers (OpenAI Codex = his ChatGPT plan, ...) and pi's API-key providers:
//     readiness and sign-in are pi's own code, run in house/pi-auth.mjs against pi's agent folder;
//   - CLI providers: apps signed in inside its computer (Me/cli-providers.txt, house/cli-providers.mjs),
//     ready when the app's own check says so; signing one in opens a Terminal on its screen with the
//     app's own sign-in, which Anoop finishes there.
// No credential passes through here except an API key typed into the sheet, which goes straight to
// pi's sign-in (its stdin) and is never kept, logged or sent back.
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAN_NAMES, checkReady, load as loadCli, readCache, refreshModels, subsFile, writeSignedInPlans } from "./cli-providers.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;

// Anoop's call (23 Nov): Claude goes through Claude Code, not pi's own Anthropic sign-in, because
// Anthropic's terms keep subscription sign-ins to its own apps. Its API key stays addable.
const NOT_OFFERED = { anthropic: { oauth: "Claude comes through Claude Code here (Anthropic keeps its plan sign-ins to its own apps)." } };

function piAuth(cfg, args, { onLine } = {}) {
  const child = spawn(cfg.node, [join(HERE, "pi-auth.mjs"), ...args], {
    cwd: cfg.work,
    env: { ...process.env, PI_CODING_AGENT_DIR: cfg.piAgentDir, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buf = "";
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      try {
        onLine?.(JSON.parse(line));
      } catch {}
    }
  });
  // its stderr is pi's warnings; kept only in memory for a failure's reason
  let err = "";
  child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
  child.errText = () => err;
  return child;
}

let piCache = { at: 0, list: null };
export function piProviders(cfg, { fresh = false } = {}) {
  if (!fresh && piCache.list && Date.now() - piCache.at < 30000) return Promise.resolve(piCache.list);
  return new Promise((ok) => {
    let got = null;
    const child = piAuth(cfg, ["list"], { onLine: (o) => (got = o.providers) });
    const t = setTimeout(() => child.kill(), 30000);
    child.on("exit", () => {
      clearTimeout(t);
      if (got) {
        piCache = { at: Date.now(), list: got };
        // which providers are signed in on a plan right now (pi's own answer), for the wallet
        const subs = {};
        for (const p of got) if (p.ready && p.how === "oauth" && p.oauth?.subscription) subs[p.id] = PLAN_NAMES[p.id] || `${p.id}-plan`;
        try {
          writeSignedInPlans(subs, subsFile({ GLASS_HOUSE_DATA: cfg.data }));
        } catch {}
      }
      ok(got || piCache.list || []);
    });
  });
}

export async function cliProviders() {
  const { entries, problems } = loadCli();
  const cache = readCache();
  const out = await Promise.all(
    entries.map(async (e) => {
      const r = await checkReady(e);
      return { id: e.id, name: e.name, plan: e.plan, ready: r.ready, why: r.why || null, held: !!r.held, signIn: e.signIn || null, models: cache[e.id] || null };
    }),
  );
  return { list: out, problems };
}

// What the sheet shows: ready first, then what can be added. Each comes with how it is reached.
export async function overview(cfg, { fresh = false } = {}) {
  const [pi, cli] = await Promise.all([piProviders(cfg, { fresh }), cliProviders()]);
  const ready = [];
  const add = [];
  for (const p of pi) {
    if (p.ready) ready.push({ id: p.id, name: p.name, kind: "pi", how: p.how === "oauth" ? "signed in" : "key", subscription: p.how === "oauth" && !!p.oauth?.subscription });
    else {
      const ways = [];
      if (p.oauth && !NOT_OFFERED[p.id]?.oauth) ways.push({ type: "oauth", label: p.oauth.subscription ? "sign in with your plan" : "sign in" });
      if (p.apiKey?.canSave) ways.push({ type: "api_key", label: "API key" });
      if (ways.length) add.push({ id: p.id, name: p.name, kind: "pi", ways, note: NOT_OFFERED[p.id]?.oauth || null });
    }
  }
  for (const c of cli.list) {
    if (c.ready) ready.push({ id: c.id, name: c.name, kind: "cli", how: "app", subscription: true, plan: c.plan });
    else add.push({ id: c.id, name: c.name, kind: "cli", ways: c.held ? [] : [{ type: "app", label: "sign in on its screen" }], why: c.why, held: c.held, signIn: c.signIn });
  }
  // his plans first, then the rest by name
  add.sort((a, b) => (b.kind === "cli") - (a.kind === "cli") || !!b.ways.find((w) => w.label.includes("plan")) - !!a.ways.find((w) => w.label.includes("plan")) || a.name.localeCompare(b.name));
  return { ready, add, problems: cli.problems };
}

// ---------------------------------------------------------------- one sign-in at a time
// The flow's state is what the page shows: the link or the code, a question, how it ended. An answer
// is passed to pi's sign-in and not kept.
export class SignIns {
  constructor(cfg, { onDone } = {}) {
    this.cfg = cfg;
    this.onDone = onDone;
    this.flow = null;
    this.n = 0;
  }
  state() {
    const f = this.flow;
    if (!f) return { flow: null };
    return { flow: { id: f.id, provider: f.provider, name: f.name, type: f.type, status: f.status, link: f.link, code: f.code, ask: f.ask, progress: f.progress.slice(-3), message: f.message, at: f.at } };
  }
  start({ provider, type, name }) {
    if (this.flow?.status === "working") this.cancel();
    const f = { id: `s${++this.n}`, provider, name: name || provider, type, status: "working", link: null, code: null, ask: null, progress: [], message: null, at: new Date().toISOString() };
    this.flow = f;
    if (type === "app") return this.startApp(f);
    f.child = piAuth(this.cfg, ["login", provider, type], {
      onLine: (o) => {
        if (this.flow !== f) return;
        if (o.event === "link") f.link = { url: o.url, instructions: o.instructions };
        else if (o.event === "code") f.code = { code: o.code, url: o.url, expiresInSeconds: o.expiresInSeconds };
        else if (o.event === "ask") f.ask = { id: o.id, kind: o.kind, message: o.message, placeholder: o.placeholder, options: o.options || null };
        else if (o.event === "progress") f.progress.push(o.message);
        else if (o.event === "done") Object.assign(f, { status: "done", ask: null, message: type === "api_key" ? "Key saved." : "Signed in." });
        else if (o.event === "failed") Object.assign(f, { status: "failed", ask: null, message: o.message });
      },
    });
    f.child.on("exit", (code) => {
      if (f.status === "working") Object.assign(f, { status: "failed", ask: null, message: `pi's sign-in stopped (exit ${code}). ${f.child.errText().trim().split("\n").pop() || ""}`.trim() });
      if (DEBUG) console.error(`[providers] sign-in ${provider} ${type}: ${f.status}`);
      if (f.status === "done") {
        piCache = { at: 0, list: null };
        this.onDone?.(f);
      }
    });
    return this.state();
  }
  // a CLI's own sign-in, in a Terminal on its screen; the house then checks it again and again
  startApp(f) {
    const entry = loadCli().entries.find((e) => e.id === f.provider);
    if (!entry?.signIn) return Object.assign(f, { status: "failed", message: "Its entry has no sign-in." }) && this.state();
    const dir = join(this.cfg.data, "cli");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `sign-in-${entry.id}.command`);
    const cmd = entry.signIn.replace(/\s+\(.*\)\s*$/, "");
    writeFileSync(file, `#!/bin/zsh\nexport PATH="$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"\nclear\necho "Signing ${entry.name} in. Follow what it asks; close this window when it says you are signed in."\n${cmd}\n`, { mode: 0o755 });
    spawn("/usr/bin/open", ["-a", "Terminal", file], { stdio: "ignore", detached: true }).unref();
    f.progress.push(`A Terminal is open on its screen running ${cmd}.`);
    const poll = setInterval(async () => {
      if (this.flow !== f || f.status !== "working") return clearInterval(poll);
      const r = await checkReady(entry);
      if (!r.ready) return;
      clearInterval(poll);
      await refreshModels(entry).catch(() => null);
      Object.assign(f, { status: "done", message: "Signed in." });
      this.onDone?.(f);
    }, 5000);
    setTimeout(() => clearInterval(poll), 15 * 60000);
    return this.state();
  }
  answer({ id, text }) {
    const f = this.flow;
    if (!f || f.status !== "working" || !f.child || f.ask?.id !== id) return this.state();
    f.ask = null;
    f.child.stdin.write(JSON.stringify({ answer: id, text: String(text ?? "") }) + "\n");
    return this.state();
  }
  cancel() {
    const f = this.flow;
    if (!f) return this.state();
    if (f.status === "working") Object.assign(f, { status: "failed", ask: null, message: "Stopped." });
    try {
      f.child?.kill("SIGTERM");
    } catch {}
    return this.state();
  }
}
