// pi extension loaded by the house inside its computer (with GLASS_HOUSE_ME set): its memory.
//
// The Diary is written from what actually happens, not from what the model says happened: each
// request, each step and how it went, the reply, a stop or an error, appended to Diary/<today>.md
// as the events arrive. pi may add its own lines (what it saw or decided) with the diary tool.
//
// Two more small tools keep the files whose format code must hold exact: remember (dated facts in
// Me/what-i-know.md) and got_wrong (dated lines in Me/things-i-got-wrong.md, and a how-to skill when
// a mistake repeats). A run the stuck guard had to end is noted there by code, as a failed check.
// The logic is in ../memory.mjs.
import { Type } from "typebox";
import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { appendDiary, noteWrong as noteWrongIn, stepWords, textOf, updateFacts, writeSkill as writeSkillIn } from "../memory.mjs";

const ME = process.env.GLASS_HOUSE_ME as string;
const DIARY = process.env.GLASS_HOUSE_DIARY || join(process.env.GLASS_HOUSE_WORK || "", "Diary");
const SKILLS = process.env.GLASS_HOUSE_SKILLS || join(ME, "how-to");
const FACTS = join(ME, "what-i-know.md");
const WRONG = join(ME, "things-i-got-wrong.md");
const OWN = new Set(["diary", "remember", "got_wrong"]); // they write their own Diary lines
const quote = (s: string, n = 200) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return `"${t.length > n ? t.slice(0, n - 1) + "…" : t}"`;
};
const text = (t: string) => ({ content: [{ type: "text", text: t }] });

const noteWrong = (line: string, kind: string) => noteWrongIn(WRONG, DIARY, line, kind);
const writeSkill = (s: any, why: string) => writeSkillIn(SKILLS, DIARY, s, why);

// A stop is Anoop's unless the house stopped the run itself and said why (house/server.mjs writes
// Wallet/stopped.json just before it stops a run whose day's allowance ran out).
const WALLET = process.env.GLASS_HOUSE_WALLET || join(process.env.GLASS_HOUSE_WORK || "", "Wallet");
function stoppedBy() {
  try {
    const s = JSON.parse(readFileSync(join(WALLET, "stopped.json"), "utf8"));
    if (Date.now() - Date.parse(s.at) < 60000) return `stopped by the house: ${s.why}`;
  } catch {}
  return "stopped by Anoop";
}

