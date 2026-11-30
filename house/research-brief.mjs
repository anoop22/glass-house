// A few questions before a deep run (Stage 15, DR-12). Anoop, 24 Nov: when he asks for a deep
// research report, pi can put "a mini interactive widget like a Q&A tool" in the chat "to ask me
// questions to build context, or necessary information like how much time it can spend, depth".
// pi asks only what it doesn't already know; what it does know comes filled in.
//
// One plain file per card, Research/.briefs/<id>.json:
//   {id, made, conversation, note, ask: ["question", "minutes", "effort", "video"],
//    proposed: {question, minutes, effort, video}, status: "asking"|"answered"|"started",
//    answers: {...}, from: "mac"|"phone", answeredAt, run}
// His answers are written once; the run they start keeps them in its run.json ("asked").
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { BUDGETS } from "./research.mjs";

export const FIELDS = ["question", "minutes", "effort", "video"];
const EFFORT_CHOICES = ["deep", "exhaustive"];

const write = (dir, b) => {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${b.id}.json`);
  writeFileSync(f + ".tmp", JSON.stringify(b, null, 2) + "\n");
  renameSync(f + ".tmp", f);
  return b;
};
export function readBrief(dir, id) {
  if (!/^[a-z0-9-]+$/.test(String(id || ""))) return null;
  try {
    return JSON.parse(readFileSync(join(dir, `${id}.json`), "utf8"));
  } catch {
    return null;
  }
}

// What pi proposes, cleaned to what the run takes.
export function cleanProposal(p = {}) {
  const out = {};
  if (p.question != null && String(p.question).trim()) out.question = String(p.question).trim().slice(0, 4000);
  if (p.minutes != null && BUDGETS.includes(Number(p.minutes))) out.minutes = Number(p.minutes);
  if (p.effort != null && EFFORT_CHOICES.includes(String(p.effort))) out.effort = String(p.effort);
  if (p.video != null) out.video = !!p.video;
  return out;
}

// questions: pi's own, beyond the run's settings ("which Mac Studio is it?"), each with choices to
// tap or a line to type; his answers go to the run with the rest.
const cleanQuestions = (qs = []) =>
  (Array.isArray(qs) ? qs : [])
    .slice(0, 6)
    .map((q, i) => ({ id: `q${i + 1}`, text: String(q?.text || "").trim().slice(0, 300), choices: (Array.isArray(q?.choices) ? q.choices : []).map((c) => String(c).trim().slice(0, 80)).filter(Boolean).slice(0, 6) }))
    .filter((q) => q.text);

export function newBrief(dir, { ask = [], proposed = {}, note = "", conversation = null, questions = [] }) {
  const asking = [...new Set(ask.filter((f) => FIELDS.includes(f)))];
  const own = cleanQuestions(questions);
  if (!asking.length && !own.length) throw new Error(`ask is one or more of: ${FIELDS.join(", ")}, or give questions of your own`);
  const id = `${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
  return write(dir, { id, made: new Date().toISOString(), conversation, note: String(note || "").slice(0, 600), ask: asking, questions: own, proposed: cleanProposal(proposed), status: "asking", answers: null });
}

// His answers: each field he was asked, over what pi proposed. A card is answered once.
export function answerBrief(dir, id, answers = {}, from = "mac") {
  const b = readBrief(dir, id);
  if (!b) throw Object.assign(new Error("No such question card"), { status: 404 });
  if (b.status !== "asking") throw Object.assign(new Error("This card has been answered already"), { status: 409 });
  const a = cleanProposal(answers);
  // his answers to pi's own questions, by the question's words
  const own = {};
  for (const q of b.questions || []) {
    const v = String(answers?.[q.id] ?? "").trim().slice(0, 1000);
    if (v) own[q.text] = v;
  }
  const final = { minutes: 15, effort: "deep", video: false, ...b.proposed, ...a };
  if (!final.question) throw Object.assign(new Error("Say what you want to know"), { status: 400 });
  return write(dir, { ...b, status: "answered", answers: { ...a, ...own }, final, from: from === "phone" ? "phone" : "mac", answeredAt: new Date().toISOString() });
}

export function briefStarted(dir, id, run) {
  const b = readBrief(dir, id);
  if (!b) return null;
  return write(dir, { ...b, status: "started", run });
}

export const briefExists = (dir, id) => existsSync(join(dir, `${id}.json`));
