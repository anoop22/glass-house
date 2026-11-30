// Dreaming: the nightly tidy-up of what it knows (DREAM 6, 12), run by house/nightly.mjs after the
// roll-ups, once a day. A cheap model reads the Diary since the last dream, what it knows, and the
// things it got wrong, and proposes changes as JSON; code applies them, so the files keep their
// exact format:
//   - promotes what came up repeatedly (on two or more days) or what Anoop said himself into
//     Me/what-i-know.md, dated from when it became true;
//   - marks facts that stopped being true with "until";
//   - writes a skill in Me/how-to/ for a mistake that keeps coming back;
//   - may propose one change to its soul, in Me/soul-proposal.md, at most every few days. soul.md
//     itself is never written here: that waits for Anoop's yes (MM-7).
// Every dream gets a dated entry in Me/dreams.md: what it kept, what it dropped, and why.
import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendDiary, clock, day, parseFacts, retireLine, updateFacts, writeSkill, DAY_FILE } from "./memory.mjs";
import { ask, env, fitDiary, log } from "./nightly.mjs";
import { proposeSoul } from "./soul.mjs";

const SOUL_GAP_DAYS = 3; // Sage: at most one soul change proposed every few days
const read = (p) => (existsSync(p) ? readFileSync(p, "utf8") : "");
const numbered = (t) =>
  t
    .split("\n")
    .map((l, i) => `${i + 1}: ${l}`)
    .join("\n");
const daysBetween = (a, b) => Math.round((new Date(b) - new Date(a)) / 86400000);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ""));

// Dated headings in dreams.md ("## 2026-11-23 ..."), newest last.
export function dreamDays(text) {
  return [...String(text).matchAll(/^## (\d{4}-\d{2}-\d{2})\b/gm)].map((m) => m[1]);
}

// The Diary days to read: from the last dream's day (it may have dreamt early that day) to today;
// the past week if it never dreamt.
export function daysToRead(dir, lastDream, today) {
  const from = lastDream || (() => {
    const d = new Date(today);
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  })();
  return (existsSync(dir) ? readdirSync(dir) : [])
    .map((n) => DAY_FILE.exec(n)?.[1])
    .filter((d) => d && d >= from && d <= today)
    .sort();
}

// The JSON the model returns, made safe: only known keys, the right types, sane dates.
export function cleanPlan(p, today) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const str = (x, n = 500) => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, n) : "");
  return {
    promote: arr(p?.promote)
      .map((x) => ({ fact: str(x?.fact), since: isDay(x?.since) && x.since <= today ? x.since : today, why: str(x?.why, 300), evidence: arr(x?.evidence).map((e) => str(e, 120)).filter(Boolean).slice(0, 4) }))
      .filter((x) => x.fact),
    retire: arr(p?.retire)
      .map((x) => ({ line: Number(x?.line), until: isDay(x?.until) && x.until <= today ? x.until : today, why: str(x?.why, 300) }))
      .filter((x) => Number.isInteger(x.line) && x.line > 0),
    dropped: arr(p?.dropped).map((x) => ({ what: str(x?.what, 300), why: str(x?.why, 300) })).filter((x) => x.what),
    skills: arr(p?.skills)
      .map((x) => ({ name: str(x?.name, 64), description: str(x?.description, 1000), body: typeof x?.body === "string" ? x.body.trim().slice(0, 6000) : "", why: str(x?.why, 800) }))
      .filter((x) => x.name && x.body),
    soul:
      p?.soul_proposal && str(p.soul_proposal.change, 1500)
        ? { change: str(p.soul_proposal.change, 1500), why: str(p.soul_proposal.why, 500), text: typeof p.soul_proposal.new_soul === "string" ? p.soul_proposal.new_soul.trim().slice(0, 4000) : "" }
        : null,
    summary: str(p?.summary, 300),
  };
}

export function parseJson(text) {
  const t = text.replace(/^```(?:json)?\s*|\s*```$/g, "").trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  return JSON.parse(a >= 0 && b > a ? t.slice(a, b + 1) : t);
}