export default function (pi: any) {
  if (!ME) return;
  const args = new Map<string, any>();
  let reply = "";
  let failed = "";
  let ended = false; // the stuck guard ended this run

  const sessionOf = (ctx: any) => {
    const f = ctx?.sessionManager?.getSessionFile?.();
    return f ? ` [Sessions/${basename(f)}]` : "";
  };

  pi.on("input", (event: any, ctx: any) => {
    if (event.source === "extension") return;
    // a run it started itself (house/wake.mjs): not Anoop's words
    const woke = String(event.text || "").match(/^\[woke:\s*([^\]]*)\]/);
    if (woke) return void appendDiary(DIARY, `started on my own: ${woke[1].trim()}${sessionOf(ctx)}`);
    const how = event.streamingBehavior ? "Anoop added, while I worked" : "Anoop asked";
    appendDiary(DIARY, `${how}: ${quote(event.text, 300)}${event.images?.length ? ` (with ${event.images.length} picture${event.images.length > 1 ? "s" : ""})` : ""}${sessionOf(ctx)}`);
  });

  pi.on("agent_start", () => {
    reply = "";
    failed = "";
    ended = false;
  });

  pi.on("tool_execution_start", (event: any) => args.set(event.toolCallId, event.args || {}));

  pi.on("tool_execution_end", (event: any) => {
    const a = args.get(event.toolCallId) || {};
    args.delete(event.toolCallId);
    if (OWN.has(event.toolName)) return;
    const what = stepWords(event.toolName, a);
    const d = event.result?.details || {};
    if (d.stuck && (event.result?.terminate || d.ended)) ended = true;
    if (event.isError) appendDiary(DIARY, `failed: ${what} — ${quote(textOf(event.result?.content), 160)}`);
    else appendDiary(DIARY, `did: ${what}`);
  });

  pi.on("message_end", (event: any) => {
    const m = event.message || {};
    if (m.role !== "assistant") return;
    const t = textOf(m.content).trim();
    if (t) reply = t;
    if (m.stopReason === "error") failed = m.errorMessage || "the model's answer failed";
  });

  pi.on("agent_settled", (event: any) => {
    if (event.aborted) appendDiary(DIARY, stoppedBy());
    else if (failed) appendDiary(DIARY, `the run ended on an error: ${quote(failed, 160)}`);
    else if (reply) appendDiary(DIARY, `said: ${quote(reply, 300)}`);
    if (ended) noteWrong("I kept trying screen actions that changed nothing, and the stuck guard ended the run.", "failed check");
    reply = "";
    failed = "";
    ended = false;
  });

  pi.registerTool({
    name: "diary",
    label: "Diary",
    description:
      "Add a line of your own to today's Diary (Diary/<today>.md on your Desktop): something you saw, decided or found out that the steps alone don't show. Each request, step and reply is already written there for you.",
    parameters: Type.Object({ line: Type.String({ description: "one plain sentence" }) }),
    async execute(_id: string, p: any) {
      const f = appendDiary(DIARY, `noted: ${p.line}`);
      return text(`Written in Diary/${basename(f as string)}.`);
    },
  });

  pi.registerTool({
    name: "remember",
    label: "Remember",
    description:
      "Keep a durable fact or decision in Me/what-i-know.md, dated, or mark one that is no longer true. When a fact changes, pass both: what is true now in new_fact, and a few words from the old one's line in no_longer_true; the old line stays as it was, marked \"until\" the day it changed. The dates are written for you, and this is the only way that file should change: don't edit its lines by hand.",
    parameters: Type.Object({
      new_fact: Type.Optional(Type.String({ description: "what is true now, one plain sentence (leave out when a fact only stopped being true)" })),
      no_longer_true: Type.Optional(Type.String({ description: "a few words from the line of a fact that has stopped being true" })),
      on: Type.Optional(Type.String({ description: "the day this became true (and the old fact stopped), like 2026-11-23; today if left out" })),
    }),
    async execute(_id: string, p: any) {
      if (!p.new_fact && !p.no_longer_true) throw new Error("pass new_fact, no_longer_true, or both");
      const r: any = updateFacts(FACTS, { fact: p.new_fact, retire: p.no_longer_true, ...(p.on ? { on: p.on } : {}) });
      if (!r.ok) {
        const c = (r.candidates || []).map((f: any) => `line ${f.line}: ${f.text}`).join("\n");
        throw new Error(`"${p.no_longer_true}" ${r.error}; nothing was changed.${c ? `\n${c}` : ""}`);
      }
      const said: string[] = [];
      if (r.retired) {
        said.push(`line ${r.retired.line} is now "- ${r.retired.from} until ${r.retired.until}: ${r.retired.text}"`);
        appendDiary(DIARY, `no longer true: ${quote(r.retired.text)}`);
      }
      if (r.added) {
        said.push(`line ${r.added.line} is now "- ${r.added.from}: ${r.added.text}"`);
        appendDiary(DIARY, `learned: ${quote(r.added.text)}`);
      }
      if (r.already) said.push("that fact was already there");
      if (r.same) said.push("the new fact was the one just retired, so it was not added again");
      return { ...text(`Me/what-i-know.md: ${said.join("; ")}.`), details: r };
    },
  });

  pi.registerTool({
    name: "got_wrong",
    label: "Got wrong",
    description:
      "Note a mistake in Me/things-i-got-wrong.md: when Anoop sends work back or says something was wrong, or a check of yours failed. If the same kind of mistake is already in that file, also write a skill: a short how-to in your own words for doing it right next time (it goes in Me/how-to/ and you will have it from then on).",
    parameters: Type.Object({
      what: Type.String({ description: "what went wrong" }),
      why: Type.String({ description: "why it went wrong" }),
      instead: Type.String({ description: "what you do differently now" }),
      from: Type.Union([Type.Literal("send-back"), Type.Literal("failed check")], { description: "send-back: Anoop said so; failed check: your own check found it" }),
      skill: Type.Optional(
        Type.Object({
          name: Type.String({ description: "lowercase words joined by hyphens" }),
          description: Type.String({ description: "what it does and when to use it" }),
          body: Type.String({ description: "the how-to, in markdown" }),
        }),
      ),
    }),
    async execute(_id: string, p: any) {
      const s = (t: string) => String(t).trim().replace(/[.\s]+$/, "");
      noteWrong(`${s(p.what)}. Why: ${s(p.why)}. Now: ${s(p.instead)}.`, p.from);
      let made = "";
      if (p.skill) made = ` Skill written: ${writeSkill(p.skill, `the same mistake came back: ${p.what}`)}.`;
      return text(`Noted in Me/things-i-got-wrong.md.${made}`);
    },
  });
}
