// pi extension: deep research's two tools (Stage 15). Loaded into the chat's pi and into a watch's
// look. The evidence tool keeps the run's plain evidence file (house/research.mjs) and says how
// much time is left each time, from the house's clock in run.json, never the model's sense of time.
// research_report hands the house the findings; the house adds the counts, the times and what it
// spent, writes report.md, and delivers it to his mailbox.
//
// Which run: in the chat, the house names it in a small pointer file (GLASS_HOUSE_RESEARCH_NOW,
// rewritten when a run starts and ends); in a watch's look, its folder is given directly
// (GLASS_HOUSE_RESEARCH_DIR).
import { Type } from "typebox";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUDGETS, TARGETS, addEvidence, readRun, tally, readEvidence } from "../research.mjs";
import { FIELDS, cleanProposal, newBrief } from "../research-brief.mjs";
import { drawFigure } from "../figures.mjs";

const QUEUE = process.env.GLASS_HOUSE_RESEARCH_QUEUE || "";
const BRIEFS = process.env.GLASS_HOUSE_RESEARCH_BRIEFS || "";
const WORK = process.env.GLASS_HOUSE_WORK || process.cwd();

const NOW = process.env.GLASS_HOUSE_RESEARCH_NOW || "";
const FIXED = process.env.GLASS_HOUSE_RESEARCH_DIR || "";

function current(): { dir: string; run: any } | null {
  let dir = FIXED;
  if (!dir && NOW && existsSync(NOW)) {
    try {
      dir = JSON.parse(readFileSync(NOW, "utf8")).dir || "";
    } catch {}
  }
  if (!dir) return null;
  const run = readRun(dir);
  return run && (run.status === "running" || run.status === "reporting") ? { dir, run } : null;
}

const mins = (ms: number) => Math.max(0, Math.round(ms / 60000));

