// Its mailbox to Anoop (SF-16): plain files, unread until opened, files beside each message.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliver, listMail, mailFile, markRead, openMessage, readMail, unread } from "../house/mailbox.mjs";
import { Wake } from "../house/wake.mjs";
import { SEED } from "../house/checkins.mjs";
import { mkdirSync } from "node:fs";

test("a message is a plain file; its files are copied beside it; opening it marks it read", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-mail-"));
  const src = join(dir, "..", `report-${Date.now()}.txt`);
  writeFileSync(src, "the report\n");
  const m = deliver(join(dir, "Mail"), { subject: "Your report", body: "Here it is.\n\n**Done.**", from: "pi, in a run", files: [src] });
  const mail = join(dir, "Mail");
  const raw = readFileSync(join(mail, `${m.id}.md`), "utf8");
  assert.match(raw, /^subject: Your report\nat: /);
  assert.match(raw, /\n\nHere it is\./);
  assert.equal(unread(mail), 1);
  assert.equal(listMail(mail)[0].first, "Here it is. Done.");
  writeFileSync(src, "changed later\n");
  assert.equal(readFileSync(mailFile(mail, m.id, m.files[0]), "utf8"), "the report\n", "what he gets is what was sent");
  assert.equal(mailFile(mail, m.id, "../../etc/passwd"), null);
  assert.equal(mailFile(mail, "../x", "a"), null);
  markRead(mail, m.id);
  assert.ok(readMail(mail, m.id).read);
  assert.equal(unread(mail), 0);
});

test("a run of its own that speaks lands in the mailbox, and a notice for his phone opens that message", () => {
  const dir = mkdtempSync(join(tmpdir(), "gh-wakemail-"));
  const cfg = { data: dir, checkinsFile: join(dir, "c.txt"), diary: join(dir, "Diary"), me: join(dir, "Me"), waiting: join(dir, "W"), inbox: join(dir, "In"), wallet: join(dir, "Wa"), modelsResolved: join(dir, "m.json"), mail: join(dir, "Mail") };
  for (const d of [cfg.diary, cfg.me, cfg.waiting, cfg.inbox]) mkdirSync(d, { recursive: true });
  writeFileSync(cfg.checkinsFile, SEED);
  const w = new Wake({ cfg, isBusy: () => true, startRun: async () => ({}), houseSays: () => {}, freshConversation: async () => {}, wallet: () => ({ ok: true }), runWatch: async () => null });
  w.log = () => {};
  w.selfRun = { reason: "morning", words: "the morning check-in, 8:00", subject: "Morning check-in", at: Date.now() };
  w.runEnded({ reply: "Overnight I finished the roll-ups. One thing needs you: the soul change.", file: "/x/Sessions/s.jsonl", startedAt: Date.now() });
  const [m] = listMail(cfg.mail);
  assert.equal(m.subject, "Morning check-in");
  assert.equal(m.conversation, "/x/Sessions/s.jsonl");
  const [n] = w.notices(0);
  assert.equal(n.mail, m.id);
  assert.equal(n.title, "Morning check-in");
  // the same message seen again (the folder's watch) is not a second notice
  w.mailArrived(m);
  assert.equal(w.notices(0).length, 1);
});

test("opening a message says whether anything changed: only a first opening does", () => {
  const mail = join(mkdtempSync(join(tmpdir(), "gh-open-")), "Mail");
  const m = deliver(mail, { subject: "Research: codemode", body: "Bottom line…", files: [] });
  const first = openMessage(mail, m.id);
  assert.equal(first.changed, true, "unread until now: the count changes, so the pages are told");
  assert.ok(first.message.read);
  const again = openMessage(mail, m.id);
  // 30 Nov: telling the pages on every opening had an open message fetch itself again, and so tell
  // them again, every 0.35 s; on the phone it jumped back to its top as he scrolled
  assert.equal(again.changed, false, "already read: nothing to tell, so no page draws it again");
  assert.equal(again.message.read, first.message.read);
  assert.equal(openMessage(mail, "no-such-message"), null);
});
