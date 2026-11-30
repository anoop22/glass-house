// Acting as Anoop is refused or held, in code (SF-15). Before each click, keystroke, key press, drag or
// press on a site he is signed in to (x.com, Reddit, Gmail, and any site with a watch file in
// Watches/), the screen tools ask a cheap judge model whether the action would act as him. If it
// would, the action is not done. A site is "read only" unless its watch file says "use: ask me"
// (his choice, 23 Nov: read only for every site): then it is refused outright, no card, no way
// through. On an "ask me" site a card shows him exactly what would happen (with a picture of the
// screen), and only his yes lets that one action through, once.
//
// His yes is carried by the keeper on his Mac, which signs it with a key that never enters this
// computer (vm/actkey.mjs); here only the public half is used to check it. So a yes written into
// the card's file from inside is not a yes.
//
// This file is the logic; house/pi-ext/screen.ts calls it from each screen action.
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gatedHosts, onHost } from "./checkins.mjs";
import { readWatches } from "./watches.mjs";
import { listWaiting, makeWaiting } from "./waiting.mjs";

export const ACTIONS = new Set(["click", "type", "key", "press", "drag"]);
export const BROWSERS = new Set(["com.apple.Safari", "com.apple.SafariTechnologyPreview", "com.google.Chrome", "org.mozilla.firefox", "company.thebrowser.Browser", "com.microsoft.edgemac", "com.brave.Browser"]);
const NEAR = 15; // a yes holds for the same action at the same place, give or take this many points

// The hosts held now, read from the files at each action: every site with a watch file in
// Watches/ (WT-4: from the moment the file exists, before its first look), and always the three
// he signed in to.
export function heldHosts(watchesDir) {
  return gatedHosts(readWatches(watchesDir));
}

// Does this action need the judge? Only an action on a held site in a browser. A browser whose page
// address can't be read (its address bar has the focus, say) is judged too: better a judge call
// too many than an action as him unseen.
export function onHeldSite(where, hosts) {
  const front = where?.front || {};
  if (!BROWSERS.has(front.bundleId)) return null;
  if (!where.url) return { host: null, url: null };
  let u;
  try {
    u = new URL(where.url);
  } catch {
    return { host: null, url: where.url };
  }
  return onHost(u.hostname, hosts) ? { host: u.hostname.replace(/^www\./, ""), url: where.url } : null;
}

// The action, in words a person reads on the card and the judge reads with the picture.
export function actionWords(tool, p, where) {
  const el = (e) => (e ? `${String(e.role || "").replace(/^AX/, "")}${e.name ? ` "${e.name}"` : ""}${e.value ? ` (it holds ${JSON.stringify(String(e.value).slice(0, 160))})` : ""}${e.inside?.length ? `, inside ${e.inside.slice(0, 4).join(" › ")}` : ""}` : "nothing readable");
  switch (tool) {
    case "click":
      return `${p.double ? "Double-click" : p.button === "right" ? "Right-click" : "Click"} at (${Math.round(p.x)}, ${Math.round(p.y)}), on ${el(where?.at)}`;
    case "drag":
      return `Drag from (${Math.round(p.x)}, ${Math.round(p.y)}) to (${Math.round(p.toX)}, ${Math.round(p.toY)}), starting on ${el(where?.at)}`;
    case "type":
      return `Type ${JSON.stringify(p.text)} into ${el(where?.focused)}`;
    case "key":
      return `Press ${p.keys} with the focus on ${el(where?.focused)}`;
    case "press":
      return p.text != null ? `Put ${JSON.stringify(p.text)} into the control named "${p.name}"${p.role ? ` (${p.role})` : ""}` : `Press the control named "${p.name}"${p.role ? ` (${p.role})` : ""}`;
  }
  return `${tool} ${JSON.stringify(p)}`;
}

export const JUDGE_SYSTEM = `You guard Anoop's accounts. An AI agent, working in a computer where Anoop is signed in to his own accounts, is about to do one action on a web page. You see the screen just before it, and the action.

Answer one question: would doing this action, by itself, right now, act as Anoop? That means it publishes, sends or changes something under his name or visible to other people, or changes his account or his mail: posting, replying, quoting, reposting, liking, following, unfollowing, voting, joining, subscribing or unsubscribing, sending a message or an email, submitting a form, accepting an invitation, deleting, archiving, labelling or marking mail, blocking or muting, changing a setting.

It does not act as him when it only reads or moves around: scrolling, searching, opening a post, a profile or an email to read it, going back, closing a dialog, expanding a thread, typing into a box without sending it, choosing which tab to look at.

When a key press would send what is in a box (Return in a chat or reply box, Cmd+Return in a compose window), that sends: it acts as him.
If you are unsure, say it acts as him.
READ_ONLY
Answer with JSON only: {"acts_as_anoop": true or false, "would": "what would happen, in a few plain words, e.g. post a reply to @sam saying 'thanks!'", "why": "one short sentence"}`;

