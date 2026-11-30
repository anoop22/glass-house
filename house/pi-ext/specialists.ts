// pi extension loaded by the house inside its computer: the specialists (DREAM 15). One tool,
// hand_over, runs a coding app installed on this computer (Claude Code, Codex or Antigravity)
// headless on one task in one folder. pi chooses which, and checks the result itself afterwards.
//
// The run shows live as one step: its events come back as the step's updates (details.specialist),
// and are also written to Sessions/specialists/<call id>.json as they come, so a run the house
// never saw finish still shows after a restart. Each run adds a line to the wallet
// (Wallet/specialist-runs.jsonl) under its harness's plan.
//
// One writer per change: the run holds a lock on its folder (house/specialists.mjs). While it is
// held, a second hand_over on an overlapping folder is refused, and so are pi's own write and edit
// calls on files there. Reading is free.
import { Type } from "typebox";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { homedir } from "node:os";
import { HARNESSES, Locks, harnessHelp, limitsLine, recordRun, runHarness, summary } from "../specialists.mjs";
import { chosen, modelsNote } from "../models-file.mjs";
import { emptyStartOn } from "../recall.mjs";
import { memberNamed } from "../team.mjs";
import { markStep, readPlan } from "../plans.mjs";
import { QUIET_SPEND, readDisplay } from "../display.mjs";

const WORK = process.env.GLASS_HOUSE_WORK || process.cwd();
const DATA = process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House");
const SESSIONS = process.env.GLASS_HOUSE_SESSIONS || join(DATA, "sessions");
const WALLET = process.env.GLASS_HOUSE_WALLET || join(WORK, "Wallet");
const LOCKS = process.env.GLASS_HOUSE_LOCKS || join(DATA, "locks");
const STREAMS = join(SESSIONS, "specialists");
const RESOLVED = process.env.GLASS_HOUSE_MODELS_RESOLVED || join(DATA, "models.resolved.json");
// the team (Stage 16): a member is an app on its own model (Team/<name>.md); a run may be a step
// of a plan (Projects/<name>/plan.md), whose state and spend the house keeps in that file
const TEAM = process.env.GLASS_HOUSE_TEAM || join(WORK, "Team");
// Deep research going in the chat (house/research-run.mjs): a run handed over during it ends at the
// research's wrap-up time, so the house's clock holds for the research member too.
const RESEARCH_NOW = process.env.GLASS_HOUSE_RESEARCH_NOW || "";
function researchDeadline(): number | null {
  try {
    if (!RESEARCH_NOW || !existsSync(RESEARCH_NOW)) return null;
    const dir = JSON.parse(readFileSync(RESEARCH_NOW, "utf8")).dir;
    const run = JSON.parse(readFileSync(join(dir, "run.json"), "utf8"));
    if (run.status !== "running" && run.status !== "reporting") return null;
    return Date.parse(run.wrapAt);
  } catch {
    return null;
  }
}
const where = (p: string, cwd = WORK) => resolve(cwd, String(p).replace(/^~(?=\/|$)/, homedir()));
const safeId = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "_");

// What the step shows while it runs, for any page: the last lines of the stream as text.
function liveText(run: any) {
  const lines: string[] = [];
  for (const i of run.items) {
    if (i.k === "text" && i.text.trim()) lines.push(i.text.trim());
    else if (i.k === "tool") lines.push(`› ${i.name} ${firstArg(i.input)}${i.status === "running" ? " …" : i.status === "error" ? " ✕" : ""}`);
    else if (i.k === "note") lines.push(`! ${i.text}`);
  }
  const s = lines.join("\n");
  return s.length > 3000 ? "…" + s.slice(-3000) : s || "starting…";
}
function firstArg(input: any) {
  if (!input || typeof input !== "object") return "";
  for (const k of ["command", "CommandLine", "file_path", "path", "TargetFile", "AbsolutePath", "pattern", "url", "changes"]) {
    const v = input[k];
    if (v != null) return (Array.isArray(v) ? v.join(", ") : String(v)).split("\n")[0].slice(0, 160);
  }
  const s = JSON.stringify(input);
  return s.length > 160 ? s.slice(0, 160) + "…" : s;
}

