import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync, utimesSync, existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendDiary, capped, dueRollups, isoWeek, parseFacts, updateFacts, noteWrong, writeSkill, CAPS, FACTS_HEAD } from "../house/memory.mjs";
import { diary } from "../house/live.mjs";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-mem-"));

test("the Diary only grows: a heading once, then lines with times, never rewritten", () => {
  const d = tmp();
  const at = new Date(2026, 10, 23, 9, 5);
  const f = appendDiary(d, 'Anoop asked: "hello"', at);
  const first = readFileSync(f, "utf8");
  assert.match(first, /^# Diary, Monday, 23 November 2026\n\n- 09:05 Anoop asked: "hello"\n$/);
  appendDiary(d, "did: ls\nwith a newline", new Date(2026, 10, 23, 9, 6));
  const second = readFileSync(f, "utf8");
  assert.ok(second.startsWith(first), "earlier lines are untouched");
  assert.match(second, /- 09:06 did: ls with a newline\n$/);
  assert.ok(f.endsWith("2026-11-23.md"));
  // the live view reads it, and leaves the roll-ups beside it alone
  writeFileSync(join(d, "2026-11-23-day.md"), "# roll-up\n- not a diary line\n");
  assert.deepEqual(diary(d).entries, ['09:05 Anoop asked: "hello"', "09:06 did: ls with a newline"]);
});

test("a changed fact keeps its old line, marked until, and gets a new one", () => {
  const f = join(tmp(), "what-i-know.md");
  writeFileSync(f, FACTS_HEAD + "\n- 2026-11-22: Anoop is moving to Portugal on 7 December.\n- 2026-11-22: Anoop lives in Springfield.\n");
  const on = new Date(2026, 10, 23);
  const r = updateFacts(f, { fact: "Anoop has paused the move to Portugal.", retire: "moving to portugal", on });
  assert.equal(r.ok, true);
  const facts = parseFacts(readFileSync(f, "utf8"));
  assert.deepEqual(
    facts.map((x) => [x.from, x.until, x.text]),
    [
      ["2026-11-22", "2026-11-23", "Anoop is moving to Portugal on 7 December."],
      ["2026-11-22", null, "Anoop lives in Springfield."],
      ["2026-11-23", null, "Anoop has paused the move to Portugal."],
    ],
  );
  // an unclear retire changes nothing and says which lines it could mean
  const before = readFileSync(f, "utf8");
  const bad = updateFacts(f, { fact: "x", retire: "anoop", on });
  assert.equal(bad.ok, false);
  assert.equal(bad.candidates.length, 2);
  assert.equal(readFileSync(f, "utf8"), before);
  // a retired fact can't be retired again; the same fact twice is kept once
  assert.equal(updateFacts(f, { retire: "7 december", on }).ok, false);
  assert.equal(updateFacts(f, { fact: "Anoop lives in Springfield.", on }).already, "Anoop lives in Springfield.");
});

test("soul and profile are capped by code, with a visible note, never silently cut", () => {
  const small = "# Who I am\n\nshort\n";
  assert.deepEqual(capped("soul.md", small), { content: small, over: false });
  const big = "# Who I am\n\n" + Array.from({ length: 200 }, (_, i) => `- line ${i} of the soul, said plainly.`).join("\n");
  const c = capped("soul.md", big);
  assert.equal(c.over, true);
  assert.ok(c.content.length <= CAPS["soul.md"].max, `${c.content.length} within the cap`);
  assert.match(c.content, /\[Glass House: soul\.md is [\d,]+ characters, over its cap of 3,000\. Only the first [\d,]+ are shown here/);
  assert.ok(c.content.startsWith("# Who I am"));
  const p = capped("about-anoop.md", "x\n".repeat(2500));
  assert.match(p.content, /over its cap of 4,000/);
  // log-like files keep their newest part and their heading
  const log = "# Dreams\n\n" + Array.from({ length: 300 }, (_, i) => `- night ${i}`).join("\n");
  const l = capped("dreams.md", log);
  assert.ok(l.content.startsWith("# Dreams\n\n[Glass House: dreams.md"));
  assert.ok(l.content.endsWith("- night 299"));
});

test("ISO weeks", () => {
  assert.equal(isoWeek(new Date(2026, 10, 23)), "2026-W48"); // a Monday
  assert.equal(isoWeek(new Date(2026, 10, 29)), "2026-W48"); // its Sunday
  assert.equal(isoWeek(new Date(2026, 10, 22)), "2026-W47");
  assert.equal(isoWeek(new Date(2027, 0, 1)), "2026-W53");
  assert.equal(isoWeek(new Date(2026, 0, 1)), "2026-W01");
});

test("roll-ups due: past days without one, their week and month; a missed night is caught up", () => {
  const d = tmp();
  for (const n of ["2026-11-20", "2026-11-22", "2026-11-23"]) writeFileSync(join(d, `${n}.md`), "# x\n- 09:00 a\n");
  const now = new Date(2026, 10, 23, 2, 30);
  const due = dueRollups(d, now);
  assert.deepEqual(due.days.map((x) => x.day), ["2026-11-20", "2026-11-22"]); // today is not over
  assert.deepEqual(due.weeks, ["2026-W47"]);
  assert.deepEqual(due.months, ["2026-11"]);
  for (const x of due.days) writeFileSync(x.out, "r");
  writeFileSync(join(d, "2026-W47.md"), "w");
  writeFileSync(join(d, "2026-11.md"), "m");
  assert.deepEqual(dueRollups(d, now).days, []);
  // a Diary changed after its roll-up is due again
  const t = Date.now() / 1000;
  utimesSync(join(d, "2026-11-22-day.md"), t - 100, t - 100);
  utimesSync(join(d, "2026-11-22.md"), t, t);
  assert.deepEqual(dueRollups(d, now).days.map((x) => x.day), ["2026-11-22"]);
  // three days later (the computer was off): the 23rd is due, and its week, W48
  const later = dueRollups(d, new Date(2026, 10, 26, 8));
  assert.deepEqual(later.days.map((x) => x.day), ["2026-11-22", "2026-11-23"]);
  assert.deepEqual(later.weeks, ["2026-W47", "2026-W48"]);
});

test("a mistake gets a dated line; a skill it writes says where it came from", () => {
  const d = tmp();
  const wrong = join(d, "things-i-got-wrong.md");
  const at = new Date(2026, 10, 23, 14, 2);
  noteWrong(wrong, join(d, "Diary"), "Sent the wrong file", "send-back", at);
  assert.match(readFileSync(wrong, "utf8"), /\n- 2026-11-23 14:02 \(send-back\): Sent the wrong file\n$/);
  assert.match(readFileSync(join(d, "Diary", "2026-11-23.md"), "utf8"), /14:02 got wrong \(send-back\): Sent the wrong file/);
  mkdirSync(join(d, "how-to"));
  const p = writeSkill(join(d, "how-to"), join(d, "Diary"), { name: "Check The File", description: "Before sending: check it", body: "1. Open it." }, "sent the wrong file twice", at);
  assert.equal(p, "Me/how-to/check-the-file/SKILL.md");
  const s = readFileSync(join(d, "how-to", "check-the-file", "SKILL.md"), "utf8");
  assert.match(s, /^---\nname: check-the-file\ndescription: Before sending - check it\nsource: me, 2026-11-23, from things-i-got-wrong.md\n---/);
  assert.throws(() => writeSkill(join(d, "how-to"), null, { name: "check-the-file", body: "x" }, "again"), /already exists/);
});

test("the fact's date is the code's: a date the model put in the text is dropped; a past day can be given", () => {
  const f = join(tmp(), "what-i-know.md");
  writeFileSync(f, FACTS_HEAD + "\n- 2026-11-20: The app is called Tide.\n");
  const r = updateFacts(f, { fact: "2026-11-23: The app is called Ebb.", retire: "called tide", on: "2026-11-22" });
  assert.equal(r.ok, true);
  assert.match(readFileSync(f, "utf8"), /- 2026-11-20 until 2026-11-22: The app is called Tide\.\n- 2026-11-22: The app is called Ebb\.\n$/);
  assert.equal(updateFacts(f, { fact: "x", on: "yesterday" }).ok, false);
  const same = updateFacts(f, { fact: "The app is called Ebb.", retire: "called ebb", on: "2026-11-23" });
  assert.equal(same.same, "The app is called Ebb.");
  assert.equal(parseFacts(readFileSync(f, "utf8")).filter((x) => !x.until).length, 0);
});

test("the soul's note sends it to Anoop; the profile's asks it to shorten", () => {
  assert.match(capped("soul.md", "s\n".repeat(2000)).content, /Tell Anoop; it changes only with his yes\.\]$/);
  assert.match(capped("about-anoop.md", "p\n".repeat(3000)).content, /Shorten it to fit\.\]$/);
});

