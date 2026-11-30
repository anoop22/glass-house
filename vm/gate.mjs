// The gate's Mac half (LESSONS rule 5: a gate is code, and the agent must not hold the means).
//
// Until 23 Nov a "send" card's yes made the keeper email a file from his Outbox with his own Mail.
// Anoop then said: "dont use email to send me updates please! the iphone app can be used to send me
// "emails" as updates". So nothing here sends anything any more: pi delivers to its mailbox in his
// app (house/mailbox.mjs), and the means of sending email are gone from the code. The keeper still
// writes down any answer to an old send card in gate.jsonl on the Mac (which its computer cannot
// reach), and tells pi plainly that nothing was sent.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export class Gate {
  constructor({ data, log = () => {} }) {
    this.file = join(data, "gate.jsonl");
    this.log = log;
  }

  records() {
    if (!existsSync(this.file)) return [];
    return readFileSync(this.file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  }
  record(rec) {
    appendFileSync(this.file, JSON.stringify({ at: new Date().toISOString(), ...rec }) + "\n");
  }

  // Anoop answered an old "send" card. Returns words for pi on what happened: never a send.
  async answered(item, value, via) {
    this.record({ id: item.id, step: "answer", value, via, title: item.title });
    if (value !== "yes") return "nothing was sent";
    this.record({ id: item.id, step: "not sent", why: "email is gone: delivery to Anoop is the mailbox in his app" });
    return "not sent: nothing is emailed any more (his choice); use send_to_anoop, which puts it in his app's mailbox";
  }
}
