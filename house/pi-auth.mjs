// pi's own sign-ins, driven for the Settings sheet (PV-1, PV-5). Run by the house as a child process
// with PI_CODING_AGENT_DIR set to pi's agent folder, so this is pi's code doing what
// `pi auth check` and `pi auth login` do: the same ModelRuntime, the same provider login flows, the
// same auth.json. The difference is only where the link, the code and the questions go: to the
// page Anoop is using (Mac or phone) instead of a terminal.
//
//   node pi-auth.mjs list                 one JSON line: every pi provider, how it signs in, ready?
//   node pi-auth.mjs login <provider> <oauth|api_key>
//       out (one JSON line each): {event:"link",url,instructions} {event:"code",code,url}
//            {event:"ask",id,kind,message,placeholder,options} {event:"progress",message}
//            {event:"done"} {event:"failed",message}
//       in:  {answer:id,text}  (the reply to an ask; a secret is never echoed or written anywhere)
//
// Nothing here prints a credential: auth.json is written by pi's own credential store.
import { ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createInterface } from "node:readline";

const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
// an error from a sign-in can quote the provider's reply; anything token-like is cut out of it
const scrub = (s) => String(s).replace(/[A-Za-z0-9_\-.~+/=]{24,}/g, "…");
const [cmd, providerId, type] = process.argv.slice(2);
const runtime = await ModelRuntime.create({ allowModelNetwork: false, signal: AbortSignal.timeout(20000) });

if (cmd === "list") {
  const list = [];
  for (const p of runtime.getProviders()) {
    let check = null;
    try {
      check = await runtime.checkAuth(p.id, { signal: AbortSignal.timeout(5000) });
    } catch {}
    list.push({
      id: p.id,
      name: p.name,
      oauth: p.auth?.oauth ? { name: p.auth.oauth.name, subscription: !!p.auth.oauth.isSubscription } : null,
      apiKey: p.auth?.apiKey ? { name: p.auth.apiKey.name, canSave: !!p.auth.apiKey.login } : null,
      // what `pi auth check --provider <id>` says: ready when a credential resolves
      ready: !!check,
      how: check?.type || null,
      source: check?.source || null,
    });
  }
  out({ providers: list });
  process.exit(0);
}

if (cmd === "login") {
  const provider = runtime.getProvider(providerId);
  if (!provider) {
    out({ event: "failed", message: `pi has no provider called ${providerId}.` });
    process.exit(1);
  }
  const answers = new Map();
  let n = 0;
  createInterface({ input: process.stdin }).on("line", (line) => {
    try {
      const a = JSON.parse(line);
      let text = String(a.text ?? "").trim();
      // a callback address copied on a phone can lose its "http://"; pi's parser needs it
      if (/^(127\.0\.0\.1|localhost)[:/]/i.test(text)) text = "http://" + text;
      answers.get(a.answer)?.(text);
      answers.delete(a.answer);
    } catch {}
  });
  const controller = new AbortController();
  process.on("SIGTERM", () => controller.abort());
  const ask = (prompt) =>
    new Promise((resolve, reject) => {
      const id = `a${++n}`;
      answers.set(id, resolve);
      prompt.signal?.addEventListener("abort", () => reject(new Error("Login cancelled")), { once: true });
      // a choice of method: on a page far from its computer, a link or code beats a browser
      // callback to localhost inside the VM, so the device-code way is offered first
      const options = prompt.options ? [...prompt.options].sort((a, b) => /device|code/i.test(b.id + b.label) - /device|code/i.test(a.id + a.label)) : undefined;
      out({ event: "ask", id, kind: prompt.type, message: prompt.message, placeholder: prompt.placeholder || "", ...(options ? { options: options.map((o) => ({ id: o.id, label: o.label })) } : {}) });
    });
  const interaction = {
    signal: controller.signal,
    prompt: (p) => ask(p),
    notify(e) {
      if (e.type === "auth_url") out({ event: "link", url: e.url, instructions: e.instructions || "" });
      else if (e.type === "device_code") out({ event: "code", code: e.userCode, url: e.verificationUri, expiresInSeconds: e.expiresInSeconds || null });
      else if (e.type === "progress" || e.type === "info") out({ event: "progress", message: e.message });
    },
  };
  const settings = SettingsManager.create(process.cwd(), process.env.PI_CODING_AGENT_DIR, { projectTrusted: false });
  try {
    await runtime.login(provider.id, type === "api_key" ? "api_key" : "oauth", interaction, { getDeviceId: () => settings.getOrCreateDeviceId() });
    // the provider's own model list, refreshed now that it is signed in (as pi auth login does)
    try {
      await runtime.refresh({ providers: [provider.id], signal: AbortSignal.timeout(15000) });
    } catch {}
    out({ event: "done" });
    process.exit(0);
  } catch (e) {
    out({ event: "failed", message: controller.signal.aborted ? "Stopped." : scrub(e?.message || e).slice(0, 300) });
    process.exit(1);
  }
}
out({ event: "failed", message: "Use: list, or login <provider> <oauth|api_key>" });
process.exit(1);
