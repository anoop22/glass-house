// Its soul changes only with Anoop's yes (MM-7, DREAM 6). The nightly dream may propose a change
// (dream.mjs): the whole new soul.md, with what changes and why. It is written down in
// Me/soul-proposal.md and waits as a card. Only his yes to that card (taken only from his pages)
// writes soul.md, with exactly the text he was shown, and only if soul.md is still what it was when
// proposed; the old soul is kept in Me/soul-history/ first. Nothing else ever writes soul.md.
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendDiary, CAPS } from "./memory.mjs";
import { makeWaiting } from "./waiting.mjs";

const sha = (s) => createHash("sha256").update(s).digest("hex");
const read = (f) => (existsSync(f) ? readFileSync(f, "utf8") : "");

export function proposeSoul({ me, waiting, diary, change, why, text, day }) {
  const soulFile = join(me, "soul.md");
  const proposalFile = join(me, "soul-proposal.md");
  const now = read(soulFile);
  if (!String(text || "").trim()) throw new Error("no new soul text was given, so there is nothing exact to say yes to");
  const next = String(text).trim() + "\n";
  if (next.length > (CAPS["soul.md"]?.max || 3000)) throw new Error(`the proposed soul is ${next.length} characters, over its cap`);
  if (next === now) throw new Error("the proposed soul is the same as the present one");
  if (!existsSync(proposalFile))
    writeFileSync(proposalFile, "# Soul proposals\n\nChanges to soul.md that I proposed in my dreams. soul.md changes only with Anoop's yes; until then it stays as it is.\n");
  appendFileSync(proposalFile, `\n## ${day}\n\n${change}\n\nWhy: ${why}\n\nThe whole soul.md it would become:\n\n\`\`\`\n${next}\`\`\`\n\nWaiting for Anoop's yes. soul.md is unchanged.\n`);
  const item = makeWaiting(waiting, {
    kind: "soul",
    title: "Change my soul?",
    detail: `${change}\n\nWhy: ${why}\n\nIt would become:\n\n${next}`,
    choices: [
      { label: "Yes, change it", value: "yes" },
      { label: "No", value: "no" },
    ],
    about: { day, before: sha(now), text: next, sha256: sha(next) },
  });
  if (diary) appendDiary(diary, `dream: proposed a change to my soul (Me/soul-proposal.md, Waiting/${item.id}.json); it waits for Anoop's yes`);
  return item;
}

// His answer to a soul card. Returns words for pi on what happened.
export function answeredSoul({ me, diary }, item) {
  const soulFile = join(me, "soul.md");
  const proposalFile = join(me, "soul-proposal.md");
  const stamp = item.answer.at.slice(0, 10);
  if (item.answer.value !== "yes") {
    appendFileSync(proposalFile, `\n${stamp}: Anoop said no to the proposal of ${item.about.day}. soul.md is unchanged.\n`);
    return "Anoop said no to the soul change; soul.md is unchanged";
  }
  const now = read(soulFile);
  const text = item.about.text;
  if (sha(text) !== item.about.sha256) return "not applied: the proposed text was altered after he saw it";
  if (sha(now) !== item.about.before) {
    appendFileSync(proposalFile, `\n${stamp}: Anoop said yes to the proposal of ${item.about.day}, but soul.md had changed since; not applied.\n`);
    return "Anoop said yes to the soul change, but soul.md had changed since it was proposed, so it was not applied";
  }
  const hist = join(me, "soul-history");
  mkdirSync(hist, { recursive: true });
  const kept = join(hist, `soul-until-${item.answer.at.replace(/[:.]/g, "-")}.md`);
  if (existsSync(soulFile)) copyFileSync(soulFile, kept);
  writeFileSync(soulFile, text);
  appendFileSync(proposalFile, `\n${stamp}: Anoop said yes to the proposal of ${item.about.day}. soul.md changed; the old one is ${kept.slice(me.length + 1)}.\n`);
  if (diary) appendDiary(diary, `my soul changed with Anoop's yes (the old one is in Me/soul-history/)`);
  return "Anoop said yes; soul.md is changed from your next run, and the old one is in Me/soul-history/";
}