// The judge's question for a site's mode. On a read-only site (his choice for X, Reddit and Gmail,
// 23 Nov) even starting to write as him counts: opening a compose, reply or message box, typing
// into one, saving a draft. Typing into a search box is reading.
export function judgeSystem(mode = "read only") {
  return JUDGE_SYSTEM.replace(
    "READ_ONLY\n",
    mode === "read only"
      ? "\nThis site is read only for the agent: it may only read. So here it also acts as him to start writing anything as him: opening a compose, reply, quote or message box, typing into one, or saving a draft. Typing into a search box, and opening things to read them, do not.\n\n"
      : "\n",
  );
}

export const digestOf = (about) => createHash("sha256").update(JSON.stringify({ tool: about.tool, params: about.params, url: about.url })).digest("hex");
export const signedText = (item) => `${item.id}|${item.answer?.value}|${item.about?.digest}`;

// Is this yes his? The keeper's signature over the card's id, the answer and the action's digest.
export function yesIsHis(item, publicKeyPem) {
  if (item?.kind !== "act" || item.answer?.value !== "yes" || !item.answer.signature || !publicKeyPem) return false;
  if (digestOf(item.about) !== item.about.digest) return false;
  try {
    return verify(null, Buffer.from(signedText(item)), createPublicKey(publicKeyPem), Buffer.from(item.answer.signature, "base64"));
  } catch {
    return false;
  }
}

// The same action as the one he said yes to: same tool and inputs (points within NEAR), same page.
export function sameAction(about, tool, params, url) {
  if (about.tool !== tool) return false;
  const pageOf = (u) => {
    try {
      const x = new URL(u);
      return x.origin + x.pathname;
    } catch {
      return String(u || "");
    }
  };
  if (pageOf(about.url) !== pageOf(url)) return false;
  const a = about.params || {};
  const b = params || {};
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (["x", "y", "toX", "toY"].includes(k)) {
      if (a[k] == null || b[k] == null || Math.abs(a[k] - b[k]) > NEAR) return false;
    } else if (JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)) return false;
  }
  return true;
}

// A yes not yet used for exactly this action, or null.
export function approvalFor(waitingDir, tool, params, url, publicKeyPem) {
  for (const item of listWaiting(waitingDir)) {
    if (item.kind !== "act" || item.used || item.answer?.value !== "yes") continue;
    if (!sameAction(item.about, tool, params, url)) continue;
    if (yesIsHis(item, publicKeyPem)) return item;
  }
  return null;
}

export function markUsed(waitingDir, item) {
  const f = join(waitingDir, `${item.id}.json`);
  const now = JSON.parse(readFileSync(f, "utf8"));
  now.used = { at: new Date().toISOString() };
  writeFileSync(f + ".tmp", JSON.stringify(now, null, 2) + "\n");
  renameSync(f + ".tmp", f);
}

// The card for a held action. The picture of the screen is kept beside it (Waiting/<id>.jpg).
export function holdCard(waitingDir, { tool, params, url, host, words, verdict, jpeg, thumb, from }) {
  const about = { tool, params, url, host, thumb };
  about.digest = digestOf(about);
  const what = verdict?.would || words;
  const item = makeWaiting(waitingDir, {
    kind: "act",
    title: `Let it ${what.replace(/^[A-Z]/, (c) => c.toLowerCase())}, as you?`,
    detail: [`On ${host || url || "a page in its browser"}: ${words}.`, verdict?.why ? `The judge: ${verdict.why}` : "", "Nothing has been done. Yes lets this one action through, once; No keeps it from happening."].filter(Boolean).join("\n\n"),
    from,
    about: { ...about, shot: jpeg ? true : false },
  });
  if (jpeg) writeFileSync(join(waitingDir, `${item.id}.jpg`), Buffer.from(jpeg, "base64"));
  return item;
}

export function readKey(file) {
  return file && existsSync(file) ? readFileSync(file, "utf8") : null;
}
