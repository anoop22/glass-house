// The chat's deep research run, kept by the house (DR-3, DR-4, DR-7, DR-8). pi does the research;
// this code owns the time. A run starts from his message with a budget (15, 30 or 60 minutes) and an
// effort; at the wrap-up time the house tells pi to write the report (a steer if it is working, a
// new prompt if it is idle), the research member (a hand_over) is cut off then too, and at the end
// of the budget plus half a minute the house stops pi and writes the report itself from the
// evidence file. A run pi ends early without a report is sent back to work while there is time.
// Everything is in the run's folder (house/research.mjs), so a house restart resumes the run in the
// same conversation, or reports it if its time is gone.
import { readDisplay } from "./display.mjs";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUDGETS, GRACE_MS, evidenceBody, evidenceMd, note, openRun, progress, promptFor, readEvidence, readRun, reportMd, saveRun, spent, startRun, toOutbox } from "./research.mjs";
import { deliver } from "./mailbox.mjs";
import { researchPdf, researchSummary } from "./report-pdf.mjs";
import { appendDiary } from "./memory.mjs";
import { oneShot } from "./oneshot.mjs";
import { chosen } from "./models-file.mjs";

// The latest limits each plan's app reported (Wallet/specialist-runs.jsonl), as plain lines for pi.
export function planLimits(wallet) {
  const last = {};
  try {
    for (const l of readFileSync(join(wallet, "specialist-runs.jsonl"), "utf8").split("\n")) {
      if (!l.trim()) continue;
      try {
        const r = JSON.parse(l);
        if (r.limitsText) last[r.plan] = { harness: r.harness, text: r.limitsText.split("; ").filter((x, i, a) => a.indexOf(x) === i).join("; "), at: r.at };
      } catch {}
    }
  } catch {}
  return Object.entries(last).map(([plan, v]) => `${plan} (${v.harness}): ${v.text} (as of ${v.at.slice(0, 16).replace("T", " ")} UTC)`);
}

const NUDGES = 3; // times a run that ended its turn early, without a report, is sent back to work
const REPORT_NOW_MS = 150000; // asked for the report early: pi gets this long to write it

export class ResearchRun {
  // h: { cfg, prompt(text, { research }), stop(), isStreaming(), currentFile(), openConversation(file), mailArrived(m), say(text), changed(), log(text) }
  constructor(h) {
    this.h = h;
    this.cfg = h.cfg;
    this.root = this.cfg.research;
    this.dir = null;
    this.run = null;
    this.timers = [];
    this.finishing = null;
    this.brief = null;
  }

  // Every prompt of a research run says so: a run is its own work (29 Nov, Anoop: "if its a deep research
  // its its own thing ... just share it the tools and the research question"), so the house starts it with
  // its brief and method instead of the chat's exchanges and the decision model's hint. A prompt that is
  // not the brief itself carries the brief, so a run sent back to work still knows its question.
  ask(text, { isBrief = false } = {}) {
    return this.h.prompt(text, { research: isBrief ? {} : { brief: this.brief } });
  }

  active() {
    return !!this.run && (this.run.status === "running" || this.run.status === "reporting");
  }
  progress() {
    return this.active() ? progress(this.dir, this.run) : null;
  }

