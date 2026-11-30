// pi extension (Stage 18, GL-6): pi's own shell and file tools shown in a "pi shell" Terminal on
// its screen as they run (the command, then what it printed; a file written or edited, by name),
// as well as in the chat step. The window follows a plain file (house/console.mjs), so it shows
// exactly what the tools did and keeps nothing of its own.
import { consoleLine, shellCommand, shellOutput } from "../console.mjs";
import { sourceShower, urlsOf } from "../sources.mjs";

const started = new Map<string, number>();
// pages pi fetches itself (curl in its shell) open in Safari too, like a member's (GL-3)
const pages = new Map<string, any>();
const textOf = (content: any[]) => (content || []).map((c: any) => (c.type === "text" ? c.text : c.type === "image" ? "[picture]" : "")).join("");

export default function (pi: any) {
  pi.on("tool_call", (event: any, ctx: any) => {
    const i = event.input || {};
    if (event.toolName === "bash") {
      started.set(event.toolCallId, Date.now());
      shellCommand(i.command, ctx?.cwd);
      const urls = urlsOf({ k: "tool", name: "bash", input: { command: String(i.command || "") } });
      if (urls.length) {
        const sh = sourceShower({ who: "pi", log: (t: string) => consoleLine(t) });
        for (const u of urls) sh.add(u);
        pages.set(event.toolCallId, sh);
      }
    } else if (event.toolName === "write") {
      shellCommand(`# write ${i.path ?? i.file_path} (${String(i.content ?? "").split("\n").length} lines)`, ctx?.cwd);
    } else if (event.toolName === "edit") {
      const n = Array.isArray(i.edits) ? i.edits.length : 1;
      shellCommand(`# edit ${i.path ?? i.file_path} (${n} change${n === 1 ? "" : "s"})`, ctx?.cwd);
    }
  });
  pi.on("tool_result", (event: any) => {
    if (event.toolName === "bash") {
      const t0 = started.get(event.toolCallId);
      started.delete(event.toolCallId);
      // a curl is over in a moment: its pages still get their few seconds on the screen
      const sh = pages.get(event.toolCallId);
      pages.delete(event.toolCallId);
      if (sh) setTimeout(() => sh.end(), 20000);
      shellOutput(textOf(event.content), { error: !!event.isError, ms: t0 ? Date.now() - t0 : undefined });
    } else if ((event.toolName === "write" || event.toolName === "edit") && event.isError) {
      shellOutput(textOf(event.content), { error: true });
    }
  });
}