function prompt({ today, days, diaries, facts, wrong, skills, profile, soul, soulAllowed }) {
  return `You are the agent who lives in this computer, a Mac Anoop gave you to work on; Anoop is the person you work for.
It is ${today}. This is your nightly dream: a tidy-up of what you know, from your Diary since your last dream
(${days[0]} to ${days[days.length - 1]}). Decide, then answer with one JSON object only.

1. promote: facts or decisions worth keeping in what-i-know.md. Keep one only if it is durable (true beyond today:
   about Anoop, his plans and preferences, the work, this computer, decisions made) AND it either came up on two or
   more different days, or Anoop said it himself (his own words, in an "Anoop asked" line). Not test chatter (code
   words, "reply ok", arithmetic drills, padding), not one-off steps, and not anything already in what-i-know.md as a
   current fact. "since" is the day it became true.
2. retire: facts in what-i-know.md (by line number) that the Diary shows are no longer true. "until" is the day they
   stopped. Only lines that do not already say "until".
3. dropped: things you considered and did not keep, each with why (so Anoop can see your judgement).
4. skills: only if the same kind of mistake appears two or more times in things-i-got-wrong.md and no skill you have
   covers it: a short how-to in your own words (markdown), so you do it right next time.
5. soul_proposal: ${soulAllowed ? "at most one small change to your soul, only if your days strongly show it should change; usually null. It is only a proposal: Anoop decides. If you propose one, give change (what changes, in a sentence), why, and new_soul: the whole of soul.md as it would read after the change (under 3,000 characters), since that exact text is what he says yes or no to." : "null (a soul change was proposed recently)."}

{"promote":[{"fact":"...","since":"YYYY-MM-DD","why":"...","evidence":["Diary/YYYY-MM-DD.md HH:MM"]}],
 "retire":[{"line":0,"until":"YYYY-MM-DD","why":"..."}],
 "dropped":[{"what":"...","why":"..."}],
 "skills":[{"name":"lowercase-hyphenated","description":"what it does and when to use it","body":"...","why":"..."}],
 "soul_proposal":null,
 "summary":"one line: what this dream changed"}

<what-i-know file="Me/what-i-know.md" (line numbers added)>
${numbered(facts)}
</what-i-know>

<things-i-got-wrong file="Me/things-i-got-wrong.md">
${wrong}
</things-i-got-wrong>

<skills-you-have>
${skills.length ? skills.join("\n") : "(none)"}
</skills-you-have>

<about-anoop file="Me/about-anoop.md">
${profile}
</about-anoop>

<soul file="Me/soul.md">
${soul}
</soul>

${diaries}`;
}