  pointTo(dir) {
    if (dir) writeFileSync(this.cfg.researchNow, JSON.stringify({ dir }) + "\n");
    else rmSync(this.cfg.researchNow, { force: true });
  }
  clear() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }
  arm() {
    this.clear();
    const now = Date.now();
    const wrap = Date.parse(this.run.wrapAt) - now;
    const end = Date.parse(this.run.endAt) + GRACE_MS - now;
    if (this.run.status === "running") this.timers.push(setTimeout(() => this.wrapUp("the time for looking is up").catch((e) => this.h.log(`research: wrap-up failed: ${e.message}`)), Math.max(0, wrap)));
    this.timers.push(setTimeout(() => this.overtime().catch((e) => this.h.log(`research: end failed: ${e.message}`)), Math.max(0, end)));
    // the pages count down from endAt themselves; a beat every 20 s carries new evidence counts
    const beat = setInterval(() => (this.active() ? this.h.changed() : clearInterval(beat)), 20000);
    this.timers.push(beat);
  }

  // A run asked for while pi is working (pi's own start_research, or his answers on a question card
  // while a turn is going) waits here and starts when the turn ends (settledIdle). On disk, so a
  // restart doesn't lose it.
  // a chat model too small to hold a run (house/room.mjs) is refused with the reason, before anything starts
  roomCheck() {
    const why = this.h.roomWhy?.();
    if (why) throw Object.assign(new Error(why), { status: 409, plain: true });
  }
  request(opts) {
    if (this.active()) throw Object.assign(new Error("A deep research run is going already: stop it or ask for its report first."), { status: 409 });
    this.roomCheck();
    if (!this.h.isStreaming()) return this.start(opts);
    writeFileSync(this.cfg.researchQueue, JSON.stringify({ at: new Date().toISOString(), ...opts }) + "\n");
    return { queued: true };
  }
  async settledIdle() {
    if (this.active() || this.h.isStreaming() || !existsSync(this.cfg.researchQueue)) return null;
    let opts = null;
    try {
      opts = JSON.parse(readFileSync(this.cfg.researchQueue, "utf8"));
    } catch {}
    rmSync(this.cfg.researchQueue, { force: true });
    return opts ? this.start(opts) : null;
  }

  // `night`: { name } for a night shift task (house/night-shift.mjs): its report is named for it, and its
  // push waits until his quiet hours end
  async start({ question, effort = "deep", minutes = 15, wants = null, asked = null, by = null, brief = null, night = null }) {
    if (this.active()) throw Object.assign(new Error("A deep research run is going already: stop it or ask for its report first."), { status: 409 });
    if (this.h.isStreaming()) throw Object.assign(new Error("It is working on something: stop it first, or wait."), { status: 409 });
    this.roomCheck();
    minutes = BUDGETS.includes(Number(minutes)) ? Number(minutes) : 15;
    effort = ["deep", "exhaustive", "standard", "quick"].includes(effort) ? effort : "deep";
    const q = String(question || "").trim();
    if (!q) throw Object.assign(new Error("Nothing to research"), { status: 400 });
    const { dir, run } = startRun(this.root, { question: q, effort, minutes, conversation: this.h.currentFile(), wants, asked, by });
    run.limits = planLimits(this.cfg.wallet);
    if (night?.name) run.night = { name: String(night.name) };
    saveRun(dir, run);
    if (brief) this.h.briefStarted?.(brief, run.id);
    this.dir = dir;
    this.run = run;
    this.nudges = 0;
    this.pointTo(dir);
    appendDiary(this.cfg.diary, `started deep research (${effort}, ${minutes} minutes): ${q.slice(0, 200)} — Research/${run.id}/`);
    this.arm();
    let r;
    try {
      this.brief = promptFor(run, dir);
      r = await this.ask(this.brief, { isBrief: true });
    } catch (e) {
      r = { refused: true, why: e.message };
    }
    if (r?.refused) {
      this.ending = "stopped";
      note(dir, run, `could not start: ${r.why}`);
      await this.finish("stopped");
      return { refused: true, why: r.why };
    }
    // the conversation may have been made by that first prompt
    if (!run.conversation) {
      run.conversation = this.h.currentFile();
      saveRun(dir, run);
    }
    this.h.changed();
    return { research: run.id, ...r };
  }

  // The house's word to pi that the time for looking is over (or that he asked for the report).
  async wrapUp(why) {
    if (!this.active() || this.run.status !== "running") return;
    this.run.status = "reporting";
    note(this.dir, this.run, `asked for the report: ${why}`);
    this.h.changed();
    const left = Math.max(0, Math.round((Date.parse(this.run.endAt) - Date.now()) / 60000));
    await this.ask(`[deep research: the house] ${why === "Anoop asked for the report now" ? "Anoop asked for the report now." : "The time for looking is up."} Stop searching and write the report with research_report now, from your evidence file${left ? ` (you have about ${left} minute${left === 1 ? "" : "s"})` : ""}.`);
  }

  async reportNow() {
    if (!this.active()) throw Object.assign(new Error("No deep research is going."), { status: 404 });
    const soon = new Date(Date.now() + REPORT_NOW_MS).toISOString();
    if (soon < this.run.endAt) this.run.endAt = soon;
    this.run.wrapAt = new Date().toISOString();
    saveRun(this.dir, this.run);
    this.arm();
    await this.wrapUp("Anoop asked for the report now");
    return { reporting: true, by: this.run.endAt };
  }

  // The budget is over and no report came: the house stops pi and writes it.
  async overtime() {
    if (!this.active()) return;
    note(this.dir, this.run, "the budget ran out with no report: the house stopped it");
    this.ending = "house";
    if (this.h.isStreaming()) await this.h.stop().catch(() => {});
    // the settled event finishes it; if pi was idle, finish now
    setTimeout(() => this.active() && this.finish("house"), this.h.isStreaming() ? 8000 : 0);
  }

  // He pressed Stop: the run ends with no report; the evidence stays.
  stopped() {
    if (!this.active()) return false;
    this.ending = "stopped";
    return true;
  }

  // The house is shutting down: nothing more happens to the run here; it stays "running" on disk
  // and the next start resumes it (or reports it, if its time has gone by then).
  leave() {
    this.left = true;
    this.clear();
  }

  // pi's run settled. Finish, send it back to work, or ask for the report, by the clock.
  async settled() {
    if (!this.active() || this.finishing || this.left) return;
    if (existsSync(join(this.dir, "pi-report.md"))) return this.finish("it");
    if (this.ending === "stopped") return this.finish("stopped");
    if (this.ending === "house") return this.finish("house");
    const now = Date.now();
    if (this.run.status === "running" && now < Date.parse(this.run.wrapAt) - 60000 && this.nudges < NUDGES) {
      this.nudges++;
      note(this.dir, this.run, "its turn ended without a report: sent back to work");
      const left = Math.round((Date.parse(this.run.wrapAt) - now) / 60000);
      return this.ask(`[deep research: the house] Your turn ended, but there is no report yet and about ${left} minutes are left. Carry on by your method (another angle, the other side, a second round from what you found), or, if new sources have stopped changing the answer, note why with evidence (kind stop) and write the report with research_report.`);
    }
    if (now < Date.parse(this.run.endAt) && this.nudges < NUDGES + 1) {
      this.nudges = NUDGES + 1;
      this.run.status = "reporting";
      note(this.dir, this.run, "no report yet: asked for it");
      return this.ask("[deep research: the house] Write the report now with research_report, from your evidence file.");
    }
    return this.finish("house");
  }

  async finish(by) {
    if (this.finishing) return this.finishing;
    this.finishing = (async () => {
      this.clear();
      const dir = this.dir;
      const run = this.run;
      const endedAt = new Date();
      run.endedAt = endedAt.toISOString();
      const evidence = readEvidence(dir);
      if (by === "stopped") {
        run.status = "stopped";
        note(this.dir, run, "Anoop stopped it");
        appendDiary(this.cfg.diary, `deep research stopped by Anoop after ${Math.round((endedAt - Date.parse(run.startedAt)) / 60000)} minutes: Research/${run.id}/evidence.md kept`);
      } else {
        let body = by === "it" ? readFileSync(join(dir, "pi-report.md"), "utf8") : null;
        if (!body) body = await this.houseBody(evidence).catch(() => evidenceBody(evidence));
        const s = spent({ sessionFiles: [run.conversation].filter(Boolean), wallet: this.cfg.wallet, from: run.startedAt, to: endedAt.toISOString() });
        run.spent = { money: s.money, tokens: s.tokens, rows: s.rows };
        writeFileSync(join(dir, "evidence.md"), evidenceMd(run, evidence));
        const text = reportMd(run, { body, evidence, spend: s, by: by === "it" ? "it" : "house", endedAt, showSpend: readDisplay(this.cfg.data).showSpend });
        writeFileSync(join(dir, "report.md"), text);
        run.status = "done";
        run.report = { by: by === "it" ? "it" : "house", file: `Research/${run.id}/report.md` };
        // the report as a PDF (Stage 19), made on its screen; the markdown stays as the source
        const pdf = await researchPdf(dir).catch((e) => ({ ok: false, error: e.message }));
        if (pdf.ok) run.report.pdf = `Research/${run.id}/report.pdf`;
        else note(dir, run, `no PDF: ${pdf.error}`);
        const out = toOutbox(dir, this.cfg.outbox);
        if (out) run.report.outbox = `Outbox/Research ${run.id}/`;
        if (this.cfg.mail) {
          // a short summary in the message and the PDF as its one attachment; without a PDF, the
          // markdown as before
          const body = pdf.ok ? researchSummary(text, { pdfName: "report.pdf" }) : text;
          const files = pdf.ok ? [pdf.file] : [join(dir, "report.md"), join(dir, "evidence.md")];
          const m = deliver(this.cfg.mail, { subject: run.night ? `Night shift: ${run.night.name}` : `Research: ${run.question.slice(0, 90)}`, body, from: run.night ? `its own: night shift (${run.minutes} minutes)` : `its own: deep research (${run.effort}, ${run.minutes} minutes)`, conversation: run.conversation, files });
          run.report.mail = m.id;
          this.h.mailArrived({ ...m, first: body, ...(run.night ? { night: true } : {}) });
        }
        if (run.wants?.video) this.videoOffer = { id: run.id, report: run.report.pdf || run.report.file, brief: this.brief };
        appendDiary(this.cfg.diary, `deep research done in ${Math.round((endedAt - Date.parse(run.startedAt)) / 6000) / 10} minutes (${run.effort}, ${run.minutes}-minute budget), report by ${run.report.by === "it" ? "me" : "the house"}: Research/${run.id}/report.md, sent to Mail`);
      }
      saveRun(dir, run);
      this.pointTo(null);
      this.ending = null;
      this.h.changed();
      this.run = null;
      this.dir = null;
      this.brief = null;
      // he wanted a video of it: pi offers the team a plan for one (Stage 16), which waits for his go
      const offer = this.videoOffer;
      this.videoOffer = null;
      if (offer && !this.h.isStreaming())
        await this.h.prompt(`[deep research: the house] The report is in his Mail (${offer.report}). He wanted it turned into a video afterwards: offer it to the team now, as a plan for a short narrated video made from this report, and let the plan wait for his go.`, { research: { brief: offer.brief } }).catch(() => {});
    })().finally(() => (this.finishing = null));
    return this.finishing;
  }

  // The house's own report, when pi gave none: a cheap model writes it from the evidence file only
  // (and a plain list of the claims if that fails or takes too long).
  async houseBody(evidence) {
    if (!evidence.some((r) => r.kind === "claim")) return evidenceBody(evidence);
    const model = chosen(this.cfg.modelsResolved, "wake")?.model || this.cfg.model;
    const r = await oneShot({
      prompt: `Write the report of a research run from its evidence file below, and from nothing else. Markdown, three sections: "## What it found" (the answer first, then what backs it), "## What disagrees", "## Still unknown". Every claim with its link from the file. No preamble.\n\n${evidenceMd(this.run, evidence)}`,
      model,
      what: "research report by the house",
      wallet: this.cfg.wallet,
      piCli: this.cfg.piCli,
      piAgentDir: this.cfg.piAgentDir,
      node: this.cfg.node,
      timeoutMs: 25000,
    });
    return r.text;
  }

  // At the house's start: a run cut off by a restart resumes in its conversation, or is reported
  // if its time is gone.
  async resume() {
    // a run this house already holds was started here, not cut off by a restart: the start's resume
    // runs once pi is ready, and a run asked for in that moment was taken for one and sent a second,
    // resumed brief (29 Nov)
    if (this.active()) return null;
    const o = openRun(this.root);
    if (!o) return null;
    this.dir = o.dir;
    this.run = o.run;
    this.nudges = 0;
    this.pointTo(o.dir);
    this.brief = promptFor(o.run, o.dir);
    note(o.dir, o.run, "the house restarted");
    const now = Date.now();
    if (now >= Date.parse(o.run.endAt) - 60000) {
      this.h.log(`research: ${o.run.id} found after a restart with its time gone: reporting`);
      await this.finish("house");
      return { reported: o.run.id };
    }
    if (o.run.conversation && o.run.conversation !== this.h.currentFile()) await this.h.openConversation(o.run.conversation).catch(() => {});
    this.arm();
    this.h.log(`research: ${o.run.id} resumed after a restart`);
    appendDiary(this.cfg.diary, `deep research resumed after a restart: Research/${o.run.id}/`);
    if (now >= Date.parse(o.run.wrapAt)) {
      o.run.status = "reporting";
      saveRun(o.dir, o.run);
      await this.ask("[deep research: the house] The house restarted while you were finishing this research. Write the report now with research_report, from your evidence file.");
    } else {
      o.run.status = "running";
      saveRun(o.dir, o.run);
      await this.ask(promptFor(o.run, o.dir, { resumed: true }));
    }
    this.h.changed();
    return { resumed: o.run.id };
  }
}
