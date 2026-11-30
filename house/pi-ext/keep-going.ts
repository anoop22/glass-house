// pi extension loaded by the house inside its computer: keep_going, so a job longer than one run carries on
// (29 Nov, Anoop: "we should give it tools to prompt itself so that it can keep going when it wants to do
// something"). Its run ends when it replies; with this it names what comes next, and the house starts it
// again with that when the run ends (house/keep-going.mjs), each run starting small, so a long job stays fast.
import { Type } from "typebox";

const URL_ = process.env.GLASS_HOUSE_URL || "";

export default function (pi: any) {
  pi.registerTool({
    name: "keep_going",
    label: "Keep going",
    description:
      "Your run ends when you reply, and nothing you say you'll do happens after that. When a job is longer than one run (reading a hundred posts, a long build, many files), do a good part of it, then call this with what comes next and end your turn with a short line on where you are: the house starts you again with your words, the last exchanges and your thinking in front of you. Not for waiting on Anoop: when you need his answer or his go, ask him and stop.",
    parameters: Type.Object({
      next: Type.String({ description: "what you will do next and where you are in it, enough to pick it up from: what is done, what is left, where the work is" }),
    }),
    async execute(_id: string, p: any) {
      if (!URL_) throw new Error("The house is not reachable from here.");
      const r = await fetch(`${URL_}/api/keep-going`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ next: p.next || "" }), signal: AbortSignal.timeout(30000) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      return { content: [{ type: "text", text: j.text }], details: { next: p.next } };
    },
  });
}
