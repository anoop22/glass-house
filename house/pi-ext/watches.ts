// pi extension loaded by the house inside its computer: the watches, run by Glass House itself (29 Nov,
// Anoop: "give it complete admin access to set the 'watches' because i do not think its working well, so we
// could work together to fix this"). Everything the app's Watches table does, through the house, and what
// working on them needs: each look's findings and its own steps (house/watch-admin.mjs).
import { Type } from "typebox";

const URL_ = process.env.GLASS_HOUSE_URL || "";

export default function (pi: any) {
  pi.registerTool({
    name: "watches",
    label: "Watches",
    description:
      "The watches: one file per account in Watches/ (Gmail, X, Reddit, LinkedIn, YouTube...), each looked at every so often by a look of its own, which tells Anoop what is new. You run them, with him: list (settings, last look, next look); read a watch's file (its settings lines, then his notes on what to look for); change settings in the file's own words ({\"every\": \"1 hour\", \"between\": \"8:00-23:00\", \"tell me\": \"as it happens\", \"watching\": \"off\", \"effort\": \"standard\", \"notes\": \"...\"}) or write the whole file; add (site and address; it opens for him to sign in) or remove; look now; digest now; sign_in to open a site for him to sign in again; looks for what recent looks found (or why they failed); transcript for one look's own steps, to see why it missed something. Each watch looks in its own hours (\"between\"), his quiet hours too; his quiet hours (Me/check-ins.md) only hold the push to his phone until they end, and what was told is in his Mail. \"use: read only\" means it never acts as him there; change that only when he says so.",
    parameters: Type.Object({
      action: Type.Union(["list", "read", "change", "write", "add", "remove", "look", "digest", "sign_in", "looks", "transcript"].map((a) => Type.Literal(a))),
      file: Type.Optional(Type.String({ description: "which watch: its file (\"Reddit.md\") or name (\"Reddit\")" })),
      change: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "for change: settings in the file's words, and notes to replace his notes" })),
      text: Type.Optional(Type.String({ description: "for write: the whole file, settings lines, an empty line, then the notes" })),
      site: Type.Optional(Type.String({ description: "for add: the site's name" })),
      address: Type.Optional(Type.String({ description: "for add: its address, https://..." })),
      n: Type.Optional(Type.Number({ description: "for looks: how many, 8 if not said" })),
      at: Type.Optional(Type.String({ description: "for transcript: the look's time as looks shows it (ISO), the last look if not said" })),
    }),
    async execute(_id: string, p: any) {
      if (!URL_) throw new Error("The house is not reachable from here.");
      const r = await fetch(`${URL_}/api/watches/admin`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(p), signal: AbortSignal.timeout(60000) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error || `the house said ${r.status}`);
      return { content: [{ type: "text", text: j.text }], details: { action: p.action, file: p.file || null } };
    },
  });
}
