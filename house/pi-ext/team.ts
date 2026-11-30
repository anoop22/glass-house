// pi extension loaded by the house inside its computer: the team (Stage 16).
//
//  - Team/ on its Desktop is given to pi before every run (house/team.mjs), so it plans with the
//    members as the files say now.
//  - plan: for a request that needs more than one member, pi writes Projects/<name>/plan.md and the
//    chat shows it as a card (page/plan.js); the run ends there, and Anoop's go or change comes back
//    as his next message. The file is the truth (house/plans.mjs).
//  - plan_step: pi marks a step it did itself, or the plan as delivered.
//  - make_music and narrate: music and speech made on the Mac (house/makes.mjs; the keeper's
//    vm/makes.mjs), the file landing in its Inbox. Free: both run locally on the Mac.
//
// Steps run side by side because pi runs the tool calls of one turn at the same time; the one-writer
// lock (house/specialists.mjs) still holds per folder.
import { Type } from "typebox";
import { appendFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve } from "node:path";
import { memberNamed, readTeam, teamContext } from "../team.mjs";
import { markStep, planProblems, readPlan, slug, waves, writePlan } from "../plans.mjs";
import { newMake, readMake, writeMake } from "../makes.mjs";

const WORK = process.env.GLASS_HOUSE_WORK || process.cwd();
const DATA = process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House");
const TEAM = process.env.GLASS_HOUSE_TEAM || join(WORK, "Team");
const MAKES = process.env.GLASS_HOUSE_MAKES || join(DATA, "makes");
const INBOX = process.env.GLASS_HOUSE_INBOX || join(homedir(), "Desktop/Inbox");
const WALLET = process.env.GLASS_HOUSE_WALLET || join(WORK, "Wallet");
const PROJECTS = join(WORK, "Projects");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const where = (p: string) => resolve(WORK, String(p).replace(/^~(?=\/|$)/, homedir()));
export const planRel = (p: string) => relative(WORK, where(p));

const STEP = Type.Object({
  n: Type.Number({ description: "the step's number, from 1" }),
  title: Type.String({ description: "a few words: Script, Pictures, Narration, Music, Assembly, Review" }),
  who: Type.String({ description: "the member's name, as its file in Team/ is named (Claude Code, Codex, agy, Research, Music, Narration), or \"pi\" for a step you do yourself" }),
  model: Type.Optional(Type.String({ description: "only to go against the member's own model" })),
  folder: Type.String({ description: "the folder it works in, under Projects/<name>/ (one folder per step that writes, so steps can run side by side)" }),
  takes_in: Type.String({ description: "what it is given: the request, or which step's files" }),
  hands_on: Type.String({ description: "what it makes and passes on" }),
  after: Type.Array(Type.Number(), { description: "the steps it waits for; [] when it can start at once" }),
  estimate: Type.String({ description: 'roughly what it spends: "40k tokens", or "free" for Music and Narration and your own shell' }),
  task: Type.String({ description: "the whole task as you will give it to the member" }),
});

