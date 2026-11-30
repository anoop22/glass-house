// Stage 12: one list underneath (OL-1, OL-7, OL-10) and short names (OL-9), from files only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { oneList, logKind } from "../house/onelist.mjs";
import { deliver, markRead } from "../house/mailbox.mjs";
import { cleanTitle, nameConversation, needsTitle, readTitle, titleFile } from "../house/titles.mjs";
import { summary } from "../house/sessions.mjs";

let n = 0;
const entry = (role, text, at, parent) => ({ type: "message", id: `e${++n}`, parentId: parent, timestamp: at, message: { role, content: [{ type: "text", text }] } });
function session(dir, turns) {
  const f = join(dir, `2026-11-23T10-00-00-000Z_${Math.random().toString(16).slice(2)}.jsonl`);
  const lines = [{ type: "session", id: "s", timestamp: "2026-11-23T10:00:00.000Z" }];
  let parent;
  for (const [role, text, at] of turns) {
    const e = entry(role, text, at, parent);
    parent = e.id;
    lines.push(e);
  }
  writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return f;
}

function house() {
  const root = mkdtempSync(join(tmpdir(), "gh-list-"));
  const dirs = { sessions: join(root, "Sessions"), mail: join(root, "Mail"), diary: join(root, "Diary") };
  for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true });
  writeFileSync(
    join(dirs.diary, "2026-11-23.md"),
    "# Diary, Monday 23 November 2026\n\n- 08:00 woke (the morning check-in, 8:00): speak — morning\n- 08:00 started on my own: the morning check-in, 8:00 [Sessions/a.jsonl]\n- 08:01 did: read /Users/lume/Desktop/Inbox/name-for-the-digest.md\n- 08:01 said: \"Good morning.\"\n",
  );
  writeFileSync(join(dirs.diary, "2026-11-22.md"), "# Diary\n\n- 23:59 did: ls ~/Desktop\n");
  writeFileSync(join(dirs.diary, "2026-W48.md"), "- 09:00 a roll-up, not a day\n");
  const log = join(root, "glass-house.log");
  writeFileSync(log, "Glass House on http://x (pid 1)\n[2026-11-23T13:05:00.000Z] arrived: Anoop opened the phone app; last here 2026-11-23T12:33:00.000Z (32 min away)\n[2026-11-23T13:06:00.000Z] landed in Inbox: weekly.md\n[2026-11-23T13:07:00.000Z] wake decided: inbox: work: something\n");
  const file = session(dirs.sessions, [
    ["user", "[woke: the morning check-in, 8:00]\n\nYou started this run yourself…", "2026-11-23T13:00:00.000Z"],
    ["assistant", "Good morning.", "2026-11-23T13:00:05.000Z"],
    ["user", "What is the key takeaway?", "2026-11-23T13:01:00.000Z"],
    ["assistant", "The ui-refactor.", "2026-11-23T13:01:10.000Z"],
  ]);
  return { root, dirs, log, file, where: { sessionFile: file, mailDir: dirs.mail, diaryDir: dirs.diary, houseLog: log } };
}

test("one list: every item tagged chat, mail or log, each naming the file and line it came from", () => {
  const h = house();
  const src = join(h.root, "weekly-23-nov.md");
  writeFileSync(src, "the digest\n");
  const m = deliver(h.dirs.mail, { subject: "Glass House Weekly", body: "Here is your digest of recent activity.", files: [src] });
  const r = oneList(h.where);
  const kinds = new Set(r.items.map((i) => i.kind));
  assert.deepEqual([...kinds].sort(), ["chat", "log", "mail"]);
  for (const it of r.items) assert.ok(it.from && it.at, `${it.kind} item names its file and time`);

  const chat = r.items.filter((i) => i.kind === "chat");
  assert.deepEqual(chat.map((c) => c.who), ["woke", "it", "me", "it"]);
  assert.equal(chat[0].text, "the morning check-in, 8:00");

  const mail = r.items.find((i) => i.kind === "mail");
  assert.equal(mail.id, m.id);
  assert.deepEqual(mail.files, ["weekly-23-nov.md"]);
  assert.equal(r.unread, 1);
  markRead(h.dirs.mail, m.id);
  assert.equal(oneList(h.where).unread, 0, "read is read from the file, nothing kept");

  const log = r.items.filter((i) => i.kind === "log");
  // 4 Diary lines today, 1 yesterday, the roll-up left out; 2 lines from the house's log, its chatter left out
  assert.equal(log.length, 7);
  assert.ok(log.every((l, i) => i === 0 || l.at <= log[i - 1].at), "newest first");
  assert.equal(log.at(-1).text, "did: ls ~/Desktop");
  const line = log.find((l) => l.text.startsWith("did: read"));
  assert.equal(line.from, "Diary/2026-11-23.md:5");
  assert.equal(readFileSync(join(h.dirs.diary, "2026-11-23.md"), "utf8").split("\n")[4].includes(line.text), true);
  assert.equal(log.find((l) => l.what === "arrival").text.includes("32 min away"), true);
  assert.equal(log.find((l) => l.what === "inbox").text, "landed in Inbox: weekly.md");
  assert.equal(log.find((l) => l.text.startsWith("started on my own")).conversation, "Sessions/a.jsonl");
});

