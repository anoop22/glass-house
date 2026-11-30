// Carrying on after a reply (29 Nov, Anoop: "we should give it tools to prompt itself so that it can keep
// going when it wants to do something, may be decision model check its reply and if it indicates a promise
// it nudges it to proceed").
//
// A run ends when the model replies without calling a tool, and nothing runs after that. On a long job it
// did a part and then said the rest as a plan ("Yes — I'm back on X. I'll continue the read-only review
// toward the 100-post goal.") and stopped; with every message starting empty, the promise lived on only as
// "the X digest is still open" in the note. Deep research never had this: the house's clock sends it back
// to work when its turn ends without a report. Now any run can carry on:
//   - keep_going (house/pi-ext/keep-going.ts): it names what comes next, and when this run ends the house
//     starts it again with that, the last exchanges and its thinking in front of it;
//   - after a reply that called nothing, the decision model is asked the blocks of his Me/decisions.md
//     marked "only: after the reply"; a yes sends their hint back to it as a new run, with its words quoted.
// A run he started ends the chain; Stop drops what was asked for. Its follow-on runs are counted from his
// last message, so a job that never ends can't keep Inkling forever.
export const MAX_CHAIN = 25; // runs of its own in a row, from his last message
export const MAX_NUDGES = 2; // times the house sends it back for a promise in a row

export const KEEP_MARK = /^\[keep going:\s*([^\]]*)\]\s*/;
export const asked = (next) => `[keep going: you asked to carry on] ${String(next).trim()}`;
// the words the reply ended on, a sentence or two
export const lastWords = (reply, max = 300) => {
  const t = String(reply || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(-max);
  const at = cut.search(/(?<=[.!?])\s/);
  return at > 0 && at < max - 40 ? cut.slice(at + 1) : `…${cut}`;
};
// `why`: the block's line for him (its tell:), which the page shows in place of the usual "sent back" line
export const nudged = (hint, reply, why = "") => {
  const said = String(why || "").replace(/[\[\]]/g, "").replace(/\s+/g, " ").trim();
  return `[keep going: the house${said ? ` — ${said}` : ""}] ${hint}\n\nYour reply ended: "${lastWords(reply)}"`;
};

// What its run did, as the decision model reads it after the reply: each call it made (a script's own
// calls in place of the script), whether it went through, and the start of what came back. A reply that
// says it did something can then be weighed against what was done, not against its own word (30 Nov: it
// told him a research card was in front of him, and he saw none).
export function whatItDid(calls, max = 2500) {
  const lines = [];
  for (const c of calls || []) {
    // a script that ran is its calls; one that failed is a call that failed
    if (c.name === "codemode" && !c.isError) continue;
    const came = String(c.output || "").replace(/\s+/g, " ").trim();
    lines.push(`- ${c.name}: ${c.isError ? "failed" : "done"}${came ? `: ${came.slice(0, 140)}${came.length > 140 ? "…" : ""}` : ""}`);
  }
  if (!lines.length) return "nothing: no calls, it only replied";
  const all = lines.join("\n");
  // the latest calls are the ones a closing reply speaks of
  return all.length > max ? `(earlier calls left out)\n${all.slice(-max).replace(/^[^\n]*\n/, "")}` : all;
}

// What an after-the-reply block sends back, from its answer: a yes/no's hint when the yes is sure enough, or
// a choice's guidance for the option picked (only the options he gave guidance send it back), or nothing.
export function sentBack(d, a) {
  if (!a || d.does !== "hint") return null;
  if (d.type === "choice") return d.guides?.[a.choice] && (a.probabilities?.[a.choice] ?? 1) >= d.when ? d.guides[a.choice] : null;
  return d.hint && (a.noul ?? 0) >= d.when ? d.hint : null;
}

export class KeepGoing {
  // check({ decisions, context }) -> answers (the decision model); start(text) -> a promise of the run
  // started, or null when another run came first; says(text) puts a line in the chat
  constructor({ check, start, says = () => {}, log = () => {}, max = MAX_CHAIN, nudges = MAX_NUDGES }) {
    Object.assign(this, { check, start, says, log, max, nudges });
    this.pending = null;
    this.chain = 0;
    this.nudgedInRow = 0;
    this.thinking = false;
  }

  // keep_going was called in the run going now: what to start with when it ends
  request(next) {
    const n = String(next || "").trim();
    if (!n) throw Object.assign(new Error("Say what comes next."), { status: 400 });
    this.pending = { next: n.slice(0, 2000), at: new Date().toISOString() };
    const left = this.max - this.chain;
    return left > 0
      ? `When this run ends, the house starts you again with that (it can start ${left} more runs of yours before it waits for Anoop). Finish this step, then end your turn with a short line on where you are.`
      : `The house won't start you again: you have had ${this.max} runs of your own in a row since Anoop's last message. Finish with where you are and what is left; it waits for him.`;
  }

  // a run Anoop started (his message, his answer on a card): a chain of its own starts again from here
  his() {
    this.chain = 0;
    this.nudgedInRow = 0;
  }

  stopped() {
    this.pending = null;
  }

  // What the run was asked: its own message, or for a run it carried on by itself, the one that began it.
  asked(message) {
    const m = String(message || "");
    if (KEEP_MARK.test(m)) return this.origin || m;
    this.origin = m;
    return m;
  }

  // the wake engine waits while a follow-on run is about to start
  busy() {
    return !!this.pending || this.thinking;
  }

  // A run settled. `run`: { reply, message (what started it), aborted, research, decisions (his file's
  // after-the-reply blocks), context (what the decision model is shown) }.
  async ended(run) {
    if (run.aborted) {
      this.pending = null;
      return { did: "nothing", why: "stopped" };
    }
    if (run.research) return { did: "nothing", why: "deep research follows its own clock" };
    if (this.pending) {
      const { next } = this.pending;
      if (this.chain >= this.max) {
        this.pending = null;
        this.says(`It asked to keep going ${this.max} times in a row since your last message; it waits for you now. Say "carry on" to let it go on.`);
        return { did: "waits", why: "too many in a row" };
      }
      const r = this.start(asked(next));
      if (!r) return { did: "later", why: "another run came first" }; // kept: it starts after that one
      this.pending = null;
      this.chain++;
      this.nudgedInRow = 0;
      await r;
      return { did: "carried on", next };
    }
    const blocks = run.decisions || [];
    if (!run.reply || !blocks.length || this.nudgedInRow >= this.nudges || this.chain >= this.max) return { did: "nothing", why: "nothing to check" };
    this.thinking = true;
    let answers;
    try {
      answers = await this.check({ decisions: blocks, context: run.context });
    } catch (e) {
      this.log(`the reply was not checked: ${e.message}`);
      return { did: "nothing", why: "not checked" };
    } finally {
      this.thinking = false;
    }
    const yes = blocks.map((d) => ({ d, hint: sentBack(d, answers?.[d.name]) })).find((x) => x.hint);
    if (!yes) return { did: "nothing", why: "no promise", answers };
    const r = this.start(nudged(yes.hint, run.reply, yes.d.tell));
    if (!r) return { did: "nothing", why: "another run came first", answers };
    this.chain++;
    this.nudgedInRow++;
    await r;
    return { did: "nudged", by: yes.d.name, answers };
  }
}
