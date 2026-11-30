// pi extension loaded by the house: what waits for Anoop. Each item is a file in Desktop/Waiting/
// (../waiting.mjs) that the chat shows as a card and his answer is written into.
//
// ask_anoop: a question that needs his decision and can wait, even past this run. His answer
// comes back as his next message.
//
// send_to_anoop: a message (and files) to Anoop, delivered to its mailbox in his app (Desktop/Mail,
// house/mailbox.mjs). Not email: his choice, 23 Nov. It can send to no one else: no mail account,
// password or money is in this computer, and his accounts in its browser are read only.
import { Type } from "typebox";
import { realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { makeWaiting } from "../waiting.mjs";
import { deliver } from "../mailbox.mjs";
import { markdownPdf } from "../report-pdf.mjs";

const WORK = process.env.GLASS_HOUSE_WORK || process.cwd();
const WAITING = process.env.GLASS_HOUSE_WAITING || join(WORK, "Waiting");
const MAIL = process.env.GLASS_HOUSE_MAIL || join(WORK, "Mail");
const text = (t: string, details: any = {}) => ({ content: [{ type: "text", text: t }], details });
const sessionOf = (ctx: any) => {
  const f = ctx?.sessionManager?.getSessionFile?.();
  return f ? `Sessions/${basename(f)}` : null;
};

export default function (pi: any) {
  pi.registerTool({
    name: "ask_anoop",
    label: "Ask Anoop",
    description:
      "Put a decision in front of Anoop that can wait for him: it goes under \"Waiting for you\" in his chat and on his live view, as a card with your choices, until he answers, even after this run ends. His answer comes back to you as his next message, like [answered \"<title>\": Yes]. Use it for something only he can decide; for a quick question while he is here, just ask in words or show a card.",
    parameters: Type.Object({
      title: Type.String({ description: "the question, short" }),
      detail: Type.Optional(Type.String({ description: "what he needs to know to answer, plainly" })),
      choices: Type.Optional(Type.Array(Type.String(), { description: "the answers he can tap; Yes and No if left out", minItems: 2, maxItems: 5 })),
    }),
    async execute(_id: string, p: any, _signal: any, _u: any, ctx: any) {
      const choices = p.choices?.length ? p.choices.map((c: string) => ({ label: c, value: c.toLowerCase() })) : undefined;
      const item = makeWaiting(WAITING, { kind: "question", title: p.title, detail: p.detail || "", ...(choices ? { choices } : {}), from: sessionOf(ctx) });
      return text(`Waiting for Anoop: Waiting/${item.id}.json. His answer comes back as his next message.`, { waiting: item.id });
    },
  });

  pi.registerTool({
    name: "send_to_anoop",
    label: "Send to Anoop",
    description:
      "Send Anoop a message, with files from your Desktop if you like. It goes to your mailbox in his Glass House app (on his Mac and his iPhone), not by email: he reads it there, opens any file from it, and his phone tells him when he isn't looking. Use it for an update he should have even if he isn't in the chat, or a file he asked for. A markdown file you send reaches him as a laid-out PDF made from it (its headings, links and pictures, written ![caption](path) beside it), so write a report as markdown and send that; keep the message itself a short summary. Nothing leaves for anyone else: you can't send anything to anyone but him.",
    parameters: Type.Object({
      subject: Type.String({ description: "a few words" }),
      message: Type.String({ description: "the message, in markdown; plain and short" }),
      files: Type.Optional(Type.Array(Type.String({ description: "a file on your Desktop, like Notes/report.pdf" }), { maxItems: 10 })),
    }),
    async execute(_id: string, p: any, _signal: any, _u: any, ctx: any) {
      const files = (p.files || []).map((x: string) => {
        let f: string;
        try {
          f = realpathSync(resolve(WORK, String(x).replace(/^~\/Desktop\//, "")));
        } catch {
          throw new Error(`There is no file ${x} on your Desktop.`);
        }
        if (!statSync(f).isFile()) throw new Error(`${x} is not a file.`);
        return f;
      });
      // a markdown report goes as a PDF made from it (Stage 19); the markdown stays where it is
      const sent: string[] = [];
      for (const f of files) {
        if (!/\.(md|markdown)$/i.test(f)) {
          sent.push(f);
          continue;
        }
        const r = await markdownPdf(f).catch((e: any) => ({ ok: false, error: e.message, file: null }));
        sent.push(r.ok && r.file ? r.file : f);
      }
      const m = deliver(MAIL, { subject: p.subject, body: p.message, from: "pi, in a run", conversation: ctx?.sessionManager?.getSessionFile?.() || null, files: sent });
      return text(`Delivered to his mailbox: Mail/${m.id}.md${m.files.length ? ` with ${m.files.join(", ")}` : ""}. It shows in his app now; nothing more to do.`, { mail: m.id });
    },
  });
}