test("the same files give the same list, every time (nothing of its own to drift)", () => {
  const h = house();
  const a = JSON.stringify(oneList(h.where));
  const b = JSON.stringify(oneList(h.where));
  assert.equal(a, b);
  // a new line on disk is in the next read, and nowhere else
  writeFileSync(join(h.dirs.diary, "2026-11-23.md"), readFileSync(join(h.dirs.diary, "2026-11-23.md"), "utf8") + "- 09:30 did: echo new\n");
  assert.equal(oneList(h.where, { kind: "log" }).items[0].text, "did: echo new");
});

test("one kind at a time, and a plain search over the log", () => {
  const h = house();
  const log = oneList(h.where, { kind: "log" });
  assert.ok(log.items.every((i) => i.kind === "log"));
  const hit = oneList(h.where, { kind: "log", q: "NAME-for digest" });
  assert.deepEqual(hit.items.map((i) => i.text), ["did: read /Users/lume/Desktop/Inbox/name-for-the-digest.md"]);
  assert.equal(oneList(h.where, { kind: "log", q: "nothing like this" }).items.length, 0);
  assert.equal(oneList(h.where, { kind: "log", limit: 2 }).items.length, 2);
  assert.equal(oneList(h.where, { kind: "log", limit: 2 }).more, true);
});

test("each log line knows what sort it is", () => {
  assert.equal(logKind("woke (x landed in my Inbox): work — y"), "wake");
  assert.equal(logKind("watched Gmail: worth telling — z"), "watch");
  assert.equal(logKind("did: read a"), "step");
  assert.equal(logKind("failed: bash x"), "step");
  assert.equal(logKind("said: \"hi\""), "said");
  assert.equal(logKind("arrived: Anoop opened the Mac app"), "arrival");
});

test("short names: once a conversation has a few turns, a cheap model names it, kept beside the session", async () => {
  const h = house();
  assert.equal(needsTitle(h.file), true);
  assert.equal(summary(h.file).title, "the morning check-in, 8:00", "until named: why it woke, not the instructions");
  let asked = "";
  const title = await nameConversation(h.file, async (p) => ((asked = p), { text: '"Morning check-in."\n' }));
  assert.equal(title, "Morning check-in");
  assert.match(asked, /\(it woke by itself: the morning check-in, 8:00\)/);
  assert.match(asked, /Anoop: What is the key takeaway\?/);
  assert.equal(readFileSync(titleFile(h.file), "utf8"), "Morning check-in\n");
  assert.equal(readTitle(h.file), "Morning check-in");
  assert.equal(summary(h.file).title, "Morning check-in");
  assert.equal(needsTitle(h.file), false, "named once");
  assert.equal(await nameConversation(h.file, async () => ({ text: "Other" })), null);
  rmSync(titleFile(h.file));
  assert.equal(existsSync(titleFile(h.file)), false);
  assert.equal(needsTitle(h.file), true, "delete the name and it is named again");
  const short = session(h.dirs.sessions, [["user", "hi", "2026-11-23T13:00:00.000Z"], ["assistant", "Hello", "2026-11-23T13:00:01.000Z"]]);
  assert.equal(needsTitle(short), false, "two turns is too few");
});

test("a model's answer made into a short title", () => {
  assert.equal(cleanTitle("Title: Weekly digest"), "Weekly digest");
  assert.equal(cleanTitle("**Gmail watch updates**"), "Gmail watch updates");
  assert.equal(cleanTitle("one two three four five six seven eight"), "one two three four five six");
  assert.equal(cleanTitle("   \n"), null);
});
