// CLI providers: apps signed in inside its computer (Claude Code, agy) that pi can use as its
// model. They are listed in one small plain file, Me/cli-providers.txt, one entry per app, so adding
// another is one entry (the seed is house/cli-providers.txt). An entry says how to run the app, how
// to list its models, how to tell it is signed in, which plan its runs count against, and which
// stream it speaks (the adapters in house/pi-ext/cli-provider.ts read "claude" and "agy" streams).
//
//   claude-code                         the provider's name in pi (models are claude-code/<id>)
//     name: Claude (through Claude Code)
//     plan: claude                      the wallet's plan for its runs
//     speaks: claude                    which stream adapter reads it
//     run: claude                       the command
//     models: {house}/cli/claude-models.sh     a command whose lines start with model ids
//     signed in: claude auth status --json     ready when it exits 0 ...
//     ready when: "loggedIn": true             ... and its output holds this text
//     sign in: claude auth login              what he runs in a Terminal on its screen
//     not ready: <why>                         held back: shown as not ready, never run as pi's model
//
// Nothing here reads a credential: readiness is each app's own answer.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { consoleLine } from "./console.mjs";

const HOUSE = dirname(fileURLToPath(import.meta.url));
export const SEED = join(HOUSE, "cli-providers.txt");
const HOME = homedir();
// the apps live in ~/.local/bin and ~/.npm-global/bin inside its computer (README, the specialists)
export const PATH_WITH_APPS = [join(HOME, ".local/bin"), join(HOME, ".npm-global/bin"), dirname(process.execPath), process.env.PATH || "/usr/bin:/bin"].join(":");

const KEYS = { name: "name", plan: "plan", speaks: "speaks", run: "run", models: "models", "signed in": "check", "ready when": "readyWhen", "sign in": "signIn", "not ready": "held", note: "note" };

// Entries: a name at the start of a line, then indented "key: value" lines. "#" starts a note.
export function parse(text) {
  const entries = [];
  const problems = [];
  let cur = null;
  String(text || "")
    .split("\n")
    .forEach((raw, i) => {
      const line = raw.replace(/\s+#.*$/, "").replace(/^#.*$/, "");
      if (!line.trim()) return;
      if (!/^\s/.test(line)) {
        const id = line.trim();
        if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) return problems.push(`Line ${i + 1}: "${id}" is not a provider name (lower case, digits and dashes).`);
        cur = { id, line: i + 1 };
        entries.push(cur);
        return;
      }
      const m = line.trim().match(/^([a-z ]+):\s*(.*)$/i);
      if (!cur || !m || !KEYS[m[1].toLowerCase()]) return problems.push(`Line ${i + 1}: I can't read "${raw.trim()}".`);
      cur[KEYS[m[1].toLowerCase()]] = m[2].trim();
    });
  for (const e of entries) {
    for (const k of ["run", "speaks", "plan"]) if (!e[k]) problems.push(`${e.id}: it needs a "${Object.keys(KEYS).find((x) => KEYS[x] === k)}:" line.`);
    e.name ||= e.id;
  }
  return { entries: entries.filter((e) => e.run && e.speaks && e.plan), problems };
}

export function providersFile(env = process.env) {
  return env.GLASS_HOUSE_CLI_PROVIDERS || (env.GLASS_HOUSE_ME ? join(env.GLASS_HOUSE_ME, "cli-providers.txt") : SEED);
}
export function load(file = providersFile()) {
  // his copy is made from the seed once; after that it is his (and pi's) to change
  if (file !== SEED && !existsSync(file) && existsSync(SEED)) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, readFileSync(SEED, "utf8"));
  }
  try {
    return parse(readFileSync(file, "utf8"));
  } catch {
    return parse(readFileSync(SEED, "utf8"));
  }
}

// "{house}" in a command is this folder (its helper scripts live in house/cli/).
const fill = (cmd) => String(cmd).replaceAll("{house}", HOUSE);
export function sh(cmd, { timeoutMs = 30000 } = {}) {
  return new Promise((ok) =>
    execFile("/bin/zsh", ["-c", fill(cmd)], { timeout: timeoutMs, env: { ...process.env, PATH: PATH_WITH_APPS }, maxBuffer: 4 << 20 }, (e, out, err) =>
      ok({ code: e ? (typeof e.code === "number" ? e.code : 1) : 0, out: String(out || ""), err: String(err || "") }),
    ),
  );
}

