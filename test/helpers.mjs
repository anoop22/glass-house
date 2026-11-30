// Recorded evidence from Stage 0 (real pi 1.6.0 runs), used so the tests need no model and no network.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SESSIONS = join(ROOT, "spikes/sessions");
// The Stage 0 recordings hold the author's own machine context, so they are not in the public copy;
// the tests that replay them skip without them.
export const RECORDED = existsSync(join(ROOT, "spikes/logs")) && existsSync(SESSIONS);
export const NEEDS_RECORDING = !RECORDED && "needs the private Stage 0 recordings (spikes/)";
export const STREAM_SESSION = join(SESSIONS, "2026-11-22T22-24-03-395Z_01a2055b-f942-73b2-9317-0509b383c0da.jsonl");
export const CODEMODE_SESSION = join(SESSIONS, "2026-11-22T22-25-17-108Z_01a2055d-1934-7397-a4b5-a8ab47909136.jsonl");
export const TOKENS_SESSION = join(SESSIONS, "2026-11-22T22-26-34-127Z_01a2055e-460e-7192-9789-bef0613526df.jsonl");

// pi's own records from a spike log: everything pi wrote on stdout except command responses
export function piEvents(log) {
  if (!RECORDED) return [];
  return readFileSync(join(ROOT, "spikes/logs", log), "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .filter((l) => l.dir === "out" && l.rec.type !== "response")
    .map((l) => l.rec);
}
