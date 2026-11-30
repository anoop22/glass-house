// pi extension loaded by the house (-e): before every model call, requests the user stopped are
// marked withdrawn in what the model sees. The logic and its reasons are in ../withdraw.mjs.
import { appendFileSync } from "node:fs";
import { withdrawStopped } from "../withdraw.mjs";

// GLASS_HOUSE_WITHDRAW_LOG=<file> records each rewrite, so its effect can be checked on disk.
const LOG = process.env.GLASS_HOUSE_WITHDRAW_LOG;

export default function (pi: any) {
  pi.on("context", (event: any) => {
    const messages = withdrawStopped(event.messages);
    if (messages === event.messages) return undefined;
    if (LOG) appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), before: event.messages.length, after: messages.length, messages }) + "\n");
    return { messages };
  });
}
