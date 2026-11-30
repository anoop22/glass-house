import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approve, recordMine, skillStates } from "../house/skills-gate.mjs";

const skill = (dir, name, extra = "") => {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: does ${name}\n${extra}---\n\nbody\n`);
};
const status = (dir) => Object.fromEntries(skillStates(dir).map((s) => [s.name, s.status]));

test("its own skills load; a downloaded one is held until approved for that content", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-skills-"));
  skill(dir, "mine-one", "source: me, 2026-11-23\n");
  recordMine(dir, "mine-one");
  skill(dir, "from-web", "source: https://example.com/x\n");
  // claiming "source: me" does not make a skill its own once .mine.json exists
  skill(dir, "claims-mine", "source: me, 2026-11-23\n");
  assert.deepEqual(status(dir), { "claims-mine": "held", "from-web": "held", "mine-one": "mine" });
  const s = skillStates(dir).find((x) => x.name === "from-web");
  approve(dir, "from-web", s.hash);
  assert.equal(status(dir)["from-web"], "approved");
  // changed after the yes: held again
  writeFileSync(join(dir, "from-web", "run.sh"), "echo changed\n");
  assert.equal(status(dir)["from-web"], "held");
});