// Is this app signed in? Its own check says, never guessed.
// the console says a check only when its answer changes (the sign-in flow asks every 5 s)
const lastReady = new Map();
export async function checkReady(e) {
  const r = await checkReady0(e);
  const said = r.ready ? "signed in" : `not ready (${String(r.why || "").slice(0, 100)})`;
  if (lastReady.get(e.id) !== said) consoleLine(`sign-in check, ${e.name || e.id}: ${said}`);
  lastReady.set(e.id, said);
  return r;
}
async function checkReady0(e) {
  if (e.held) return { ready: false, why: e.held, held: true };
  if (!e.check) return { ready: false, why: "No sign-in check in its entry." };
  const r = await sh(e.check);
  const said = (r.out + r.err).trim();
  if (r.code !== 0) return { ready: false, why: `${e.check} said: ${said.split("\n").slice(-2).join(" ").slice(0, 200) || `exit ${r.code}`}` };
  if (e.readyWhen && !said.includes(e.readyWhen)) return { ready: false, why: `${e.check} did not say ${e.readyWhen}.` };
  return { ready: true };
}

// Its models, from the app itself; the last good list is kept on disk with its date, and used
// when the app can't be asked (signed out, offline).
export function cacheFile(env = process.env) {
  return env.GLASS_HOUSE_CLI_MODELS || join(env.GLASS_HOUSE_DATA || join(HOME, "Library/Application Support/Glass House"), "cli-models.json");
}
export function readCache(file = cacheFile()) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}
export async function refreshModels(e, file = cacheFile()) {
  const cache = readCache(file);
  if (!e.models) return cache[e.id] || null;
  const r = await sh(e.models, { timeoutMs: 60000 });
  const list = [];
  for (const l of r.out.split("\n")) {
    const [id, ...rest] = l.trim().split(/\s+/);
    if (/^[a-z0-9][a-z0-9._:-]*$/i.test(id || "") && !list.some((m) => m.id === id)) list.push({ id, name: rest.join(" ").trim() || id });
  }
  if (r.code !== 0 || !list.length) return cache[e.id] ? { ...cache[e.id], stale: `${e.models} gave no list just now` } : null;
  const entry = { models: list, at: new Date().toISOString(), from: e.models };
  consoleLine(`model list, ${e.name || e.id}: ${list.length} models`);
  const now = readCache(file);
  now[e.id] = entry;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify(now, null, 2) + "\n");
  renameSync(file + ".tmp", file);
  return entry;
}

// pi's own providers that are reached only through a subscription sign-in (his plans, never a
// bill), and the plan each counts against.
export const PI_SUBSCRIPTIONS = { "openai-codex": "chatgpt" };
// Providers that can be signed in with a plan or given a pay-per-use key (openai: his ChatGPT plan or
// an API key). Which one is in use is pi's own answer (checkAuth: an OAuth sign-in that pi marks as a
// subscription); the house writes it to subscriptions.json beside its data, and only then is the
// provider counted as that plan. A key, or no answer, stays under its dollar allowance.
export const PLAN_NAMES = { openai: "chatgpt", anthropic: "claude", "github-copilot": "copilot", "kimi-coding": "kimi", xai: "supergrok", meta: "meta" };
export function subsFile(env = process.env) {
  return join(env.GLASS_HOUSE_DATA || join(HOME, "Library/Application Support/Glass House"), "subscriptions.json");
}
export function signedInPlans(file = subsFile()) {
  try {
    return JSON.parse(readFileSync(file, "utf8")).providers || {};
  } catch {
    return {};
  }
}
export function writeSignedInPlans(providers, file = subsFile()) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file + ".tmp", JSON.stringify({ at: new Date().toISOString(), providers }, null, 2) + "\n");
  renameSync(file + ".tmp", file);
}
// A provider's plan in the wallet: the CLI entry's plan, a pi subscription's plan, a provider signed
// in on a plan now, else the provider itself (where the bill comes from).
export function planOf(provider, entries = load().entries, signed = signedInPlans()) {
  return entries.find((e) => e.id === provider)?.plan || PI_SUBSCRIPTIONS[provider] || signed[provider] || provider;
}
// Plans that are subscriptions: counted in tokens and limits, never against a dollar allowance.
export function subscriptionPlans(entries = load().entries, signed = signedInPlans()) {
  return new Set([...entries.map((e) => e.plan), ...Object.values(PI_SUBSCRIPTIONS), ...Object.values(signed)]);
}
