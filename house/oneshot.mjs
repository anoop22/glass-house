// One model call through pi's print mode, outside any conversation: no tools, no session, nothing
// of its computer loaded. pi holds the sign-in (this file never reads it). The call's usage goes in
// the wallet as it happens (Wallet/other-runs.jsonl, so the ledger has it), under `what`.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { recordOther } from "./wallet.mjs";
import { ROOT } from "./config.mjs";
import { load as loadCli } from "./cli-providers.mjs";
import { consoleLine } from "./console.mjs";

export function oneShot({ prompt, model, thinking = "off", what, wallet, piCli, piAgentDir, node = process.execPath, timeoutMs = 120000 }) {
  const t0 = Date.now();
  consoleLine(`${what || "a small call"}: asking ${model}…`);
  return new Promise((resolve, reject) => {
    // a model of an app signed in inside its computer (claude-code/…, agy/…) is reached through the
    // same provider extension the chat's pi loads; without it pi doesn't know the model
    const provider = String(model).split("/")[0];
    let viaApp = false;
    try {
      viaApp = loadCli().entries.some((e) => e.id === provider);
    } catch {}
    const ext = viaApp ? ["-e", join(ROOT, "house/pi-ext/cli-provider.ts")] : [];
    const args = [piCli, "-p", "--mode", "json", "--no-session", "--no-tools", "--no-extensions", ...ext, "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-mcp", "--model", model, "--thinking", thinking, prompt];
    const child = spawn(node, args, {
      cwd: homedir(),
      env: { ...process.env, PI_CODING_AGENT_DIR: piAgentDir, PI_SKIP_VERSION_CHECK: "1", PI_TELEMETRY: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("exit", (code) => {
      clearTimeout(t);
      let msg = null;
      for (const l of out.split("\n")) {
        try {
          const r = JSON.parse(l);
          if (r.type === "message_end" && r.message?.role === "assistant") {
            msg = r.message;
            if (msg.usage && wallet) recordOther(wallet, { what, provider: msg.provider || model.split("/")[0], model: msg.model || model.split("/").slice(1).join("/"), usage: msg.usage });
          }
        } catch {}
      }
      const text = (msg?.content || []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
      const secs = ((Date.now() - t0) / 1000).toFixed(1);
      if (!msg || msg.stopReason === "error" || !text) {
        const e = new Error(msg?.errorMessage || err.slice(-400) || `pi exited ${code} with no answer`);
        consoleLine(`${what || "a small call"}: failed after ${secs} s (${e.message.slice(0, 120)})`);
        return reject(e);
      }
      consoleLine(`${what || "a small call"}: “${text.replace(/\s+/g, " ").slice(0, 160)}${text.length > 160 ? "…" : ""}” (${secs} s)`);
      resolve({ text, usage: msg.usage, cost: msg.usage?.cost?.total || 0 });
    });
  });
}

// The first {...} in a model's answer, read as JSON (models wrap it in fences or words).
export function jsonIn(text) {
  const s = String(text);
  const a = s.indexOf("{");
  const b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
}
