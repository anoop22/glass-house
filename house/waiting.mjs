// Waiting for you (BUILD-PLAN Stage 9): each thing that needs Anoop is one file,
// Desktop/Waiting/<id>.json. The chat and the live view read these files and keep nothing of their
// own; answering writes the answer into the file. The files are the truth of what waits.
//
//   { "id", "kind", "title", "detail", "choices": [{"label","value"}], "made", "from",
//     "about": {...what it is about, for whoever acts on the answer},
//     "answer": null | { "value", "label", "at", "from": "mac" | "phone" } }
//
// kind says who acts on the answer: "question" (pi, as its next message), "send" (the keeper on
// the Mac, house/pi-ext/gate.ts), "skill" (a downloaded skill, GT-5), "soul" (a soul change, MM-7),
// "act" (an action as Anoop on a site he is signed in to, held by house/actgate.mjs; his yes is
// signed by the keeper).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export const YES_NO = [
  { label: "Yes", value: "yes" },
  { label: "No", value: "no" },
];

const write = (dir, item) => {
  mkdirSync(dir, { recursive: true });
  const f = join(dir, `${item.id}.json`);
  const tmp = join(dir, `.${item.id}.tmp`);
  writeFileSync(tmp, JSON.stringify(item, null, 2) + "\n");
  renameSync(tmp, f);
  return item;
};

export function makeWaiting(dir, { kind = "question", title, detail = "", choices = YES_NO, from = null, about = {} }) {
  if (!title) throw new Error("a waiting item needs a title");
  const id = `${new Date().toISOString().slice(0, 10)}-${randomUUID().slice(0, 8)}`;
  return write(dir, { id, kind, title: String(title), detail: String(detail), choices, made: new Date().toISOString(), from, about, answer: null });
}

export function readWaiting(dir, id) {
  if (!/^[\w-]+$/.test(String(id))) return null;
  const f = join(dir, `${id}.json`);
  if (!existsSync(f)) return null;
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
}

// Every item, oldest first; with open=true only those not yet answered.
export function listWaiting(dir, { open = false } = {}) {
  let names = [];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json") && !n.startsWith("."));
  } catch {}
  const items = names.map((n) => readWaiting(dir, n.slice(0, -5))).filter(Boolean);
  items.sort((a, b) => String(a.made).localeCompare(String(b.made)));
  return open ? items.filter((i) => !i.answer) : items;
}

// The answer goes into the file once; a second answer to the same item is refused.
export function answerWaiting(dir, id, value, from = "mac", { signature } = {}) {
  const item = readWaiting(dir, id);
  if (!item) throw Object.assign(new Error("Nothing like that is waiting"), { status: 404 });
  if (item.answer) throw Object.assign(new Error("That was already answered"), { status: 409 });
  const choice = (item.choices || []).find((c) => c.value === value);
  if (!choice) throw Object.assign(new Error(`Not one of its choices: ${value}`), { status: 400 });
  item.answer = { value: choice.value, label: choice.label, at: new Date().toISOString(), from: from === "phone" ? "phone" : "mac", ...(signature ? { signature: String(signature) } : {}) };
  return write(dir, item);
}

// The card the chat shows for an item, as A2UI components built by the house (not the model):
// its title, what it is about, and one button per choice. A tap answers the file, not the chat.
export function waitingCard(item) {
  const buttons = (item.choices || []).map((c, i) => ({ id: `b${i}`, label: `l${i}`, c }));
  return {
    id: `waiting-${item.id}`,
    data: {},
    components: [
      { id: "root", component: "Card", child: "col" },
      { id: "col", component: "Column", children: ["title", ...(item.about?.shot ? ["shot"] : []), ...(item.detail ? ["detail"] : []), "row"] },
      { id: "title", component: "Text", text: item.title, variant: "h5" },
      // an action held for his yes: the screen as it was, just before (house/actgate.mjs)
      ...(item.about?.shot ? [{ id: "shot", component: "Image", url: `/api/waiting/shot?id=${encodeURIComponent(item.id)}`, description: "The screen just before the action" }] : []),
      ...(item.detail ? [{ id: "detail", component: "Text", text: item.detail }] : []),
      { id: "row", component: "Row", justify: "start", children: buttons.map((b) => b.id) },
      ...buttons.flatMap((b, i) => [
        { id: b.id, component: "Button", child: b.label, variant: i === 0 ? "primary" : "default", action: { event: { name: "answer", context: { id: item.id, value: b.c.value } } } },
        { id: b.label, component: "Text", text: b.c.label },
      ]),
    ],
  };
}
