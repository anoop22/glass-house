import { test } from "node:test";
import assert from "node:assert/strict";
import { levelsFor, splitModel } from "../house/models.mjs";

test("a model without reasoning has only off", () => {
  assert.deepEqual(levelsFor({ reasoning: false }), ["off"]);
});

test("a reasoning model has up to high, and xhigh/max only when mapped", () => {
  assert.deepEqual(levelsFor({ reasoning: true }), ["off", "minimal", "low", "medium", "high"]);
  assert.deepEqual(levelsFor({ reasoning: true, thinkingLevelMap: { xhigh: "max", minimal: null } }), ["off", "low", "medium", "high", "xhigh"]);
});

test("provider and id split at the first slash", () => {
  assert.deepEqual(splitModel("openrouter/z-ai/glm-5.3-flash"), { provider: "openrouter", id: "z-ai/glm-5.3-flash" });
});
