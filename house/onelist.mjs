// One list underneath (Stage 12, OL-1): every item the apps show, tagged chat, mail or log, read
// from its files at every call. Nothing here is kept between calls, so there is nothing that could
// drift from the files: the Mac and the phone (the same page) are two views of whatever is on disk.
//
//   chat  the conversation open now: pi's session file (his words, its replies, the runs it began)
//   mail  its mailbox to him: Desktop/Mail/<id>.md (house/mailbox.mjs)
//   log   what happened around it: the Diary's day files (Diary/YYYY-MM-DD.md, every step, wake,
//         watch and reply with its time) and the house's own log for what the Diary doesn't hold
//         (he arrived; a file landed in Inbox)
//
// Every item names the file (and line) it came from, so a check can set the list against the files.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { listMail } from "./mailbox.mjs";
import { branch, readEntries, textOf } from "./sessions.mjs";

const list = (dir) => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};
const read = (f) => {
  try {
    return readFileSync(f, "utf8");
  } catch {
    return "";
  }
};
const WOKE = /^\[woke:\s*([^\]]*)\]/;

// ---------------------------------------------------------------- chat
export function chatItems(sessionFile) {
  if (!sessionFile) return [];
  const out = [];
  const where = `Sessions/${basename(sessionFile)}`;
  for (const e of branch(readEntries(sessionFile))) {
    if (e.type !== "message") continue;
    const m = e.message || {};
    const text = textOf(m.content).trim();
    if (!text) continue;
    if (m.role === "user") {
      const woke = text.match(WOKE);
      out.push(woke ? { kind: "chat", who: "woke", at: e.timestamp, text: woke[1].trim(), id: e.id, from: where } : { kind: "chat", who: "me", at: e.timestamp, text, id: e.id, from: where });
    } else if (m.role === "assistant") out.push({ kind: "chat", who: "it", at: e.timestamp, text, id: e.id, from: where });
  }
  return out;
}

// ---------------------------------------------------------------- mail
export function mailItems(mailDir) {
  return listMail(mailDir).map((m) => ({ kind: "mail", id: m.id, at: m.at, subject: m.subject, text: m.first, files: m.files, read: !!m.read, from: `Mail/${m.id}.md` }));
}

// ---------------------------------------------------------------- log
// A Diary line is "- HH:MM words [Sessions/<file>]" in the day's file; its time is that day's local
// clock (the house writes it with the computer's own time zone, and reads it the same way).
const DIARY_LINE = /^\s*[-*]\s+(\d{1,2}):(\d{2})\s+(.*)$/;
export function diaryItems(diaryDir) {
  const out = [];
  for (const name of list(diaryDir).filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))) {
    const day = name.slice(0, 10);
    const [y, mo, d] = day.split("-").map(Number);
    read(join(diaryDir, name))
      .split("\n")
      .forEach((line, i) => {
        const m = line.match(DIARY_LINE);
        if (!m) return;
        const at = new Date(y, mo - 1, d, Number(m[1]), Number(m[2]));
        const conv = m[3].match(/\s*\[(Sessions\/[^\]]+)\]\s*$/);
        const text = m[3].replace(/\s*\[Sessions\/[^\]]+\]\s*$/, "").trim();
        out.push({ kind: "log", what: logKind(text), at: at.toISOString(), text, conversation: conv ? conv[1] : null, from: `Diary/${name}:${i + 1}`, seq: i });
      });
  }
  return out;
}

// What sort of line it is, from how the house writes it (house/pi-ext/memory.ts, house/wake.mjs).
export function logKind(text) {
  const t = String(text);
  if (/^woke\b/.test(t)) return "wake";
  if (/^watched\b/.test(t)) return "watch";
  if (/^(did|failed):/.test(t)) return "step";
  if (/^said:/.test(t)) return "said";
  if (/^started on my own/.test(t)) return "wake";
  if (/^arrived:/.test(t)) return "arrival";
  if (/^landed in Inbox:/.test(t)) return "inbox";
  return "note";
}

// The house's own log: "[ISO] arrived: …" and "[ISO] landed in Inbox: …" (written by the house as
// they happen). The rest of that log is the house talking to itself and stays out.
const HOUSE_LINE = /^\[(\d{4}-\d{2}-\d{2}T[\d:.]+Z)\]\s+((?:arrived|landed in Inbox):\s.*)$/;
export function houseLogItems(logFile) {
  if (!logFile) return [];
  const out = [];
  read(logFile)
    .split("\n")
    .forEach((line, i) => {
      const m = line.match(HOUSE_LINE);
      if (m) out.push({ kind: "log", what: logKind(m[2]), at: m[1], text: m[2], from: `${basename(logFile)}:${i + 1}`, seq: i });
    });
  return out;
}

// ---------------------------------------------------------------- the list
const newestFirst = (a, b) => String(b.at).localeCompare(String(a.at)) || (b.seq ?? 0) - (a.seq ?? 0);
const matches = (words) => (it) => {
  const hay = `${it.text || ""} ${it.subject || ""} ${(it.files || []).join(" ")}`.toLowerCase();
  return words.every((w) => hay.includes(w));
};

// The whole list, or one kind of it. `q` keeps items holding every word; `limit` cuts the log
// (the newest first). Chat comes in the order it was said; mail and log newest first.
export function oneList({ sessionFile, mailDir, diaryDir, houseLog }, { kind = null, q = "", limit = 400 } = {}) {
  const want = (k) => !kind || kind === k;
  const words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const keep = words.length ? matches(words) : () => true;
  const chat = want("chat") ? chatItems(sessionFile).filter(keep) : [];
  const allMail = mailItems(mailDir); // unread is counted over every message, whatever is asked
  const mail = want("mail") ? allMail.filter(keep) : [];
  const logAll = want("log") ? [...diaryItems(diaryDir), ...houseLogItems(houseLog)].filter(keep).sort(newestFirst) : [];
  const log = logAll.slice(0, limit);
  return {
    items: [...chat, ...mail, ...log],
    counts: { chat: chat.length, mail: mail.length, log: logAll.length },
    unread: allMail.filter((m) => !m.read).length,
    more: logAll.length > log.length,
  };
}
