// The fresh start's "on_demand" (29 Nov, Anoop: a carpenter doesn't bring a tool list): the prompt holds one
// line and codemode alone, and its tools, his files, the team and the skills are found or loaded when needed
// (house/pi-ext/on-demand.ts, house/pi-ext/codemode.ts, house/context.mjs). The extensions are loaded as pi
// loads them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ON_DEMAND, ON_DEMAND_FILES, blockText, loadOne, ordered, specOf } from "../house/context.mjs";
import { onDemandOn } from "../house/recall.mjs";

const sessions = mkdtempSync(join(tmpdir(), "on-demand-"));
mkdirSync(join(sessions, "notes"));
process.env.GLASS_HOUSE_SESSIONS = sessions;
const fresh = (s) => writeFileSync(join(sessions, "notes", "fresh.json"), JSON.stringify(s));

const handlers = {};
const trim = await import("../house/pi-ext/on-demand.ts");
trim.default({ on: (name, fn) => (handlers[name] = fn), getActiveTools: () => ["show", "codemode", "remember", "send_to_anoop"] });
const { presenting, default: codemodeExt } = await import("../house/pi-ext/codemode.ts");

const runStart = () => {
  const event = { systemPromptOptions: { customPrompt: undefined, contextFiles: [{ path: "Me/soul.md", content: "I am Glass House." }, { path: "Team/(the team)", content: "# Your team" }], skills: [{ name: "make-pdf" }] } };
  handlers.before_agent_start(event);
  return event.systemPromptOptions;
};

test("on demand: one line of prompt, no files, team or skills in it; only with the switch, and only in empty mode", () => {
  fresh({ on: true, mode: "empty", on_demand: true });
  assert.equal(onDemandOn(sessions), "all");
  const o = runStart();
  // the names of its tools stay, not their manuals (29 Nov: without them "Remember this" saved nothing)
  assert.match(o.customPrompt, /^You are Glass House[\s\S]*: remember, send_to_anoop, show\.\n\nWhat tools\.load_context\(\{name\}\) brings in: [^\n]*the models, the team, the skills, the note/);
  assert.deepEqual(o.contextFiles, []);
  assert.deepEqual(o.skills, []);
  for (const off of [{ on: true, mode: "empty" }, { on: true, mode: "window", on_demand: true }, { on: false, on_demand: true }]) {
    fresh(off);
    const kept = runStart();
    assert.equal(kept.customPrompt, undefined, JSON.stringify(off));
    assert.equal(kept.contextFiles.length, 2);
    assert.equal(kept.skills.length, 1);
  }
});

test("the middle way (\"files\"): pi's prompt and its tools as before, without his files, the team or the skills", () => {
  fresh({ on: true, mode: "empty", on_demand: "files" });
  assert.equal(onDemandOn(sessions), "files");
  const o = runStart();
  assert.equal(o.customPrompt, undefined, "pi's own prompt, with its tools' rules");
  assert.deepEqual(o.contextFiles, []);
  assert.deepEqual(o.skills, []);
  assert.equal(presenting.mode, undefined, "tools declared as before");
  const block = blockText([], 2, "# How I wake", { onDemand: "files" });
  assert.ok(block.includes(ON_DEMAND_FILES));
  assert.doesNotMatch(block, /describeTool/);
  fresh({ on: true, mode: "empty", on_demand: "everything" });
  assert.equal(onDemandOn(sessions), false, "a word it does not know leaves it off");
});

test("on demand: codemode declares no other tool and lists none; off, pi's own settings decide", () => {
  let tool;
  codemodeExt({ registerTool: (t) => (tool = t), getSettings: () => ({}), getAllTools: () => [], appendEntry: () => {} });
  const t = (name) => ({ name, description: `${name} does a thing`, parameters: { type: "object", properties: { x: { type: "string" } } } });
  const loadout = { declared: [t("send_to_anoop"), t("show")], callable: [t("send_to_anoop"), t("show"), t("load_context")], getExposure: () => "direct", getNamespace: () => undefined, getPromptGuidelines: () => [] };
  fresh({ on: true, mode: "empty", on_demand: true });
  assert.equal(presenting.mode, "only");
  const on = tool.prepareLoadout(loadout);
  assert.deepEqual(on.hiddenDeclarations.sort(), ["send_to_anoop", "show"]);
  assert.doesNotMatch(on.descriptions.codemode, /### `(send_to_anoop|show|load_context)`/);
  assert.match(on.descriptions.codemode, /searchTools/);
  fresh({ on: true, mode: "empty" });
  assert.equal(presenting.mode, undefined);
  const off = tool.prepareLoadout(loadout);
  assert.deepEqual(off.hiddenDeclarations, []);
  assert.match(off.descriptions.send_to_anoop, /Codemode: `tools\.send_to_anoop\(args\)`/, "pi's default: declared, and told how scripts call it");
});

test("the team and the skills load by name; the first message says what is out of view and how to bring it in", async () => {
  const root = mkdtempSync(join(tmpdir(), "on-demand-load-"));
  const team = join(root, "Team");
  const skills = join(root, "how-to");
  mkdirSync(team);
  mkdirSync(join(skills, "make-pdf"), { recursive: true });
  mkdirSync(join(skills, "from-the-web"), { recursive: true });
  writeFileSync(join(team, "Codex.md"), "app: codex\nmodel: gpt-6.2-sol\n\nReviews code.");
  writeFileSync(join(skills, "make-pdf", "SKILL.md"), "---\nname: make-pdf\ndescription: Make a PDF from a report.\n---\n\nSteps.");
  writeFileSync(join(skills, "from-the-web", "SKILL.md"), "---\nname: from-the-web\ndescription: Downloaded, not yet allowed.\n---\n\nSteps.");
  writeFileSync(join(skills, ".mine.json"), JSON.stringify({ "make-pdf": { at: "2026-11-20" } }));
  assert.deepEqual(ordered(["the note", "the skills", "Me/soul.md", "the team"]).map((s) => s.name), ["Me/soul.md", "the skills", "the team", "the note"]);
  const t = await loadOne(specOf("the team"), { team });
  assert.equal(t.title, "Your team");
  assert.match(t.text, /## Codex \(Team\/Codex\.md\)[\s\S]*Reviews code\./);
  const k = await loadOne(specOf("the skills"), { skills });
  assert.match(k.text, /<name>make-pdf<\/name>[\s\S]*make-pdf\/SKILL\.md/);
  assert.doesNotMatch(k.text, /from-the-web/, "a skill he has not said yes to stays out, as in the prompt");
  assert.doesNotMatch(k.text, /read tool/, "read through codemode: no tool named");
  const block = blockText([], 4, "# How I wake", { onDemand: true });
  assert.ok(block.indexOf(ON_DEMAND) > block.indexOf("The 4 earlier messages"), "after the head line");
  assert.match(ON_DEMAND, /Me\/soul\.md[\s\S]*Me\/about-anoop\.md[\s\S]*first step[\s\S]*load_context\(\) with no name lists[\s\S]*describeTool[\s\S]*searchTools/);
  assert.doesNotMatch(blockText([], 4, "# How I wake"), /Out of view too/);
});
