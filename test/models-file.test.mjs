// Anoop's models file (house/models-file.mjs): reading his lines, the sheet writing one back, and
// a line that can't be used keeping the job's last good choice, said in words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, chosen, parse, resolve, seedText, setLine } from "../house/models-file.mjs";

const seed = seedText({ chat: "openrouter/z-ai/glm-5.3-flash", chatThinking: "high", screen: "openrouter/z-ai/glm-5.3-flash", nightly: "openrouter/z-ai/glm-5.3-flash" });
const offers = {
  pi: [{ provider: "openrouter", id: "z-ai/glm-5.3-flash", levels: ["low", "high", "max"] }, { provider: "openrouter", id: "deepseek/deepseek-v4.1-flash", levels: ["off", "low", "high", "max"] }],
  codex: ["gpt-6.2-sol", "gpt-6.2-astra"],
  agy: ["gemini-4-neon-medium", "gemini-4-neon-low"],
};

test("the seed reads back as one choice per job, with his notes", () => {
  const { choices, notes, problems } = parse(seed);
  assert.deepEqual(problems, []);
  assert.deepEqual(Object.keys(choices).sort(), ["agy", "chat", "chores", "claude-code", "codex", "nightly", "screen", "wake", "watch"]);
  assert.equal(choices.chat.thinking, "high");
  assert.equal(choices["claude-code"].model, "claude-sonnet-5-5");
  assert.ok(notes.some((n) => /Gemini 4 Neon/.test(n)));
});

test("lines it can't read are said plainly, with the line number", () => {
  const { problems } = parse("chat openrouter/x\nwriter: foo\nchat: openrouter/x, loud\nscreen:\ncodex: gpt 6");
  assert.equal(problems.length, 5);
  assert.match(problems[0].why, /line 1/);
  assert.match(problems[1].why, /job I don't know, "writer"/);
  assert.match(problems[2].why, /"loud" is not a reasoning level/);
  assert.match(problems[3].why, /no model/);
  assert.match(problems[4].why, /can't read line 5/);
});

test("a model the provider doesn't offer is refused, by its own list", () => {
  assert.equal(check("chat", { model: "openrouter/z-ai/glm-5.3-flash" }, offers), null);
  assert.match(check("chat", { model: "openrouter/old/model" }, offers), /doesn't offer "old\/model"/);
  assert.match(check("codex", { model: "gpt-reserve" }, offers), /Codex doesn't offer "gpt-reserve"/);
  assert.match(check("agy", { model: "gemini-9" }, offers), /Antigravity doesn't offer/);
  assert.match(check("chat", { model: "openrouter/deepseek/deepseek-v4.1-flash", thinking: "medium" }, offers), /doesn't take the reasoning level "medium"; it takes off, low, high, max/);
  assert.equal(check("claude-code", { model: "claude-haiku-5-5" }, offers), null);
  assert.match(check("claude-code", { model: "gpt-6.2-sol" }, offers), /not a Claude model/);
});

test("the sheet's choice replaces the chat line and keeps every other line and note", () => {
  const out = setLine(seed, "chat", { model: "openrouter/deepseek/deepseek-v4.1-flash", thinking: "low" });
  assert.match(out, /^chat: openrouter\/deepseek\/deepseek-v4.1-flash, low$/m);
  assert.equal(out.split("\n").length, seed.split("\n").length);
  assert.equal(out.replace(/^chat:.*$/m, ""), seed.replace(/^chat:.*$/m, ""));
  assert.match(setLine("# only notes", "chat", { model: "a/b" }), /^chat: a\/b$/m);
});

test("a bad line keeps that job's last good choice; the others take the new lines", () => {
  const d = mkdtempSync(join(tmpdir(), "gh-models-"));
  const file = join(d, "models.txt");
  const resolvedFile = join(d, "models.resolved.json");
  writeFileSync(file, seed);
  const first = resolve({ file, resolvedFile, offers });
  assert.deepEqual(first.problems, []);
  writeFileSync(file, seed.replace("codex: gpt-6.2-sol", "codex: gpt-reserve").replace("nightly: openrouter/z-ai/glm-5.3-flash", "nightly: openrouter/deepseek/deepseek-v4.1-flash"));
  const second = resolve({ file, resolvedFile, offers });
  assert.equal(second.jobs.codex.model, "gpt-6.2-sol");
  assert.equal(second.jobs.nightly.model, "openrouter/deepseek/deepseek-v4.1-flash");
  assert.equal(second.problems.length, 1);
  assert.match(second.problems[0], /Codex doesn't offer "gpt-reserve".*Keeping gpt-6.2-sol for codex\./);
  assert.equal(chosen(resolvedFile, "nightly").model, "openrouter/deepseek/deepseek-v4.1-flash");
  assert.deepEqual(JSON.parse(readFileSync(resolvedFile, "utf8")).jobs.chat, { model: "openrouter/z-ai/glm-5.3-flash", thinking: "high" });
});

test("a judge line in the models file is ignored and said: the judge's model is set on the Mac", () => {
  const { choices, problems } = parse("chat: openrouter/z-ai/glm-5.3-flash\njudge: openrouter/some/weak-model\n");
  assert.equal(choices.judge, undefined);
  assert.equal(problems.length, 1);
  assert.match(problems[0].why, /set on your Mac, in ~\/Glass House\/judge\.txt.*ignored/);
});

test("a job on a model priced at nothing is marked free, so the nightly pass is counted and not refused", () => {
  // 29 Nov: on Inkling the nightly pass was refused two nights running, for want of a "mac-studio" allowance
  const dir = mkdtempSync(join(tmpdir(), "models-free-"));
  const file = join(dir, "models.txt");
  const resolvedFile = join(dir, "models.resolved.json");
  writeFileSync(file, "chat: openrouter/z-ai/glm-5.3-flash\nnightly: mac-studio/inkling-2-mini\n");
  const offers = {
    pi: [
      { provider: "openrouter", id: "z-ai/glm-5.3-flash", cost: { input: 0.1, output: 0.4 } },
      { provider: "mac-studio", id: "inkling-2-mini", cost: { input: 0, output: 0 } },
    ],
  };
  const r = resolve({ file, resolvedFile, offers });
  assert.equal(r.jobs.nightly.free, true);
  assert.equal(r.jobs.chat.free, undefined);
  assert.equal(chosen(resolvedFile, "nightly").free, true);
  writeFileSync(file, "chat: openrouter/z-ai/glm-5.3-flash\nnightly: openrouter/z-ai/glm-5.3-flash\n");
  assert.equal(resolve({ file, resolvedFile, offers }).jobs.nightly.free, undefined, "moved to a priced model: no longer free");
});