export default function (pi: any) {
  pi.on("before_agent_start", (event: any) => {
    const content = teamContext(TEAM);
    const files = event.systemPromptOptions?.contextFiles;
    if (content && Array.isArray(files)) files.push({ path: join(TEAM, "(the team)"), content });
  });

  const ctxOf = () => ({ work: WORK, wallet: WALLET });
  const teamWithPi = () => [...readTeam(TEAM), { name: "pi", app: "pi", plan: "yours", model: "your own model" }];

  pi.registerTool({
    name: "plan",
    label: "Plan",
    description:
      "Before work that needs more than one member of your team, write the plan and show it to Anoop as a card; then stop and wait for his go. " +
      "Each step names who does it (a member from Team/, or pi for your own shell), its model only when it goes against the member's, its own folder, what it takes in and hands on, which steps it waits for, a rough estimate, and the whole task. " +
      "Steps that don't wait for each other run at the same time, so give each writing step its own folder. Put a review step by the reviewer member (Codex, unless his notes say otherwise) before anything reaches him. " +
      "The plan is a plain file, Projects/<name>/plan.md; he may change a member or a model on the card (that changes the file), or say go. On his go, read the file again and follow it: call hand_over (member, plan, step), make_music and narrate with the plan and step, and plan_step for steps you do yourself. Calling plan again with the same name replaces the plan.",
    parameters: Type.Object({
      name: Type.String({ description: "a short name for the project folder, e.g. tides-video" }),
      title: Type.String({ description: "what it makes, in his words" }),
      asked: Type.String({ description: "his request, as he said it" }),
      steps: Type.Array(STEP),
    }),
    async execute(_id: string, p: any) {
      const dir = join(PROJECTS, slug(p.name));
      const file = join(dir, "plan.md");
      const old = existsSync(file) ? readPlan(file) : null;
      const plan = {
        title: p.title,
        asked: p.asked,
        status: "waiting for your go",
        made: "",
        go: "",
        notes: "",
        steps: (p.steps || []).map((s: any) => {
          const before = old?.steps.find((o: any) => o.n === s.n && o.title === s.title);
          return { n: s.n, title: s.title, who: s.who, model: s.model || "", folder: s.folder, takesIn: s.takes_in, handsOn: s.hands_on, after: s.after || [], estimate: s.estimate, state: before?.state === "done" ? "done" : "waiting", spent: before?.state === "done" ? before.spent : "", task: s.task };
        }),
      };
      const problems = planProblems(plan, teamWithPi());
      if (problems.length) throw new Error(`The plan was not shown. Fix these and call plan again:\n- ${problems.join("\n- ")}`);
      // each step's folder is made now, so a member can start in it
      for (const s of plan.steps) if (s.folder) mkdirSync(where(s.folder), { recursive: true });
      writePlan(file, plan);
      const rel = relative(WORK, file);
      const order = waves(plan).waves.map((w: number[]) => (w.length > 1 ? `${w.join(" and ")} side by side` : `${w[0]}`)).join(", then ");
      return {
        content: [{ type: "text", text: `Shown to Anoop as a plan card (${rel}). Order: ${order}. Stop now: his go or his changes come back as his next message; read the file again then, because a change he makes on the card is written into it.` }],
        details: { plan: { file: rel } },
        terminate: true,
      };
    },
  });

  pi.registerTool({
    name: "plan_step",
    label: "Plan step",
    description: "Mark a step of a plan you did yourself (running, done, failed), with a short note, or set the whole plan's status (done once the finished piece has reached him, or stopped). Steps handed to members are marked by the house.",
    parameters: Type.Object({
      plan: Type.String({ description: "the plan file, e.g. Projects/tides-video/plan.md" }),
      step: Type.Optional(Type.Number()),
      state: Type.Optional(Type.Union(["running", "done", "failed"].map((s) => Type.Literal(s)))),
      status: Type.Optional(Type.Union(["going", "done", "stopped"].map((s) => Type.Literal(s)))),
      note: Type.Optional(Type.String()),
    }),
    async execute(_id: string, p: any) {
      const rel = planRel(p.plan);
      if (!existsSync(where(rel))) throw new Error(`There is no plan ${p.plan}.`);
      if (p.step != null) markStep(ctxOf(), rel, p.step, p.state || null, p.note || "");
      if (p.status) {
        const f = where(rel);
        const plan = readPlan(f);
        plan.status = p.status;
        // closing the plan closes pi's own steps still open, with its note (members' steps are the house's to mark)
        if (p.status === "done") for (const s of plan.steps) if (s.who.toLowerCase() === "pi" && s.state !== "done") Object.assign(s, { state: "done", spent: [s.spent, p.note].filter(Boolean).join("; ") });
        writePlan(f, plan);
      }
      return { content: [{ type: "text", text: `Marked in ${rel}.` }], details: { planStep: { file: rel, step: p.step ?? null } } };
    },
  });

  // ------------------------------------------------------------ music and speech, made on the Mac
  async function made(kind: "music" | "speech", ask: any, p: any, signal: any, onUpdate: any) {
    const rel = p.plan ? planRel(p.plan) : null;
    if (rel && !existsSync(where(rel))) throw new Error(`There is no plan ${p.plan}.`);
    const member = kind === "music" ? memberNamed(TEAM, "Music") : memberNamed(TEAM, "Narration");
    const m = newMake(MAKES, { kind, name: p.name, plan: rel, step: p.step ?? null, ...ask });
    if (rel && p.step != null) markStep(ctxOf(), rel, p.step, "running");
    const limit = Date.now() + (kind === "music" ? 25 : 12) * 60000;
    let last = "";
    let now: any = m;
    try {
      while (true) {
        if (signal?.aborted) throw new Error("Stopped.");
        now = readMake(MAKES, m.id) || now;
        if (now.note !== last) {
          last = now.note;
          onUpdate?.({ content: [{ type: "text", text: now.note }], details: { make: now } });
        }
        if (now.state === "failed") throw new Error(`The Mac could not make it: ${now.error || now.note}`);
        if (now.state === "done" && existsSync(join(INBOX, now.file))) break;
        if (Date.now() > limit) throw new Error(`Nothing came back from the Mac in time (last: ${now.note}). Is the keeper running there?`);
        await sleep(1000);
      }
    } catch (e: any) {
      // the keeper skips a request no longer wanted
      if (now.state === "waiting") writeMake(MAKES, { ...now, state: "failed", note: "not wanted any more", error: e.message });
      if (rel && p.step != null) markStep(ctxOf(), rel, p.step, "failed", e.message.slice(0, 120));
      throw e;
    }
    const file = join(INBOX, now.file);
    try {
      mkdirSync(WALLET, { recursive: true });
      appendFileSync(
        join(WALLET, "tool-runs.jsonl"),
        JSON.stringify({ at: now.started || m.asked, ended: now.ended || new Date().toISOString(), tool: kind === "music" ? "make_music" : "narrate", member: member?.name || (kind === "music" ? "Music" : "Narration"), model: now.model || member?.model || null, plan: "free", teamPlan: rel, step: p.step ?? null, seconds: now.seconds, tookSeconds: now.took, loudness: now.loudness ?? null, file: relative(WORK, file), log: now.log || null }) + "\n",
      );
    } catch {}
    if (rel && p.step != null) markStep(ctxOf(), rel, p.step, "done");
    const size = statSync(file).size;
    const lines = [
      `Made on the Mac in ${now.took} s and in your Inbox: ${file} (${(size / 1e6).toFixed(1)} MB).`,
      `Length: ${now.seconds?.toFixed?.(1) ?? now.seconds} s${now.loudness != null ? `; loudness ${now.loudness} LUFS` : ""}.`,
      now.heard ? `Heard back (the Mac's own speech-to-text): "${now.heard}"` : "",
      now.log ? `Its log on the Mac: ${now.log}` : "",
      "Free: made locally on the Mac. Check it fits before you use it (length, and for speech that the words are right).",
    ];
    return { content: [{ type: "text", text: lines.filter(Boolean).join("\n") }], details: { make: now } };
  }

  pi.registerTool({
    name: "make_music",
    label: "Make music",
    description:
      "Have background music made on the Mac (ACE-Step 1.5, local and free) and put in your Inbox as an mp3. Describe it as a liner note would: instruments first, then function and energy (\"steady bed under a narrator, no big build\"), mood last, and what to leave out (\"no vocals, no drum kit\"). Ask for the full length you need. Takes about one to two minutes per minute of music; one piece at a time.",
    parameters: Type.Object({
      description: Type.String(),
      seconds: Type.Number({ description: "its length, 10 to 600" }),
      name: Type.Optional(Type.String({ description: "a file name without extension" })),
      plan: Type.Optional(Type.String({ description: "the plan file this is a step of" })),
      step: Type.Optional(Type.Number()),
    }),
    async execute(_id: string, p: any, signal: any, onUpdate: any) {
      const seconds = Math.max(10, Math.min(600, Math.round(Number(p.seconds) || 0)));
      return made("music", { description: String(p.description), seconds }, p, signal, onUpdate);
    },
  });

  pi.registerTool({
    name: "narrate",
    label: "Narrate",
    description: "Have words read aloud on the Mac in the house's own voice (local and free) and put in your Inbox as a wav. Give the exact words; it reads them as written, sentence by sentence. You get back its length and what the Mac heard when it listened to it.",
    parameters: Type.Object({
      text: Type.String(),
      voice: Type.Optional(Type.String({ description: "a voice on the Mac; lumen_warm (the chat's) when left out" })),
      name: Type.Optional(Type.String({ description: "a file name without extension" })),
      plan: Type.Optional(Type.String()),
      step: Type.Optional(Type.Number()),
    }),
    async execute(_id: string, p: any, signal: any, onUpdate: any) {
      if (!String(p.text || "").trim()) throw new Error("Give the words to say.");
      return made("speech", { text: String(p.text), voice: p.voice || null }, p, signal, onUpdate);
    },
  });
}
