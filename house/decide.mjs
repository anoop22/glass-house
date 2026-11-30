// The decision model (27 Nov, Anoop: "a small decision model ... One decision is the thinking level"; "make
// it extensible so that we can keep on adding more decision output in the decision model as i use the
// glasshouse"; "you do not have to hard code anything; it can take input context of anykind and then output
// its decisions"). With the chat's reasoning set to Auto, the house asks d1 (Liquid AI's d1:2b, a System
// One model served by Ollama on the Studio) about each run before it starts.
//
// Nothing about the decisions is in this file. What is asked is his file, Me/decisions.md, read before
// every run: a decision he adds there is asked from the next run, kept, and shown under the reply. d1 is
// given everything the house knows about the run (the message, the reply before it, who started it, the
// time, the chosen model and the thinking levels it takes) and answers every decision in one call. The
// house only acts on an answer in the ways it knows: the thinking level (a choice among the chosen
// model's own levels: d1 picks the level, no thresholds here), a hint line added to the message, or
// nothing but showing it.
//
// Replayed over 225 of his real messages (27 Nov, median 116 ms), the level d1 chose followed what those
// runs really needed: "off" for thanks and acknowledgements (no thinking in the real runs), low for most
// (about 200 characters of thinking), medium and high for deep research, video and design requests.
import { levelsFor } from "./models.mjs";
import { ordered, specOf, specsOf } from "./context.mjs";

export const DECIDE_URL = process.env.GLASS_HOUSE_DECIDE_URL || "http://127.0.0.1:11435/v1/systemone";
export const DECIDE_MODEL = process.env.GLASS_HOUSE_DECIDE_MODEL || "d1:2b";

