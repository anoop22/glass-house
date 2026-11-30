// Which reasoning levels a model takes. The same rule as pi's getSupportedThinkingLevels
// (packages/ai/src/models.ts, pi 1.6.0): the sheet must offer the levels of a model before it is
// chosen, and pi's get_available_thinking_levels answers only for the current one.
export const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

export function levelsFor(model) {
  if (!model?.reasoning) return ["off"];
  return LEVELS.filter((level) => {
    const mapped = model.thinkingLevelMap?.[level];
    if (mapped === null) return false;
    if (level === "xhigh" || level === "max") return mapped !== undefined;
    return true;
  });
}

// "provider/id" as kept in house.json; an id may itself hold slashes (openrouter/z-ai/glm-5.3-flash)
export function splitModel(s) {
  const slash = s.indexOf("/");
  return { provider: s.slice(0, slash), id: s.slice(slash + 1) };
}