// again: dream even if it already dreamt today (only by hand: node house/nightly.mjs --only dream --again)
export async function dream({ now = env.now || new Date(), again = process.argv.includes("--again") } = {}) {
  const today = day(now);
  const dreamsFile = join(env.me, "dreams.md");
  const factsFile = join(env.me, "what-i-know.md");
  const wrongFile = join(env.me, "things-i-got-wrong.md");
  const proposalFile = join(env.me, "soul-proposal.md");
  const past = dreamDays(read(dreamsFile));
  if (past.includes(today) && !again) return { wrote: false, why: `already dreamt on ${today}` };
  const days = daysToRead(env.diary, past[past.length - 1], today);
  if (!days.length) return { wrote: false, why: "no Diary since the last dream" };

  const budget = Math.floor(90000 / days.length);
  const diaries = days.map((d) => `<diary file="Diary/${d}.md">\n${fitDiary(read(join(env.diary, `${d}.md`)), budget)}\n</diary>`).join("\n\n");
  const skills = (existsSync(env.skills) ? readdirSync(env.skills) : []).filter((n) => existsSync(join(env.skills, n, "SKILL.md")));
  const lastProposal = dreamDays(read(proposalFile)).pop();
  const soulAllowed = !lastProposal || daysBetween(lastProposal, today) >= SOUL_GAP_DAYS;
  const factsBefore = read(factsFile);

  let plan;
  const text = await ask(
    prompt({ today, days, diaries, facts: factsBefore, wrong: read(wrongFile), skills, profile: read(join(env.me, "about-anoop.md")), soul: read(join(env.me, "soul.md")), soulAllowed }),
    { what: `dream ${today}`, thinking: "medium" },
  );
  try {
    plan = cleanPlan(parseJson(text), today);
  } catch (e) {
    throw new Error(`the dream's answer was not JSON (${e.message}): ${text.slice(0, 200)}`);
  }

  // retire first, by the line numbers the model saw; promoting appends lines, which moves nothing above
  const done = { kept: [], retired: [], dropped: [...plan.dropped], skills: [], soul: null };
  const factLines = parseFacts(factsBefore);
  for (const r of plan.retire) {
    const f = factLines.find((x) => x.line === r.line);
    const res = existsSync(factsFile) ? retireLine(factsFile, r.line, r.until) : { ok: false, error: "no what-i-know.md" };
    if (res.ok) {
      done.retired.push({ ...res.retired, why: r.why });
      appendDiary(env.diary, `dream: no longer true since ${r.until}: "${res.retired.text}"`);
    } else done.dropped.push({ what: `marking line ${r.line}${f ? ` ("${f.text}")` : ""} no longer true`, why: `not done: ${res.error}` });
  }
  for (const p of plan.promote) {
    const res = updateFacts(factsFile, { fact: p.fact, on: p.since });
    if (res.added) {
      done.kept.push({ ...res.added, why: p.why, evidence: p.evidence });
      appendDiary(env.diary, `dream: kept "${res.added.text}" in what-i-know.md`);
    } else done.dropped.push({ what: p.fact, why: res.already ? "already in what-i-know.md" : `not kept: ${res.error || "unknown"}` });
  }
  for (const s of plan.skills) {
    try {
      const path = writeSkill(env.skills, env.diary, s, `a mistake that kept coming back: ${s.why}`);
      done.skills.push({ path, why: s.why });
    } catch (e) {
      done.dropped.push({ what: `the skill ${s.name}`, why: `not written: ${e.message}` });
    }
  }
  if (plan.soul && soulAllowed) {
    // the proposal is the whole new soul.md, so his yes applies exactly what he read (soul.mjs)
    try {
      proposeSoul({ me: env.me, waiting: env.waiting, diary: env.diary, change: plan.soul.change, why: plan.soul.why, text: plan.soul.text, day: today });
      done.soul = plan.soul;
    } catch (e) {
      done.dropped.push({ what: `the soul change "${plan.soul.change}"`, why: `not proposed: ${e.message}` });
    }
  }

  // the dated entry in dreams.md
  const q = (s) => `"${s}"`;
  const out = [`\n## ${today} (${clock(new Date())}${again && past.includes(today) ? ", a second dream run by hand" : ""}, ${env.model}; read Diary ${days[0]} to ${days[days.length - 1]})\n`];
  if (plan.summary) out.push(`${plan.summary}\n`);
  out.push("**Kept** in what-i-know.md:");
  out.push(...(done.kept.length ? done.kept.map((k) => `- line ${k.line}, since ${k.from}: ${q(k.text)}. Why: ${k.why || "-"}${k.evidence?.length ? ` (${k.evidence.join("; ")})` : ""}`) : ["- nothing new"]));
  out.push("\n**No longer true** (marked until, kept):");
  out.push(...(done.retired.length ? done.retired.map((r) => `- line ${r.line}, until ${r.until}: ${q(r.text)}. Why: ${r.why || "-"}`) : ["- nothing"]));
  out.push("\n**Dropped**:");
  out.push(...(done.dropped.length ? done.dropped.map((d) => `- ${d.what}. Why: ${d.why || "-"}`) : ["- nothing"]));
  if (done.skills.length) out.push("\n**New skills**:", ...done.skills.map((s) => `- ${s.path}. Why: ${s.why}`));
  out.push(`\n**Soul**: ${done.soul ? `proposed a change in soul-proposal.md (waits for Anoop's yes; soul.md unchanged)` : "no change proposed"}.\n`);
  if (!existsSync(dreamsFile)) writeFileSync(dreamsFile, "# Dreams\n\nWhat each night's tidy-up kept, dropped, and why. Dated.\n");
  appendFileSync(dreamsFile, out.join("\n"));

  const summary = `kept ${done.kept.length}, retired ${done.retired.length}, dropped ${done.dropped.length}, skills ${done.skills.length}${done.soul ? ", soul proposal" : ""}`;
  log({ what: "dreamt", day: today, days, summary });
  return { wrote: true, summary, ...done };
}
