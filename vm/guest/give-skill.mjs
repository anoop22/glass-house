// A skill Anoop gives his house himself (one of the seeds in vm/guest/Me/how-to/, put in by the
// setup or by hand from the Mac). It is not downloaded, so it does not wait as a card (GT-5): it is
// recorded in Me/how-to/.approved.json as approved by him, for exactly this content (its
// fingerprint), with `by` saying it was given rather than tapped. If the folder ever changes, the
// fingerprint no longer matches and it waits for his yes like any other skill.
//   node give-skill.mjs <seed skill folder> <Me/how-to folder> <house folder>   (copies it unless there)
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

const [seed, howTo, house] = process.argv.slice(2);
if (!seed || !howTo || !house) throw new Error("usage: give-skill.mjs <seed skill folder> <Me/how-to folder> <house folder>");
const { skillHash } = await import(join(house, "house/skills-gate.mjs"));
const name = basename(seed);
const dest = join(howTo, name);
// never written over once there: his copy inside may have been changed on purpose
if (!existsSync(dest)) cpSync(seed, dest, { recursive: true });
const file = join(howTo, ".approved.json");
let ok = {};
try {
  ok = JSON.parse(readFileSync(file, "utf8"));
} catch {}
const hash = skillHash(dest);
const seedHash = skillHash(seed);
// approved only for the content he gave: the seed's own bytes
if (hash === seedHash && ok[name]?.hash !== hash) {
  ok[name] = { hash, at: new Date().toISOString(), by: "Anoop: given to the house directly, not downloaded" };
  writeFileSync(file, JSON.stringify(ok, null, 2) + "\n");
  console.log(`${name}: given, approved for this content (${hash.slice(0, 12)})`);
} else console.log(`${name}: ${hash === seedHash ? "already approved" : "differs from the seed: left to his yes"}`);
