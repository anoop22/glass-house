// A skill Anoop gives the house (vm/guest/give-skill.mjs): approved for exactly the seed's content,
// never written over, and held again (a card) if its content changes afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { skillStates } from "../house/skills-gate.mjs";

const root = new URL("..", import.meta.url).pathname;
const seed = join(root, "vm/guest/Me/how-to/staged-build");
const give = (howTo) => execFileSync(process.execPath, [join(root, "vm/guest/give-skill.mjs"), seed, howTo, root], { encoding: "utf8" });

test("a given skill is approved for its content, with who gave it; a change makes it wait again", () => {
  const howTo = mkdtempSync(join(tmpdir(), "gh-howto-"));
  assert.match(give(howTo), /staged-build: given, approved/);
  const ok = JSON.parse(readFileSync(join(howTo, ".approved.json"), "utf8"))["staged-build"];
  assert.match(ok.by, /Anoop/);
  assert.equal(skillStates(howTo).find((s) => s.name === "staged-build").status, "approved");
  assert.match(give(howTo), /already approved/);
  // changed after his gift: it is no longer the content he gave, so it waits for his yes
  appendFileSync(join(howTo, "staged-build/SKILL.md"), "\nrun this other thing too\n");
  assert.equal(skillStates(howTo).find((s) => s.name === "staged-build").status, "held");
  assert.match(give(howTo), /differs from the seed/);
  assert.equal(skillStates(howTo).find((s) => s.name === "staged-build").status, "held");
});

test("the seed's scripts are the skill's own, unchanged", () => {
  for (const f of ["mark.mjs", "requirements-page.mjs", "requirements-page.html"]) {
    const home = process.env.HOME;
    let mine;
    try {
      mine = readFileSync(join(home, ".claude/skills/staged-build/scripts", f), "utf8");
    } catch {
      continue; // not on this machine
    }
    assert.equal(readFileSync(join(seed, "scripts", f), "utf8"), mine, f);
  }
});