// ---------------------------------------------------------------- his file
// The first version of Me/decisions.md, written only when there is none; after that the file is his.
export const SEED = `# What the decision model is asked about each run before Glass House answers: when the chat's reasoning
# is set to Auto, and when every message starts empty (Sessions/notes/fresh.json). One block per decision;
# add one and save, and it is asked from the next run, kept, and shown under each reply. All of them go to
# the model in one call, with everything the house knows about the run: the latest message, the reply
# before it, who started the run (Anoop, or Glass House itself), the time, the chosen model and the
# thinking levels it takes.
#
#   ## <name>            a short name, shown under the reply
#   kind: choice | yes/no | score
#   asks: the question
#   - <option>: <what it means>     a choice's options; for yes/no, "- yes: ..." and "- no: ..." if
#                                   they help; for a score, its four steps (0 to 3) in order
#   - <option>: <meaning> => <guidance>
#                                   (a choice with does: hint) the guidance given when it is picked
#   does: thinking | hint | load | show
#                                   thinking: a choice of thinking levels sets how much it thinks (only
#                                   the levels the chosen model takes are offered);
#                                   hint: a yes adds the hint line to the message, or a choice adds the
#                                   picked option's guidance;
#                                   load: a yes loads what its load: line names in front of the message,
#                                   and a choice loads the option picked (its options are names to load);
#                                   show: only shown and kept (the default)
#   hint: the line to add           (with does: hint, for a yes/no)
#   load: what to load              (with does: load) Me/<file>.md, Watches/<file>.md, the note,
#                                   recent N (the last N exchanges), recall (earlier talk that matches)
#   when: 60%                       (with does: hint or load) how sure the yes must be
#   use: always | if no answer      (with does: load or hint, and no kind or asks) not asked: loaded or
#                                   given every time, or only when the decision model gives no answer
#   only: empty start               asked or given only when every message starts empty
#   only: after the reply           asked once its reply is in (house/keep-going.mjs): with does: hint, a
#                                   yes (or a choice's option with guidance) sends that back to it as a
#                                   new run, with the words its reply ended on; it is also told what the
#                                   run did (what_it_did: each call, and whether it went through)
#   tell: a line for Anoop          (asked after the reply) shown in the chat when it is sent back
#
# When every message starts empty, Glass House wakes with only its instructions, soul, about-anoop,
# Me/how-i-wake.md and the last 2 exchanges, and brings in the rest itself in one codemode step; the guidance below says what kind
# of reply each message needs and what to look at first (28 Nov: 8 of 8 recall questions right, the best of
# the four ways tried; docs/fresh-start.md).
#
# Lines starting with # are notes.

## if no answer
use: if no answer
only: empty start
does: hint
hint: Before you reply, load what this message needs in one codemode step: tools.load_context (the note, recent N, files in Me/ and Watches/) and tools.recall_words / tools.recall_meaning, together. If it needs nothing more, reply straight away.

## the last exchanges
use: always
only: empty start
does: load
load: recent 2

## thinking
kind: choice
asks: How much should Glass House think before replying to the latest message?
- off: No thinking: a greeting, thanks, a short acknowledgement, or a reply that is obvious
- minimal: A moment's thought: one simple fact or one small step
- low: A little: a simple answer, a quick check, or one or two steps
- medium: Some reasoning: comparing options, a few steps, or something to work out
- high: Careful thought: planning, design, research, or a hard problem
- xhigh: Its deepest thought: a long, hard problem where getting it right matters most
does: thinking

## answer shape
kind: choice
only: empty start
asks: What kind of reply does the latest message need, and what should Glass House look at first?
- social: Thanks, a greeting, small talk or an acknowledgement => It's social. The last exchanges are in front of you: acknowledge briefly and move on.
- follow-up: Carries on from what was just said ("yes do it", "the second one", "why", "and which is quicker") => It follows on from the last exchanges, which are in front of you: carry on from where you were. If you need more, load "recent 4" or "the note" in one codemode step.
- recall: Asks about something said, found, decided or done earlier => It asks about earlier talk. In one codemode step search for it with recall_meaning and recall_words together, and load "the note"; answer from what you find, and say so if you can't find it.
- task: Asks for new work to be done => It's a task. The last exchanges are in front of you; in one codemode step load "the note" and any of his files the work needs (Me/what-i-know.md, Me/things-i-got-wrong.md), then do the work.
- keep: Tells Glass House something about himself to remember for later: a preference, a fact about him or his work, or a change to one ("remember that...", "I like my replies...", "from now on..."). Not a request to do, write or send something now => He wants this kept. In one codemode step save it with tools.remember (it goes in Me/what-i-know.md), then say in a few words that it's kept.
- question: A new question that needs no earlier talk => It's a fresh question. Answer it; load only what you need.
does: hint

## said and did
kind: yes/no
only: after the reply
asks: Glass House has just replied to end this run, and what_it_did lists the calls it made in this run and how each went. Does the reply say Glass House has just done something itself in this run (built, sent, saved, started, changed, put a card in front of him) that no call in what_it_did did, or that a call tried and failed? Only what it did in this run counts: what it reports from before this run (overnight, earlier today, at a time it names, in an earlier run, or in a watch's look) does not.
- yes: It claims something it just did in this run that what_it_did does not show done
- no: Everything it says it just did is in what_it_did; or it only reports, answers or asks
does: hint
hint: Your reply says you did something that none of your calls in this run did, or that a call tried and failed. Do it now, or tell Anoop plainly in one line that it isn't done.
tell: Checked: its reply said it did something that no step of its run shows. Sent back to do it, or to say plainly that it isn't done.
when: 60%  # 30 Nov, tools/claim-check.mjs on 90 of his runs: 2 of the real ones sent back (one fairly); with their calls taken away, 19 of 71, nearly all real claims

## where the work stands
kind: choice
only: after the reply
asks: Glass House's reply has ended its run, and nothing more happens until something starts it again. Where does the work Anoop asked for stand now?
- done: Finished: the reply gives him what he asked for, or there was nothing more to do
- waits for him: It asks Anoop something, or waits for his answer, his choice or his go
- handed on: The rest is left to something already set going: a research run, a card he answers, a watch
- unfinished: Work is left that Glass House could do by itself: it says it will continue or do the next part, or that it has not finished => Your last reply left the work unfinished, but a reply ends your run: nothing you say you'll do happens unless you do it. Carry on now. If the job is longer than one run, do a good part of it, then call tools.keep_going with what comes next, and the house starts you again. If it is in fact finished, or the next step needs Anoop, say that in one short line instead.
does: hint
when: 0%  # the option it picks counts, however sure (tried on 167 of his replies: tools/promise-check.mjs)
`;

const KINDS = { choice: "choice", "yes/no": "noul", yes: "noul", "yes or no": "noul", score: "score" };
const DOES = ["thinking", "hint", "load", "show"];

