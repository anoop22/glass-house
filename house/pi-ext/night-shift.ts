// pi extension loaded by the house inside its computer: night_shift, so Glass House can set up the long jobs
// Anoop wants done once a night from what he says (29 Nov, Anoop: "we can give the agent an ability to create
// scheduled tasks, which I can share in natural language, and then it could create them, and then they would
// fire every day"). The house keeps them in his Me/night-shift.md and runs them (house/night-shift.mjs).
import { Type } from "typebox";

const URL_ = process.env.GLASS_HOUSE_URL || "";

export default function (pi: any) {
  pi.registerTool({
    name: "night_shift",
    label: "Night shift",
    description:
      "The night shift: long jobs done once a night while the Mac is idle, each a deep research run of its own whose report (a readable PDF, rich in figures) is in his Mail by morning. When Anoop asks for something to be done every night, every day or on some days while he sleeps (\"every day find one in-depth YouTube video, go through it and make me a PDF report with takeaways\"), add it: the task in his own words, complete enough to do with nothing else in front of you on the night, with what the report should give him. Not a watch: a watch looks at an account every few hours and tells him what is new. list shows the tasks and the shift's hours; change and remove take the task's name. Setting it up is the whole job now: the house runs it at night (do it now as well only if he asks for that too). Tell him what you set up, when it runs and where the report will be.",
    parameters: Type.Object({
      action: Type.Union([Type.Literal("add"), Type.Literal("change"), Type.Literal("remove"), Type.Literal("list")]),
      name: Type.Optional(Type.String({ description: "a short name for the task, e.g. \"YouTube deep dive\"" })),
      task: Type.Optional(Type.String({ description: "what to do and what the report should give him, in his words, complete" })),
      every: Type.Optional(Type.String({ description: "night (the default), weekdays, weekends, or days such as \"monday, thursday\"" })),
      minutes: Type.Optional(Type.Union([Type.Literal(15), Type.Literal(30), Type.Literal(60)], { description: "its time each night; 30 if he doesn't say" })),
      on: Type.Optional(Type.Boolean({ description: "false to pause it, true to start it again" })),
    }),
    async execute(_id: string, p: any) {
      if (!URL_) throw new Error("The house is not reachable from here.");
      const r = await fetch(`${URL_}/api/night-shift`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p), signal: AbortSignal.timeout(30000) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      return { content: [{ type: "text", text: j.text }], details: { action: p.action, name: p.name || null } };
    },
  });
}