test("a long day is cut to what was asked and said, failures kept, steps counted", async () => {
  const { fitDiary } = await import("../house/nightly.mjs");
  const day = ["# Diary", "", ...Array.from({ length: 400 }, (_, i) => (i % 4 ? `- 10:${String(i % 60).padStart(2, "0")} did: ls ${"x".repeat(80)}` : `- 10:00 Anoop asked: "q${i}"`)), "- 11:00 failed: cat nope"];
  const out = fitDiary(day.join("\n"), 8000);
  assert.ok(out.length <= 8100);
  assert.match(out, /Anoop asked: "q396"/);
  assert.match(out, /failed: cat nope/);
  assert.match(out, /\(301 steps not shown; the failed ones are kept above\.\)/);
});

test("a stale fact by line: only a current fact, never before it began", async () => {
  const { retireLine } = await import("../house/memory.mjs");
  const f = join(tmp(), "k.md");
  writeFileSync(f, "# What I know\n\n- 2026-11-20: A.\n- 2026-11-20 until 2026-11-21: B.\n");
  assert.equal(retireLine(f, 1, "2026-11-23").ok, false);
  assert.equal(retireLine(f, 4, "2026-11-23").ok, false);
  assert.equal(retireLine(f, 3, "2026-11-19").ok, false);
  assert.equal(retireLine(f, 3, "2026-11-22").ok, true);
  assert.match(readFileSync(f, "utf8"), /- 2026-11-20 until 2026-11-22: A\.\n/);
});

