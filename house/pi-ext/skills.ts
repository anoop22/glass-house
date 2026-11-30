// pi extension loaded by the house inside its computer: which of the skills in Me/how-to/ it is
// given (GT-5). Before every run the list is built again from the folder, keeping only skills it
// wrote itself and skills Anoop said yes to for their present content (../skills-gate.mjs). Any
// other skill (one it downloaded, or one changed since his yes) is left out and waits as a card
// saying where it came from and what it does. A new skill or a yes shows from the next run.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { raiseHeld, skillStates } from "../skills-gate.mjs";

const ME = process.env.GLASS_HOUSE_ME as string;
const SKILLS = process.env.GLASS_HOUSE_SKILLS || join(ME, "how-to");
const WAITING = process.env.GLASS_HOUSE_WAITING || join(process.env.GLASS_HOUSE_WORK || "", "Waiting");

export default function (pi: any) {
  if (!ME) return;
  pi.on("before_agent_start", (event: any) => {
    const states = skillStates(SKILLS);
    // the first time: the skills it had already written are its own (they say so; from now on
    // only writeSkill adds to .mine.json)
    const mineFile = join(SKILLS, ".mine.json");
    if (!existsSync(mineFile) && existsSync(SKILLS)) {
      const mine: any = {};
      for (const s of states) if (s.status === "mine") mine[s.name] = { at: new Date().toISOString(), before: "the skill gate" };
      writeFileSync(mineFile, JSON.stringify(mine, null, 2) + "\n");
    }
    const allowed = new Set(states.filter((s) => s.status !== "held").map((s) => s.dir));
    const loaded = existsSync(SKILLS) ? loadSkillsFromDir({ dir: SKILLS, source: "path" }).skills : [];
    const opts = event.systemPromptOptions;
    opts.skills.splice(0, opts.skills.length, ...loaded.filter((k: any) => allowed.has(k.baseDir)));
    raiseHeld(SKILLS, WAITING);
  });
}
