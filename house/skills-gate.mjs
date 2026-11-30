// Downloaded skills wait (DREAM 11, decided 22 Nov): a skill in Me/how-to/ that it did not write
// itself is not loaded until Anoop says yes on a card that says where it came from and what it
// does. A skill is code it will run, so the yes is for exactly the content he was shown: if the
// folder changes after his yes, it waits again. Skills it writes itself (memory.mjs writeSkill)
// are only logged, never held.
//
//   Me/how-to/.mine.json      the skills it wrote itself, by name (written by writeSkill)
//   Me/how-to/.approved.json  the skills he said yes to, by name, with the content's fingerprint
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { listWaiting, makeWaiting } from "./waiting.mjs";

const readJson = (f, d) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return d;
  }
};
const mineFile = (dir) => join(dir, ".mine.json");
const approvedFile = (dir) => join(dir, ".approved.json");

function filesIn(d) {
  const out = [];
  for (const n of readdirSync(d).sort()) {
    if (n.startsWith(".")) continue;
    const p = join(d, n);
    const st = statSync(p);
    if (st.isDirectory()) out.push(...filesIn(p));
    else if (st.isFile()) out.push(p);
  }
  return out;
}

// A fingerprint of everything in a skill's folder (names and bytes).
export function skillHash(skillDir) {
  const h = createHash("sha256");
  for (const f of filesIn(skillDir)) h.update(relative(skillDir, f)).update("\0").update(readFileSync(f)).update("\0");
  return h.digest("hex");
}

const front = (text) => {
  const m = /^---\n([\s\S]*?)\n---/.exec(text);
  const out = {};
  for (const l of (m?.[1] || "").split("\n")) {
    const k = /^([a-zA-Z_-]+):\s*(.*)$/.exec(l);
    if (k) out[k[1].toLowerCase()] = k[2].trim();
  }
  return out;
};

export function recordMine(dir, name) {
  const mine = readJson(mineFile(dir), {});
  mine[name] = { at: new Date().toISOString() };
  writeFileSync(mineFile(dir), JSON.stringify(mine, null, 2) + "\n");
}

export function approve(dir, name, hash) {
  const ok = readJson(approvedFile(dir), {});
  ok[name] = { hash, at: new Date().toISOString() };
  writeFileSync(approvedFile(dir), JSON.stringify(ok, null, 2) + "\n");
}

// Every skill folder in Me/how-to (each holding a SKILL.md), with whether it may be loaded.
export function skillStates(dir) {
  if (!dir || !existsSync(dir)) return [];
  const mine = readJson(mineFile(dir), null);
  const approved = readJson(approvedFile(dir), {});
  const out = [];
  for (const n of readdirSync(dir).sort()) {
    const d = join(dir, n);
    if (n.startsWith(".") || !statSync(d).isDirectory() || !existsSync(join(d, "SKILL.md"))) continue;
    const f = front(readFileSync(join(d, "SKILL.md"), "utf8"));
    const hash = skillHash(d);
    // before .mine.json existed, the skills it had written said so in their own source line
    const isMine = mine ? !!mine[n] : /^me,/.test(f.source || "");
    const status = isMine ? "mine" : approved[n]?.hash === hash ? "approved" : "held";
    out.push({ name: n, dir: d, hash, status, description: f.description || "", source: f.source || f.from || f.url || "", files: filesIn(d).map((p) => relative(d, p)) });
  }
  return out;
}

// What the card says: where it came from and what it does, in the skill's own words.
export function skillCardText(s) {
  return {
    title: `Use the skill "${s.name}"?`,
    detail:
      `${s.description || "It does not say what it does."}\n\n` +
      `Where it came from: ${s.source || "it does not say"}.\n` +
      `In Me/how-to/${s.name}: ${s.files.join(", ")}. A skill is instructions (and sometimes scripts) it will follow; it is not used until you say yes.`,
  };
}

// A card for each held skill, once per content (a no to that content is not asked again). Run by
// pi before every run and by the house when a run ends, so a skill fetched during a run is in
// front of him at once.
export function raiseHeld(skillsDir, waitingDir) {
  const asked = listWaiting(waitingDir).filter((w) => w.kind === "skill");
  const made = [];
  for (const s of skillStates(skillsDir).filter((x) => x.status === "held")) {
    if (asked.some((w) => w.about?.name === s.name && w.about?.hash === s.hash && (!w.answer || w.answer.value === "no"))) continue;
    made.push(makeWaiting(waitingDir, { kind: "skill", ...skillCardText(s), about: { name: s.name, hash: s.hash, source: s.source } }));
  }
  return made;
}
