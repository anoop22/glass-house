// Music and narration as house tools (Stage 16). Nothing inside its computer makes sound, so pi's
// make_music and narrate tools write a request here, one JSON file each in the house's data folder
// (makes/<id>.json). The keeper on the Mac asks the house for the waiting ones (it reaches in; the
// computer never reaches out), makes each with the Mac's own service (ACE-Step 1.5 for music, the
// house's voice for speech), sends the file across the wall into its Inbox and says it is done.
// The tool waits for that and for the file to land, then hands pi the path.
//
// A request: {id, kind: "music"|"speech", asked, name, file, state: "waiting"|"making"|"done"|
// "failed", note, plan, step, ...the ask (description and seconds, or text and voice)}.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

const safe = (s) =>
  String(s || "")
    .replace(/[^A-Za-z0-9 _.-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60);

export function newMake(dir, ask) {
  mkdirSync(dir, { recursive: true });
  const id = `${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;
  const ext = ask.kind === "music" ? "mp3" : "wav";
  // a name no other file in the Inbox has, so the wall never renames it on the way in
  const file = `${safe(ask.name) || (ask.kind === "music" ? "music" : "narration")} (${id.slice(-6)}).${ext}`;
  const m = { id, asked: new Date().toISOString(), state: "waiting", note: "waiting for the Mac", file, ...ask };
  writeMake(dir, m);
  return m;
}

export function writeMake(dir, m) {
  const f = join(dir, `${m.id}.json`);
  writeFileSync(f + ".tmp", JSON.stringify(m, null, 2));
  renameSync(f + ".tmp", f);
}

export function readMake(dir, id) {
  try {
    return JSON.parse(readFileSync(join(dir, `${String(id).replace(/[^a-z0-9-]/g, "")}.json`), "utf8"));
  } catch {
    return null;
  }
}

export function makes(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .map((n) => readMake(dir, n.slice(0, -5)))
    .filter(Boolean)
    .sort((a, b) => a.asked.localeCompare(b.asked));
}

// What the keeper may change: how it is going, and the result.
const FROM_MAC = ["state", "note", "seconds", "loudness", "heard", "log", "took", "error", "started", "ended", "model"];
export function updateMake(dir, id, change) {
  const m = readMake(dir, id);
  if (!m) return null;
  for (const k of FROM_MAC) if (change[k] !== undefined) m[k] = change[k];
  writeMake(dir, m);
  return m;
}

// The files the house is waiting for: their landing in the Inbox is an answer to pi's tool, not
// something new to wake it for.
export const expected = (dir) => new Set(makes(dir).filter((m) => m.state !== "failed").map((m) => m.file));
