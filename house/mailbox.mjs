// Its mailbox to Anoop (SF-16): messages from it to him, read in the Glass House app on the Mac
// and the phone (the same page). No email: his choice, 23 Nov ("dont use email to send me updates
// please! the iphone app can be used to send me "emails" as updates").
//
// Plain files on its Desktop, so they survive restarts and the live view can count them:
//   Mail/<id>.md          a few header lines, a blank line, then the message in markdown
//   Mail/<id>/<file>      the files sent with it
// Header lines: "subject:", "at:", "from:" (what sent it: a run of his, its own wake, a watch),
// "conversation:" (the Sessions file it came from), "files:", and "read:" once he has opened it.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { consoleLine } from "./console.mjs";

const HEAD = ["subject", "at", "from", "conversation", "files", "read"];

export function parseMail(text) {
  const s = String(text);
  const cut = s.indexOf("\n\n");
  const head = cut >= 0 ? s.slice(0, cut) : s;
  const body = cut >= 0 ? s.slice(cut + 2) : "";
  const m = {};
  for (const line of head.split("\n")) {
    const i = line.indexOf(":");
    if (i > 0 && HEAD.includes(line.slice(0, i).trim())) m[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { subject: m.subject || "(no subject)", at: m.at || null, from: m.from || "", conversation: m.conversation || null, files: m.files ? m.files.split(" | ").filter(Boolean) : [], read: m.read || null, body };
}

function format(m) {
  const lines = [`subject: ${m.subject.replace(/\s+/g, " ").trim()}`, `at: ${m.at}`];
  if (m.from) lines.push(`from: ${m.from.replace(/\s+/g, " ")}`);
  if (m.conversation) lines.push(`conversation: ${m.conversation}`);
  if (m.files?.length) lines.push(`files: ${m.files.join(" | ")}`);
  if (m.read) lines.push(`read: ${m.read}`);
  return `${lines.join("\n")}\n\n${m.body.trim()}\n`;
}

const write = (dir, id, m) => {
  const f = join(dir, `${id}.md`);
  writeFileSync(f + ".tmp", format(m));
  renameSync(f + ".tmp", f);
};

// A new message. Files are copied in beside it (what he gets is what was sent, even if the
// originals change later). Returns its id and header.
export function deliver(dir, { subject, body, from = "", conversation = null, files = [] }) {
  mkdirSync(dir, { recursive: true });
  consoleLine(`Mail: “${String(subject || "").slice(0, 100)}”${files.length ? ` with ${files.length} file${files.length === 1 ? "" : "s"}` : ""}`);
  const at = new Date().toISOString();
  const id = `${at.slice(0, 19).replace(/[:T]/g, "-")}-${randomUUID().slice(0, 6)}`;
  const names = [];
  if (files.length) {
    mkdirSync(join(dir, id), { recursive: true });
    for (const f of files) {
      const name = basename(f);
      cpSync(f, join(dir, id, name), { recursive: true });
      names.push(name);
    }
  }
  const m = { subject: String(subject || "").trim() || "A note from it", at, from, conversation, files: names, read: null, body: String(body || "") };
  write(dir, id, m);
  return { id, ...m };
}

const ID = /^[\w-]+$/;
export function readMail(dir, id) {
  if (!ID.test(String(id))) return null;
  const f = join(dir, `${id}.md`);
  if (!existsSync(f)) return null;
  return { id, ...parseMail(readFileSync(f, "utf8")) };
}

// Every message, newest first, without bodies (a first line instead).
export function listMail(dir) {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  } catch {}
  return names
    .map((n) => readMail(dir, n.slice(0, -3)))
    .filter(Boolean)
    .map(({ body, ...m }) => ({ ...m, first: body.replace(/[#*_`>]/g, "").replace(/\s+/g, " ").trim().slice(0, 280) }))
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

export const unread = (dir) => listMail(dir).filter((m) => !m.read).length;

export function markRead(dir, id) {
  const m = readMail(dir, id);
  if (!m || m.read) return m;
  m.read = new Date().toISOString();
  const { id: _, ...rest } = m;
  write(dir, id, rest);
  return m;
}

// He opened a message: it is marked read, and `changed` says whether that changed what the pages
// show. Only a message unread until now does (the count). Opening one already read changes nothing;
// telling the pages anyway had a page with a message open fetch it again, and so tell them again,
// every 0.35 s for as long as it stayed open (30 Nov: the message stuttered back to its top on the
// phone as he scrolled).
export function openMessage(dir, id) {
  const was = readMail(dir, id);
  if (!was) return null;
  return { message: markRead(dir, id), changed: !was.read };
}

// A message changed in place (Stage 19: an old report given its PDF and summary). The message as it
// was is kept in Mail/.before/<id>.md.
export function rewrite(dir, id, change) {
  const m = readMail(dir, id);
  if (!m) return null;
  mkdirSync(join(dir, ".before"), { recursive: true });
  const kept = join(dir, ".before", `${id}.md`);
  if (!existsSync(kept)) cpSync(join(dir, `${id}.md`), kept);
  const { id: _, ...rest } = m;
  const next = { ...rest, ...change };
  for (const f of change.add || []) {
    mkdirSync(join(dir, id), { recursive: true });
    cpSync(f, join(dir, id, basename(f)));
  }
  delete next.add;
  write(dir, id, next);
  return { id, ...next };
}

// A file sent with a message, or null if there is no such file.
export function mailFile(dir, id, name) {
  if (!ID.test(String(id)) || !name || name.includes("/") || name.startsWith(".")) return null;
  const f = resolve(dir, id, name);
  if (!f.startsWith(resolve(dir, id) + "/") || !existsSync(f) || !statSync(f).isFile()) return null;
  return f;
}
