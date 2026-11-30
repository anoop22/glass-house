// pi extension loaded last by the house: with "on_demand" (Sessions/notes/fresh.json, 29 Nov, Anoop) the
// prompt holds one line and nothing it can bring in itself. pi's own coding-assistant prompt, its docs, its
// rules, his files, the team and the skills list all go; how it wakes and what it can bring in are read
// first in each message (house/context.mjs blockText), and its tools are found from codemode
// (house/pi-ext/codemode.ts). Last, so it sees what the other extensions added before every run.
//
// An index stays, as skills keep their names in view and their text on demand: the names of its tools and
// of what load_context can bring in (the carpenter knows what is in his bag, not every manual). Tried on a
// throwaway house without it, "Remember this" got "Got it" and nothing saved, and "which model for chores"
// was answered without loading "the models": it never looked for what it did not know was there
// (docs/evidence/stage-23/on-demand.md). describeTool(name) and load_context give the rest.
import { onDemandOn } from "../recall.mjs";
import { available } from "../context.mjs";

const SESSIONS = process.env.GLASS_HOUSE_SESSIONS || "";
const ME = process.env.GLASS_HOUSE_ME || "";
const WATCHES = process.env.GLASS_HOUSE_WATCHES || "";

// the run ends at a reply with no tool call: on 29 Nov it said "I'll continue the review" and stopped there
export const PREAMBLE =
  "You are Glass House, Anoop's AI worker, running in pi on a Mac of its own. Each message starts with how you wake and how to bring in what you need: read that first. Your run ends when you reply, so anything you say you will do happens only if you do it before replying, or call tools.keep_going with it.";

// the same every run while the tools and his files are the same, so the cache keeps it
export const preamble = (names: string[], loadable: string[] = []) =>
  [
    PREAMBLE,
    names.length && `Your tools, by name, each called from codemode as tools.<name> (describeTool(name) shows how): ${names.join(", ")}.`,
    loadable.length && `What tools.load_context({name}) brings in: ${loadable.join(", ")}.`,
  ]
    .filter(Boolean)
    .join("\n\n");

// "files" (the middle way, 29 Nov): pi's prompt and its tools as before, without his files, the team and the
// skills, which load_context brings in when a message needs them.
export default function (pi: any) {
  pi.on("before_agent_start", (event: any) => {
    const mode = onDemandOn(SESSIONS);
    if (!mode) return;
    const opts = event.systemPromptOptions;
    const names = [...(pi.getActiveTools?.() || [])].filter((n: string) => n !== "codemode").sort();
    if (mode === "all") opts.customPrompt = preamble(names, available({ me: ME, watches: WATCHES }));
    if (Array.isArray(opts.contextFiles)) opts.contextFiles.splice(0);
    if (Array.isArray(opts.skills)) opts.skills.splice(0);
  });
}
