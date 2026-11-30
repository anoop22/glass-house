// pi extension loaded by the house in place of builtin:codemode: pi's own codemode, presenting its tools as
// the fresh start says. With "on_demand" (Sessions/notes/fresh.json, 29 Nov, Anoop: "a carpenter ... comes to
// our home and he doesn't bring a tool list ... he would search a tool list") no tool is declared and none is
// listed: codemode alone is sent, and a script finds the rest with ALL_TOOLS, searchTools() and describeTool().
// With "on_demand": "files" its tools are declared as before.
// Every tool stays callable from scripts either way. Otherwise pi's own settings decide, as before.
import { createCodemodeExtension } from "@earendil-works/pi-coding-agent";
import { onDemandOn } from "../recall.mjs";

const SESSIONS = process.env.GLASS_HOUSE_SESSIONS || "";

// read each time codemode builds what the model sees (pi asks whenever the active tools change)
export const presenting = {
  get mode() {
    return onDemandOn(SESSIONS) === "all" ? "only" : undefined;
  },
  get inlineBudget() {
    return onDemandOn(SESSIONS) === "all" ? 0 : undefined;
  },
};

export default createCodemodeExtension(presenting as any);
