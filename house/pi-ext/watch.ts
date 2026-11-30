// pi extension loaded only into a watch's own pi (house/watch.mjs): the one tool that ends a look.
// What it found is written to the file the house named (GLASS_HOUSE_WATCH_OUT); the house reads it,
// writes the Diary line, and starts a run in the chat only when it is worth telling Anoop.
import { Type } from "typebox";
import { writeFileSync } from "node:fs";

const OUT = process.env.GLASS_HOUSE_WATCH_OUT || "";

export default function (pi: any) {
  if (!OUT) return;
  pi.registerTool({
    name: "report",
    label: "Report",
    description:
      "End this look with what you found. Call it once, last. worth_telling is true only for something Anoop would want to hear about now, by his notes; otherwise false, and he isn't disturbed.",
    parameters: Type.Object({
      worth_telling: Type.Boolean(),
      summary: Type.String({ description: "one or two plain sentences: what you saw on this look" }),
      signed_in: Type.Boolean({ description: "true if you saw his account, false if the site showed a sign-in page" }),
      note: Type.Optional(Type.String({ description: "when worth telling: which of his words in the watch's notes made it so, quoted" })),
      seen: Type.Optional(
        Type.Array(
          Type.Object({
            what: Type.String({ description: "what it is, in a few words" }),
            link: Type.Optional(Type.String()),
            id: Type.Optional(Type.String()),
            same_as: Type.Optional(Type.String({ description: "the ref (s1, s2, ...) of the entry in his seen list this is, if it is one" })),
          }),
          { description: "every post, thread or mail you looked at on this look, worth telling or not" },
        ),
      ),
      items: Type.Optional(
        Type.Array(
          Type.Object({
            what: Type.String({ description: "who or what, plainly (sender and subject for mail; author and gist for a post)" }),
            why: Type.String({ description: "in one line, why it matters to him, by his notes" }),
            rank: Type.Optional(Type.Number({ description: "1 for what matters most to him, then 2, 3, ... (only the first few are told)" })),
            link: Type.Optional(Type.String({ description: "its address, when the screen shows one" })),
            shaped_by: Type.Optional(Type.String({ description: "when one of his interests from the Library (what he shares) made you pick or rank it: the interest and the shared link's file, e.g. 'Open video models (Library/Links/2026-11-21 pi-H3….md)'" })),
            id: Type.Optional(Type.String({ description: "without a link: what names it the same way next time (sender and subject; author and first words)" })),
            same_as: Type.Optional(Type.String({ description: "the ref (s1, s2, ...) of the entry in his seen list this is, if it is one" })),
          }),
          { description: "what is worth telling, most important first: a few good things, not every headline" },
        ),
      ),
    }),
    async execute(_id: string, p: any) {
      writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), ...p }, null, 2) + "\n");
      return { content: [{ type: "text", text: "Reported. This look is done; stop here." }], details: p, terminate: true };
    },
  });
}