// The file's blocks: each decision's question (as d1 takes it) and what the house does with its answer,
// and the lines it could not use (said in the chat once, the way his models file's problems are).
export function parse(text) {
  const decisions = [];
  const problems = [];
  for (const block of String(text || "").split(/^##\s+/m).slice(1)) {
    const lines = block.split("\n");
    const name = lines.shift().trim();
    const b = { options: [], guides: {} };
    for (const raw of lines) {
      const line = raw.replace(/\s+#.*$/, "").trim();
      if (!line || line.startsWith("#")) continue;
      const opt = line.match(/^-\s*([^:]+):\s*(.+)$/);
      if (opt) {
        // "- key: what it means => the guidance given when it is picked" (a choice that hints)
        const [meaning, guide] = opt[2].split(/\s+=>\s+/);
        b.options.push([opt[1].trim(), meaning.trim()]);
        if (guide) b.guides[opt[1].trim()] = guide.trim();
      }
      else {
        const kv = line.match(/^([a-z ]+):\s*(.*)$/i);
        if (kv) b[kv[1].trim().toLowerCase()] = kv[2].trim();
      }
    }
    const say = (why) => problems.push(`decision "${name}": ${why}`);
    if (!name) continue;
    // "only: empty start": asked or given only when every message starts empty (Sessions/notes/fresh.json);
    // "only: after the reply": asked once the reply is in (house/keep-going.mjs)
    const only = (b.only || "").toLowerCase();
    if (only && !["empty start", "after the reply"].includes(only)) { say(`only should be "empty start" or "after the reply", not "${b.only}".`); continue; }
    if (only === "after the reply" && (b.use || (b.does || "").toLowerCase() !== "hint")) { say("a block asked after the reply has does: hint: a yes/no with the hint to send back, or a choice whose options that send it back have guidance after =>."); continue; }
    // a block that is not asked: what is loaded (or the hint given) every time, or when no answer comes
    if (b.use) {
      const use = b.use.toLowerCase();
      if (!["always", "if no answer"].includes(use)) { say(`use should be always or if no answer, not "${b.use}".`); continue; }
      if ((b.does || "").toLowerCase() === "hint") {
        if (!b.hint) { say("a hint needs a hint: line."); continue; }
        decisions.push({ name, use, does: "hint", hint: b.hint, load: [], ...(only ? { only } : {}) });
        continue;
      }
      const { specs, unknown } = specsOf(b.load);
      if (unknown.length) say(`it can't load ${unknown.map((u) => `"${u}"`).join(", ")} (the names: Me/<file>.md, Watches/<file>.md, the note, recent N, recall).`);
      if (!specs.length) { say("use: needs a load: line naming what to load."); continue; }
      decisions.push({ name, use, does: "load", load: specs.map((x) => x.name), ...(only ? { only } : {}) });
      continue;
    }
    const type = KINDS[(b.kind || "").toLowerCase()];
    if (!type) { say(`kind should be choice, yes/no or score, not "${b.kind || ""}".`); continue; }
    if (!b.asks) { say("it has no asks: line."); continue; }
    const does = (b.does || "show").toLowerCase();
    if (!DOES.includes(does)) { say(`does should be thinking, hint or show, not "${b.does}".`); continue; }
    if (does === "thinking" && type !== "choice") { say("the thinking is set by a choice of levels."); continue; }
    if (does === "hint" && type === "choice" && !Object.keys(b.guides).length) { say('a choice that hints gives each option its guidance after "=>".'); continue; }
    if (does === "hint" && type !== "choice" && (type !== "noul" || !b.hint)) { say("a hint needs kind: yes/no and a hint: line (or a choice with guidance after => on its options)."); continue; }
    if (type === "choice" && does !== "thinking" && b.options.length < 2) { say("a choice needs at least two - options."); continue; }
    let load = [];
    if (does === "load") {
      if (type === "score") { say("a score can't load: make it yes/no, or a choice whose options are what to load."); continue; }
      if (type === "noul") {
        const { specs, unknown } = specsOf(b.load);
        if (unknown.length || !specs.length) { say(`a yes/no that loads needs a load: line of names it can load${unknown.length ? ` (not ${unknown.map((u) => `"${u}"`).join(", ")})` : ""}: Me/<file>.md, Watches/<file>.md, the note, recent N, recall.`); continue; }
        load = specs.map((x) => x.name);
      }
      if (type === "choice") {
        const bad = b.options.filter(([k]) => !specOf(k));
        if (bad.length) { say(`a choice that loads has options named for what to load (or none), not ${bad.map(([k]) => `"${k}"`).join(", ")}.`); continue; }
      }
    }
    if (type === "score" && b.options.length !== 4) { say("a score needs its four steps, 0 to 3, as - lines."); continue; }
    const when = b.when ? parseFloat(b.when) / (b.when.includes("%") ? 100 : 1) : 0.6;
    decisions.push({ name, type, asks: b.asks, options: b.options, guides: b.guides, does, hint: b.hint || null, load, when: isFinite(when) ? when : 0.6, ...(only ? { only } : {}), ...(b.tell ? { tell: b.tell } : {}) });
  }
  if (!decisions.some((d) => !d.use)) problems.push("no decision in it could be used.");
  if (decisions.filter((d) => d.does === "thinking").length > 1) problems.push("more than one decision sets the thinking; the first is used.");
  return { decisions, problems };
}

// The decisions that hold now: those marked "only: empty start" only when every message starts empty.
// Those asked after the reply are never asked before the run.
export const forMode = (decisions, { empty = false } = {}) => decisions.filter((d) => !d.only || (d.only === "empty start" && empty));
export const afterReply = (decisions) => decisions.filter((d) => d.only === "after the reply");

// d1's questions for this run. A thinking choice offers only the levels the chosen model takes: the
// ones his file describes, and any other the model has, by its name.
export function questionsFor(decisions, model) {
  const levels = levelsFor(model);
  const out = {};
  for (const d of decisions) {
    if (d.use) continue; // not asked
    const q = { type: d.type, instructions: d.asks };
    if (d.does === "thinking") {
      const said = Object.fromEntries(d.options);
      q.criteria = Object.fromEntries(levels.map((l) => [l, said[l] || l]));
    } else if (d.type === "choice") q.criteria = Object.fromEntries(d.options);
    else if (d.type === "score") q.criteria = d.options.map(([k, v]) => `${k}: ${v}`);
    else {
      const yes = d.options.find(([k]) => /^(yes|true)$/i.test(k));
      const no = d.options.find(([k]) => /^(no|false)$/i.test(k));
      if (yes && no) q.criteria = { true: yes[1], false: no[1] };
    }
    out[d.name] = q;
  }
  return out;
}

// ---------------------------------------------------------------- asking
// One call for every decision, with everything the house knows about the run. Throws when d1 can't
// answer in time; the caller keeps the level it had.
export async function ask({ decisions, context, model, timeoutMs = 2500, url = DECIDE_URL, name = DECIDE_MODEL, fetcher = fetch }) {
  const began = Date.now();
  const r = await fetcher(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: name, keep_alive: -1, questions: questionsFor(decisions, model), state: context }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!r.ok) throw new Error(`the decision model answered ${r.status}`);
  const { answers } = await r.json();
  if (!answers || typeof answers !== "object") throw new Error("the decision model gave no answers");
  return { ms: Date.now() - began, answers };
}

const pct = (p) => `${Math.round((p || 0) * 100)}%`;

// One answer in a few words, whatever its kind.
export function said(a) {
  if (!a) return "no answer";
  if (a.type === "choice") return `${a.choice} (${pct(a.probabilities?.[a.choice])})`;
  if (a.type === "noul") return pct(a.noul);
  if (a.type === "score") return `${a.score.toFixed(2)} of 3`;
  return JSON.stringify(a).slice(0, 40);
}

// The decision as it is kept and shown: the level the run thinks at (null: it keeps the one it had), the
// hints added, and every answer. A level d1 names that the model does not take is not used.
export function decision({ answers = {}, decisions = [], ms = null, model, fallback = null, at = new Date().toISOString(), message = "" }) {
  const t = decisions.find((d) => d.does === "thinking");
  const picked = t ? answers[t.name]?.choice : null;
  const level = picked && levelsFor(model).includes(picked) ? picked : null;
  const unasked = (d) => d.use === "always" || (fallback && d.use === "if no answer");
  const hints = decisions.filter((d) => d.does === "hint" && d.type !== "choice" && (d.use ? unasked(d) : !fallback && (answers[d.name]?.noul ?? 0) >= d.when)).map((d) => ({ name: d.name, hint: d.hint }));
  // a choice that hints: the guidance of the option picked
  if (!fallback)
    for (const d of decisions.filter((x) => x.does === "hint" && x.type === "choice")) {
      const g = d.guides?.[answers[d.name]?.choice];
      if (g) hints.push({ name: d.name, hint: g });
    }
  // what this message would start with, when every message starts empty: always, then what the answers
  // asked for (or, with no answers, what his file loads then)
  const names = decisions.filter((d) => d.does === "load" && unasked(d)).flatMap((d) => d.load);
  if (!fallback)
    for (const d of decisions.filter((x) => x.does === "load" && !x.use)) {
      if (d.type === "noul" && (answers[d.name]?.noul ?? 0) >= d.when) names.push(...d.load);
      if (d.type === "choice" && answers[d.name]?.choice) names.push(answers[d.name].choice);
    }
  const loads = ordered(names).map((x) => x.name);
  const shown = Object.keys(answers).map((n) => `${n}: ${said(answers[n])}${hints.some((h) => h.name === n) ? " (hint added)" : ""}`);
  return {
    at,
    message: message.slice(0, 200),
    level,
    ms,
    fallback,
    hints: hints.map((h) => h.hint),
    loads,
    answers,
    words: fallback ? `the decision model didn't answer (${fallback}); it thought as before` : [level ? `${level} thinking` : "", ...shown, ms != null ? `${ms} ms` : ""].filter(Boolean).join(" · "),
  };
}