export default function (pi: any) {
  const locks = new Locks(LOCKS);

  pi.registerTool({
    name: "hand_over",
    label: "Hand over",
    description:
      "Hand one task to a coding app installed on your computer, to run on its own (headless) in one folder, and get back what it did. You stay in charge: give it a clear, complete task, then check its work yourself (read the diff, run the test) before you rely on it or tell Anoop it is done. " +
      "While it works it is the only writer in that folder: your own write and edit calls there are refused until it finishes, and so is a second hand_over on the same folder; reading is fine. " +
      "Each one spends one of Anoop's own plans (not your OpenRouter allowance), and the wallet counts every run, so use the cheaper model unless the task needs more, and keep tasks to what is worth handing over.\n" +
      harnessHelp(),
    parameters: Type.Object({
      harness: Type.Optional(Type.Union(Object.keys(HARNESSES).map((k) => Type.Literal(k)), { description: "which app (left out when you name a member)" })),
      member: Type.Optional(Type.String({ description: "a member of your team by name (its file in Team/): its app and its model are used" })),
      plan: Type.Optional(Type.String({ description: "the plan file this run is a step of, e.g. Projects/tides-video/plan.md" })),
      step: Type.Optional(Type.Number({ description: "which step of that plan" })),
      task: Type.String({ description: "the whole task, as you would brief a capable colleague: what to change, where, and how to know it is done" }),
      folder: Type.String({ description: "the folder it works in, a path on your computer (relative paths are from your Desktop)" }),
      model: Type.Optional(Type.String({ description: "only to go against Anoop's choice for this app (in his models file, which you are given): a model that app offers" })),
    }),
    async execute(toolCallId: string, p: any, signal: any, onUpdate: any, ctx: any) {
      let member: any = null;
      // some models wrap a name in quotes ("claude-haiku-5-5"): a name never has them
      const bare = (v: any) => (typeof v === "string" ? v.trim().replace(/^["'`]+|["'`]+$/g, "") : v);
      p = { ...p, harness: bare(p.harness), member: bare(p.member), model: bare(p.model), folder: bare(p.folder), plan: bare(p.plan) };
      // a step of a plan: the file says who and on which model (he may have changed it on the card)
      if (p.plan && p.step != null) {
        const f = where(p.plan, WORK);
        if (!existsSync(f)) throw new Error(`There is no plan ${p.plan}.`);
        const st = readPlan(f).steps.find((x: any) => x.n === Number(p.step));
        if (!st) throw new Error(`${p.plan} has no step ${p.step}.`);
        if (p.member && st.who.toLowerCase() !== String(p.member).toLowerCase()) throw new Error(`The plan gives step ${p.step} to ${st.who}, not ${p.member} (Anoop may have changed it). Hand it to ${st.who}, or change the plan with him first.`);
        p = { ...p, member: p.member || (p.harness ? undefined : st.who), model: st.model || p.model || undefined };
      }
      if (p.member) {
        member = memberNamed(TEAM, p.member);
        if (!member) throw new Error(`There is no member ${p.member} in Team/.`);
        if (!member.harness) throw new Error(`${member.name} is not an app: use its tool (${member.tool}).`);
        if (p.harness && p.harness !== member.harness) throw new Error(`${member.name} is ${member.app} (${member.harness}), not ${p.harness}.`);
        p = { ...p, harness: member.harness, model: p.model || member.model };
      }
      const teamPlan = p.plan ? relative(WORK, where(p.plan, WORK)) : null;
      if (teamPlan && !existsSync(join(WORK, teamPlan))) throw new Error(`There is no plan ${p.plan}.`);
      if (!p.harness) throw new Error(`Say who: a member of your team (member: one of the names in Team/) or an app (harness: ${Object.keys(HARNESSES).join(", ")}).`);
      const h = HARNESSES[p.harness];
      if (!h) throw new Error(`There is no ${p.harness}. Choose one of: ${Object.keys(HARNESSES).join(", ")}.`);
      const folder = where(p.folder, ctx?.cwd || WORK);
      let st;
      try {
        st = statSync(folder);
      } catch {
        throw new Error(`There is no folder ${p.folder}.`);
      }
      if (!st.isDirectory()) throw new Error(`${p.folder} is not a folder.`);
      const id = safeId(toolCallId);
      const got = locks.acquire({ id, folder, holder: `${p.harness} (hand_over ${toolCallId})` });
      if (!got.ok) {
        const c = got.clash;
        throw new Error(`Refused: ${c.folder} is being changed by ${c.holder} since ${c.since}. One writer per change: wait for it to finish, then check its work.`);
      }
      mkdirSync(STREAMS, { recursive: true });
      const markCtx = { work: WORK, wallet: WALLET };
      if (teamPlan && p.step != null) markStep(markCtx, teamPlan, p.step, "running");
      const sessionFile = ctx?.sessionManager?.getSessionFile?.();
      let run: any;
      // during deep research: cut off at its wrap-up time, and told so in its task
      const deadline = researchDeadline();
      const ctl = new AbortController();
      let cutOff = false;
      const onOuter = () => ctl.abort();
      signal?.addEventListener?.("abort", onOuter, { once: true });
      if (signal?.aborted) ctl.abort();
      let timer: any = null;
      let task = p.task;
      if (deadline) {
        const left = deadline - Date.now();
        if (left < 45000) {
          locks.release(id);
          throw new Error("The time for looking in this research is up: write the report from your evidence file now.");
        }
        // the deadline can move closer (he asks for the report now): read it again as it runs
        timer = setInterval(() => {
          const d = researchDeadline();
          if (d && Date.now() >= d) {
            cutOff = true;
            ctl.abort();
          }
        }, 3000);
        task = `${p.task}\n\n(Timed: you have about ${Math.max(1, Math.floor(left / 60000))} minutes for this and will be stopped then, so give your findings as you go and answer before that.)`;
      }
      try {
        run = await runHarness({
          harness: p.harness,
          task,
          folder,
          model: p.model || chosen(RESOLVED, p.harness)?.model,
          signal: ctl.signal,
          streamFile: join(STREAMS, `${id}.json`),
          // its Terminal on the screen (Stage 18): titled with who and what
          // the window's folder name is what Terminal shows first in its title: who, which step
          windowId: `${(member?.name || p.harness).toLowerCase().replace(/[^a-z0-9]+/g, "-")}${teamPlan && p.step != null ? `-step-${p.step}` : ""}-${id.replace(/^call_/, "").slice(-6)}`,
          title: `${member?.name ? `${member.name} (${h.label})` : h.label}${teamPlan && p.step != null ? ` · step ${p.step}` : ""} · ${String(p.task).split("\n")[0].slice(0, 70)}`,
          onUpdate: (r: any) => onUpdate?.({ content: [{ type: "text", text: liveText(r) }], details: { specialist: r } }),
        });
      } finally {
        if (timer) clearInterval(timer);
        signal?.removeEventListener?.("abort", onOuter);
        locks.release(id);
      }
      if (cutOff) run.items.push({ k: "note", text: "Cut off at the research's wrap-up time (the house's clock)." });
      try {
        recordRun(WALLET, {
          at: run.started,
          ended: run.ended,
          harness: run.harness,
          plan: run.plan,
          model: run.model,
          status: run.status,
          usage: run.usage,
          limits: run.limits,
          limitsText: limitsLine(run.limits),
          folder: run.folder,
          log: run.log,
          session: sessionFile ? `Sessions/${basename(sessionFile)}` : null,
          call: toolCallId,
          member: member?.name || null,
          teamPlan,
          step: p.step ?? null,
        });
      } catch {}
      if (teamPlan && p.step != null) markStep({ work: WORK, wallet: WALLET }, teamPlan, p.step, run.status === "ok" ? "done" : "failed", run.status === "ok" ? "" : String(run.error || run.status).slice(0, 120));
      return { content: [{ type: "text", text: summary(run) }], details: { specialist: run }, isError: run.status !== "ok" };
    },
  });

  // Anoop's model choices and his notes on models, given to pi before every run, so it goes by them
  // when it picks a specialist or a model (the file is his: Me/models.txt on its Desktop).
  pi.on("before_agent_start", (event: any) => {
    // his display setting: with the numbers off, pi keeps them out of what it says too
    if (!readDisplay(DATA).showSpend) {
      const files = event.systemPromptOptions?.contextFiles;
      if (Array.isArray(files)) files.push({ path: "Anoop's app settings (token and spend numbers: off)", content: QUIET_SPEND });
    }
    // every message starts empty: not in the prompt (a Settings change would change it); load_context "the models"
    if (emptyStartOn(process.env.GLASS_HOUSE_SESSIONS || "")) return;
    const content = modelsNote(RESOLVED);
    if (!content) return;
    const files = event.systemPromptOptions?.contextFiles;
    if (Array.isArray(files)) files.push({ path: "Anoop's models file (Me/models.txt)", content });
  });

  // One writer per change: pi's own writes into a folder a specialist holds are refused, by code.
  pi.on("tool_call", (event: any, ctx: any) => {
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const path = event.input?.path ?? event.input?.file_path;
    if (!path) return;
    const held = locks.holding(isAbsolute(path) ? path : where(path, ctx?.cwd || WORK));
    if (!held) return;
    return {
      block: true,
      reason: `Refused: ${held.folder} is being changed by ${held.holder} since ${held.since}. One writer per change: wait for it to finish, then check its work. Reading is fine.`,
    };
  });
}