export default function (pi: any) {
  if (!NOW && !FIXED) return;
  const look = !!FIXED;

  pi.registerTool({
    name: "evidence",
    label: "Evidence",
    description:
      "Note one thing in this research's evidence file, as you find it: an angle you will look from, a search you ran (and where), a source you opened and read in full (a page, a thread with its comments, a mail), a claim with the link it is from, something that disagrees with a claim, something still unknown, or (once) why you are stopping. The file is the research: the report is written from it, and he can check every claim against its link. Each answer says how much time is left.",
    parameters: Type.Object({
      kind: Type.Union(["angle", "search", "source", "claim", "disagrees", "unknown", "stop"].map((k) => Type.Literal(k))),
      text: Type.String({ description: "the angle, the search words, what the source is, the claim, what disagrees, what is unknown, or why you stop: plainly, in a line or two" }),
      link: Type.Optional(Type.String({ description: "the address you read it at (needed for a source, claim or disagreement)" })),
      where: Type.Optional(Type.String({ description: "where it came from: the signed-in site in your Safari (\"reddit\", \"x\", \"gmail\", ...), \"codex\" or \"claude code\" for the open web through that research member, or \"shell\"" })),
      angle: Type.Optional(Type.String({ description: "the angle's id (a1, a2, ...) this belongs to" })),
      about: Type.Optional(Type.String({ description: "for disagrees: the claim's id (c1, c2, ...) it disagrees with" })),
      seen: Type.Optional(Type.String({ description: "for a claim: when the source says it was written or last changed, if it shows" })),
    }),
    async execute(_id: string, p: any) {
      const c = current();
      if (!c) throw new Error("No research is going now, so there is no evidence file to note it in.");
      const line = addEvidence(c.dir, c.run, p);
      const now = Date.now();
      const wrap = Date.parse(c.run.wrapAt);
      const t = tally(readEvidence(c.dir));
      const counts = `${t.angles} angles, ${t.places_read} places read, ${t.claims} claims, ${t.disagrees} disagreeing, ${t.unknowns} unknown so far.`;
      // the kinds of place it has read so far, against the effort's target (state, not orders)
      const kinds = Object.keys(t.places);
      const want = (TARGETS as any)[c.run.effort]?.kinds || 1;
      const where = look ? "" : ` Kinds of place read: ${kinds.length ? kinds.join("; ") : "none yet"} (${c.run.effort} aims at ${want}${want > 1 ? " or more" : ""}).`;
      const time =
        now >= wrap
          ? look
            ? "Time is up for this look: call report now with what you have."
            : "Time is up for looking: write the report now with research_report, from the evidence file."
          : `About ${mins(wrap - now)} minutes left before ${look ? "this look must report" : "the report is due"}.`;
      return { content: [{ type: "text", text: `Noted ${line.id}. ${counts}${where} ${time}` }], details: { evidence: line } };
    },
  });

  // A figure for a report (DR-13): pi writes the diagram or chart as SVG; the house draws it on the
  // screen and keeps it as a PNG beside the report (or in Figures/ on its Desktop outside research).
  pi.registerTool({
    name: "figure",
    label: "Figure",
    description:
      "Draw a figure for a report: a chart of numbers, a diagram of how things connect, a timeline, a comparison. Write it as one complete <svg> element with its own width and height (clean and readable: white background, navy and a few quiet colours, labels in plain words, sources in a small caption line if they matter). It is drawn on your screen and kept as a PNG; you get back the markdown that puts it in the report.",
    parameters: Type.Object({
      title: Type.String({ description: "what the figure shows, in a few words (also its file name and caption)" }),
      svg: Type.String({ description: "one <svg> element, with width and height" }),
      caption: Type.Optional(Type.String({ description: "the caption under it in the report, if not the title" })),
    }),
    async execute(_id: string, p: any) {
      const c = current();
      const dir = c ? c.dir : join(WORK, "Figures");
      mkdirSync(dir, { recursive: true });
      const r: any = await drawFigure(dir, { title: p.title, svg: p.svg });
      if (!r.ok) throw new Error(`The figure was not drawn: ${r.error}. Fix the SVG and try again.`);
      const md = `![${String(p.caption || p.title).replace(/[\[\]]/g, "")}](${c ? r.rel : r.file})`;
      return { content: [{ type: "text", text: `Drawn (${r.width}x${r.height}), kept as ${c ? r.rel : r.file}. Put it in the report with:\n${md}` }], details: { figure: { file: r.file, rel: r.rel } } };
    },
  });

  if (look) return;

  // Starting a deep run itself (DR-11): the same run his slider starts, with the same choices. It
  // begins when this turn ends, in this conversation; the house keeps its time and delivers it.
  pi.registerTool({
    name: "start_research",
    label: "Start deep research",
    description:
      `Start a deep research run: the house gives it a time budget (${BUDGETS.join(", ")} minutes) and an effort, keeps the clock, and delivers the report to his Mail as a PDF, rich in figures. It starts as soon as this turn ends, in this conversation, so end your turn after calling it, telling him in a line what you started. If you don't know what he really wants or how long it may take and it matters, ask_research instead.`,
    parameters: Type.Object({
      question: Type.String({ description: "the research question, complete: what to find out, for whom, and anything he said that shapes it" }),
      minutes: Type.Union(BUDGETS.map((m) => Type.Literal(m)), { description: "the time budget" }),
      effort: Type.Union([Type.Literal("deep"), Type.Literal("exhaustive")]),
      video: Type.Optional(Type.Boolean({ description: "true if he wants it turned into a video afterwards" })),
    }),
    async execute(_id: string, p: any) {
      if (!QUEUE) throw new Error("Research can't be started from here.");
      if (current()) throw new Error("A deep research run is going already.");
      const o = cleanProposal(p);
      if (!o.question || !o.minutes || !o.effort) throw new Error("Give the question, minutes (15, 30 or 60) and effort (deep or exhaustive).");
      writeFileSync(QUEUE, JSON.stringify({ at: new Date().toISOString(), question: o.question, minutes: o.minutes, effort: o.effort, wants: { pictures: true, video: !!o.video }, by: "pi (start_research)" }) + "\n");
      return { content: [{ type: "text", text: `Queued: a ${o.minutes}-minute ${o.effort} run. It starts when this turn ends; end it now, telling him in a line.` }], details: { researchStart: o } };
    },
  });

  // A few questions first (DR-12): a small card in the chat that asks him only what you don't know.
  pi.registerTool({
    name: "ask_research",
    label: "Ask before deep research",
    description:
      `Put a small question card in the chat before a deep research run, asking him only what you don't already know: the run's settings (${FIELDS.join(", ")}: question = what he really wants to know; minutes = ${BUDGETS.join(", ")}; effort = deep or exhaustive; video = whether to turn the report into a video afterwards) and any questions of your own that would shape the research. Fill in what you think in proposed, so he can just confirm. He answers by tapping or typing on his Mac or phone; his answers go into the run and start it themselves, so there is nothing more for you to do in this turn: end it after calling this.`,
    parameters: Type.Object({
      ask: Type.Array(Type.Union(FIELDS.map((f) => Type.Literal(f))), { description: "the run's settings to ask him (may be empty if you know them)" }),
      questions: Type.Optional(
        Type.Array(
          Type.Object({
            text: Type.String({ description: "your question, plainly" }),
            choices: Type.Optional(Type.Array(Type.String(), { description: "answers he can tap; he can always type his own" })),
          }),
          { description: "your own questions that shape the research (up to six): what he needs it for, what he already knows, what he has" },
        ),
      ),
      proposed: Type.Optional(
        Type.Object({
          question: Type.Optional(Type.String()),
          minutes: Type.Optional(Type.Number()),
          effort: Type.Optional(Type.String()),
          video: Type.Optional(Type.Boolean()),
        }),
      ),
      note: Type.Optional(Type.String({ description: "one short line above the questions, if it helps (not a greeting)" })),
    }),
    async execute(_id: string, p: any, _s: any, _u: any, ctx: any) {
      if (!BRIEFS) throw new Error("No question cards here.");
      const b = newBrief(BRIEFS, { ask: p.ask || [], questions: p.questions || [], proposed: p.proposed || {}, note: p.note || "", conversation: ctx?.sessionManager?.getSessionFile?.() || null });
      return { content: [{ type: "text", text: "The card is in front of him; his answers start the run. End your turn now." }], details: { researchAsk: { id: b.id } } };
    },
  });

  pi.registerTool({
    name: "research_report",
    label: "Research report",
    description:
      "End this research with its report, written from the evidence file. In markdown, with links: what you found (the answer first, then what backs it), what disagrees, and what is still unknown. The house adds how far you looked, the times and what it spent, then puts it in his mailbox with the evidence file. Call it once, last.",
    parameters: Type.Object({
      report: Type.String({ description: "the report in markdown: ## What it found, ## What disagrees, ## Still unknown; every claim with its link" }),
      stop_reason: Type.Optional(Type.String({ description: "why you stopped: new sources stopped changing the answer, the time ran out, or what else" })),
    }),
    async execute(_id: string, p: any) {
      const c = current();
      if (!c) throw new Error("No research is going now.");
      // exhaustive means using the time: a report with much of it left is answered once with the
      // clock (the house's, not its own sense of time); a second call is taken as meant
      const left = Date.parse(c.run.wrapAt) - Date.now();
      const asked = join(c.dir, ".early-report");
      if (c.run.effort === "exhaustive" && left > 120000 && !existsSync(asked)) {
        writeFileSync(asked, new Date().toISOString());
        return {
          content: [{ type: "text", text: `Not yet: about ${mins(left)} of this exhaustive run's ${c.run.minutes} minutes are left (the house's clock). Exhaustive means using them: another round seeded by what you found, the other side, the places you haven't read yet (your evidence file says which). If nothing could still change the answer, call research_report again with stop_reason saying why.` }],
          details: { early: true },
        };
      }
      if (p.stop_reason && !readEvidence(c.dir).some((r: any) => r.kind === "stop")) addEvidence(c.dir, c.run, { kind: "stop", text: p.stop_reason });
      writeFileSync(join(c.dir, "pi-report.md"), String(p.report || ""));
      return { content: [{ type: "text", text: "The report is with the house; it goes to his mailbox now. This research is done: stop here." }], details: { report: true }, terminate: true };
    },
  });
}