test("the dream's plan is cleaned before code applies it; dream days and days to read", async () => {
  const { cleanPlan, dreamDays, daysToRead, parseJson } = await import("../house/dream.mjs");
  const p = cleanPlan(
    parseJson('```json\n{"promote":[{"fact":"A","since":"2030-01-01"},{"fact":""}],"retire":[{"line":"3","until":"x"},{"line":-1}],"skills":[{"name":"s","body":""}],"soul_proposal":{"change":"be brief","why":"w"},"extra":1}\n```'),
    "2026-11-23",
  );
  assert.deepEqual(p.promote.map((x) => [x.fact, x.since]), [["A", "2026-11-23"]]);
  assert.deepEqual(p.retire.map((x) => [x.line, x.until]), [[3, "2026-11-23"]]);
  assert.equal(p.skills.length, 0);
  assert.equal(p.soul.change, "be brief");
  assert.deepEqual(dreamDays("# Dreams\n\n## 2026-11-21 (x)\n## 2026-11-22 (y)\n"), ["2026-11-21", "2026-11-22"]);
  const d = tmp();
  for (const n of ["2026-11-10.md", "2026-11-20.md", "2026-11-22.md", "2026-11-22-day.md", "2026-11-23.md"]) writeFileSync(join(d, n), "x");
  assert.deepEqual(daysToRead(d, "2026-11-22", "2026-11-23"), ["2026-11-22", "2026-11-23"]);
  assert.deepEqual(daysToRead(d, null, "2026-11-23"), ["2026-11-20", "2026-11-22", "2026-11-23"]);
});

test("memory check: sources carry their file and line; a citation is checked on disk", async () => {
  const { sources, citedLine } = await import("../house/memory-check.mjs");
  const d = tmp();
  mkdirSync(join(d, "Me"));
  mkdirSync(join(d, "Diary"));
  mkdirSync(join(d, "Sessions"));
  writeFileSync(join(d, "Me/what-i-know.md"), FACTS_HEAD + "\n- 2026-11-22: Anoop lives in Springfield.\n");
  writeFileSync(join(d, "Diary/2026-11-22.md"), '# Diary\n\n- 20:47 Anoop asked: "i currently live in Springfield MI" [Sessions/x.jsonl]\n- 20:47 did: ls\n- 21:40 Anoop asked: "Reply with just: ok"\n');
  writeFileSync(join(d, "Sessions/x.jsonl"), '{"type":"session"}\n{"type":"message","timestamp":"2026-11-23T01:47:00Z","message":{"role":"user","content":[{"type":"text","text":"i currently live in Springfield MI"}]}}\n');
  const s = sources(d);
  assert.deepEqual(s.facts.map((x) => [x.file, x.line]), [["Me/what-i-know.md", 7]]);
  assert.deepEqual(s.diary.map((x) => [x.file, x.line]), [["Diary/2026-11-22.md", 3]]); // not the step, not the test chatter
  assert.deepEqual(s.sessions.map((x) => [x.file, x.line]), [["Sessions/x.jsonl", 2]]);
  assert.equal(citedLine(d, "Diary/2026-11-22.md", 3).text.slice(0, 8), "- 20:47 ");
  assert.equal(citedLine(d, `${d}/Me/what-i-know.md`, 7).file, "Me/what-i-know.md");
  assert.equal(citedLine(d, "Diary/2026-11-22.md", 99), null);
  assert.equal(citedLine(d, "../../etc/passwd", 1), null);
});
