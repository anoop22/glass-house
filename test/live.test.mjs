import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { journey, now, diary, changed, skills, snapshots, liveView } from "../house/live.mjs";
import { render } from "../page/live.js";

const tmp = () => mkdtempSync(join(tmpdir(), "gh-live-"));
const line = (o) => JSON.stringify(o) + "\n";

test("the journey's dot is on the first step not ticked, or on a step marked (here)", () => {
  const d = tmp();
  writeFileSync(join(d, "j.md"), "Goal: First dollar\n- [x] Build it\n- [ ] TestFlight\n- [ ] Review\n");
  const j = journey(join(d, "j.md"));
  assert.equal(j.goal, "First dollar");
  assert.deepEqual(j.steps.map((s) => [s.name, s.done, s.here]), [["Build it", true, false], ["TestFlight", false, true], ["Review", false, false]]);
  writeFileSync(join(d, "j.md"), "- [x] A\n- [ ] B\n- [ ] C (here)\n");
  assert.equal(journey(join(d, "j.md")).steps.find((s) => s.here).name, "C");
  assert.equal(journey(join(d, "none.md")), null);
});

test("now: the latest conversation's last request and its latest step", () => {
  const d = tmp();
  const old = join(d, "a.jsonl");
  writeFileSync(old, line({ type: "message", timestamp: "2026-11-01T00:00:00Z", message: { role: "user", content: "old" } }));
  utimesSync(old, new Date("2026-11-01"), new Date("2026-11-01"));
  writeFileSync(
    join(d, "b.jsonl"),
    line({ type: "session", id: "b" }) +
      line({ type: "message", timestamp: "2026-11-23T01:00:00Z", message: { role: "user", content: [{ type: "text", text: "Make a list" }] } }) +
      line({ type: "message", timestamp: "2026-11-23T01:00:05Z", message: { role: "assistant", content: [{ type: "toolCall", name: "write", arguments: { path: "list.md" } }] } }) +
      '{"type":"message","half',
  );
  const n = now(d, true);
  assert.equal(n.session.file, "b.jsonl");
  assert.equal(n.request.text, "Make a list");
  assert.equal(n.step.line, "write list.md");
  assert.equal(n.working, true);
});

test("diary, changed files, skills and snapshots come from their folders; nothing is made up", () => {
  const d = tmp();
  mkdirSync(join(d, "Diary"));
  mkdirSync(join(d, "Sessions"));
  writeFileSync(join(d, "Sessions", "x.jsonl"), "");
  assert.equal(diary(join(d, "Diary")), null);
  writeFileSync(join(d, "Diary", "2026-11-23.md"), "# 23 Nov\n- 07:10 finished launch plan\n- 09:30 made 6 screenshots\n");
  assert.deepEqual(diary(join(d, "Diary")).entries, ["07:10 finished launch plan", "09:30 made 6 screenshots"]);
  assert.ok(!changed(d).some((f) => f.path.startsWith("Sessions")));
  mkdirSync(join(d, "how-to", "asc"), { recursive: true });
  writeFileSync(join(d, "how-to", "asc", "SKILL.md"), "---\nname: asc-cli\ndescription: App Store Connect\nsource: github.com/x/asc\n---\nbody");
  assert.deepEqual(skills(join(d, "how-to")).map((s) => [s.name, s.source]), [["asc-cli", "github.com/x/asc"]]);
  assert.equal(snapshots(join(d, "none.json")), null);
  writeFileSync(join(d, "s.json"), JSON.stringify({ listed: "t", snapshots: [{ name: "n1", at: "2026-11-23T03:30:00Z" }] }));
  assert.equal(snapshots(join(d, "s.json")).latest.name, "n1");
});

test("the page draws the same thing from the same answer, and no spend or waiting it does not have", () => {
  const d = tmp();
  const cfg = { me: null, sessions: d, diary: join(d, "D"), work: d, skills: join(d, "S"), downloads: join(d, "X"), snapshotsFile: join(d, "s.json") };
  const a = liveView(cfg);
  for (const mode of ["wall", "full", "cards"]) {
    assert.equal(render(a, mode), render(structuredClone(a), mode));
    assert.ok(!/\$|waiting/i.test(render(a, mode)));
  }
});
