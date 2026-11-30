// A watch's look (SF-12, SF-13, SF-14): its own pi, outside the chat, with its screen and one more
// tool (report). Safari in its computer, where Anoop signed in himself, is opened at the site
// first; pi reads it the way he would. Anything that would act as him there is held by the screen
// tools (house/pi-ext/screen.ts) like in any run. The look's conversation is kept in
// Sessions/watches/, so it is on disk and in the ledger like every other run.
import { interestsBrief } from "./interests.mjs";
import { spawn, execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./config.mjs";
import { chosen } from "./models-file.mjs";
import { TELL_CAP, lookCost } from "./watches.mjs";
import { TARGETS, readEvidence, startRun, saveRun, tally } from "./research.mjs";
import { consoleLine } from "./console.mjs";

// A look runs at most this long, by its watch's effort (quick 6 minutes up to exhaustive 40); the
// evidence tool tells it when the time is up, and the house ends it two minutes after that.
const limitMs = (effort) => (TARGETS[effort] || TARGETS.quick).lookMinutes * 60000;
const SKILL = join(ROOT, "house/skills/deep-research/SKILL.md");
const skillText = (cfg) => {
  // its own copy in Me/how-to/ (it may have improved it), else the one shipped with the house
  for (const f of [cfg.skills && join(cfg.skills, "deep-research/SKILL.md"), SKILL]) {
    try {
      if (f) return readFileSync(f, "utf8").replace(/^---[\s\S]*?---\s*/, "");
    } catch {}
  }
  return "";
};

export class Watcher {
  constructor(cfg, log = console.log) {
    this.cfg = cfg;
    this.log = log;
    this.child = null;
    this.stopped = null;
  }

  // Stop a look (Anoop started something himself; the screen is his run's).
  abort(why) {
    if (!this.child) return;
    this.stopped = why;
    this.child.kill("SIGTERM");
    setTimeout(() => this.child?.kill("SIGKILL"), 3000).unref?.();
  }

  async run({ name, settings, last, seen = [] }) {
    const cfg = this.cfg;
    const dir = join(cfg.sessions, "watches");
    mkdirSync(dir, { recursive: true });
    const out = join(cfg.data, `watch-${name}.json`);
    rmSync(out, { force: true });
    // Safari at the site first, so the look starts where he is signed in
    await new Promise((ok) => execFile("/usr/bin/open", ["-a", "Safari", settings.url], () => ok()));
    await new Promise((ok) => setTimeout(ok, 4000));
    const model = chosen(cfg.modelsResolved, "watch")?.model || chosen(cfg.modelsResolved, "screen")?.model || cfg.model;
    const effort = settings.effort || "quick";
    const target = TARGETS[effort];
    // its evidence file, as a deep research run keeps one (Research/looks/<time> <watch>/)
    const ev = cfg.research ? startRun(join(cfg.research, "looks"), { question: `${settings.name}: what is new for him, by his notes`, effort, minutes: target.lookMinutes - 1, kind: "look", watch: settings.name }) : null;
    const prompt = [
      `You are taking one look at Anoop's ${settings.name} for him. Nobody is waiting on you; he reads only what you report, and only if it is worth telling.`,
      `Safari, on your screen, is open at ${settings.url}, where he signed in himself.`,
      effort === "quick"
        ? `This is a quick look (his setting for this watch): the home page or list is enough. Note each thing you read with the evidence tool (kind source, with its link and where "${settings.name.toLowerCase()}").`
        : `This look is set to ${effort} (his setting for this watch), so don't stop at the home feed. Take each topic in his notes below as an angle and search ${settings.name} for it with the site's own search, sorted by new and by top; open the threads, posts and comments that matter and read them in full. Aim for about ${target.angles} angles and ${target.sources} things read in full (targets, not quotas). Note each angle, search and thing you read with the evidence tool (where "${settings.name.toLowerCase()}"), and the claims and what disagrees. You have about ${target.lookMinutes - 1} minutes; the evidence tool says when the time is up. Your method:\n\n${skillText(cfg)}`,
      `Look the way he would: look, read_screen, scroll. Read what the list shows (sender, subject and the first line of a mail; author and text of a post). Opening an unread mail or message marks it read for him, so open only what is already read, and go back after. ${settings.name} is ${settings.use === "ask me" ? "his: anything that would act as him is held for his yes" : "read only (his choice)"}: never post, reply, send, like, follow, vote, message, subscribe or draft, and don't change any setting (the screen tools refuse those anyway). Report what matters to him; no suggested actions.`,
      `What he wants from this watch, in his own words (Watches/${settings.file}, below its settings):\n${settings.notes || "(no notes yet: tell him only what is plainly for him)"}`,
      // SL-5: what he shares is what he is interested in; his notes above still come first
      cfg.library ? interestsBrief(cfg.library) : "",
      "When something is worth telling, say in note which of his words above made it so (quote them). Give each item its link when the screen shows one (the address of the mail, post or message), else an id that names it the same way next time (sender and subject for a mail; author and first words for a post).",
      "In seen, list every post, thread or mail you looked at on this look, the same way (link or id, and what it is in a few words), worth telling or not: it goes on his seen list, so the next look can tell what is new.",
      seen.length
        ? `His seen list: what earlier looks saw here, each with a ref. It, not the times the page shows, says what is new to him. Marked "told" (or "kept for the digest"): he has heard about it, so don't report it again unless something new happened in it. Unmarked: seen, but never told; if it matters by his notes, it is still news to him, so report it. Anything not on the list is new, however old the page says it is. For every thing you list in seen or items that is one of these (the same mail, thread or post, however it reads today), give its ref as same_as.\n${seen.map((t) => `[${t.ref}] ${t.what} — ${String(t.id).slice(0, 140)}${t.told === "no" ? "" : ` (${t.told === "waiting" ? "kept for the digest" : "told"})`}`).join("\n")}`
        : "",
      last ? `Your last look was ${last.at}: ${last.summary || "(no summary)"}.` : seen.length ? "" : "This is your first look: everything that matters by his notes is new to him.",
      "Say in signed_in whether you saw his account (true) or a sign-in page (false). A sign-in page is worth telling, so he knows to sign in.",
      `In items, put only what is new and matters by his notes, most important first (rank 1, 2, ...), each with one line on why it matters to him. A few good things beat a list of headlines: at most ${TELL_CAP} are told.`,
      effort === "quick" ? "End by calling report once. Keep the look short: a few screens are enough." : "End by calling report once, when new things stop turning up or the time is up.",
    ].filter(Boolean).join("\n\n");
    const args = [cfg.piCli, "-p", "--mode", "json", "--session-dir", dir, "--no-mcp", "--no-skills", "--no-extensions", "--model", model];
    for (const e of ["screen.ts", "me.ts", "watch.ts", ...(ev ? ["research.ts"] : [])]) args.push("-e", join(ROOT, "house/pi-ext", e));
    args.push(prompt);
    this.stopped = null;
    const started = Date.now();
    const code = await new Promise((resolve) => {
      const child = spawn(cfg.node, args, {
        cwd: cfg.work,
        env: {
          ...process.env,
          PATH: `${cfg.bin}:${process.env.PATH}`,
          PI_CODING_AGENT_DIR: cfg.piAgentDir,
          GLASS_HOUSE_MODELS_RESOLVED: cfg.modelsResolved,
          GLASS_HOUSE_WAITING: cfg.waiting,
          GLASS_HOUSE_CHECKINS_FILE: cfg.checkinsFile,
          GLASS_HOUSE_WATCHES: cfg.watchesDir,
          GLASS_HOUSE_JUDGE_MODEL: cfg.judgeModel,
          GLASS_HOUSE_WATCH_OUT: out,
          GLASS_HOUSE_WATCH: name,
          ...(ev ? { GLASS_HOUSE_RESEARCH_DIR: ev.dir } : {}),
          PI_SKIP_VERSION_CHECK: "1",
          PI_TELEMETRY: "0",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      this.child = child;
      // its thinking and steps, one line each in the house console (Stage 18): Safari shows what it
      // looks at, the console what it makes of it
      let buf = "";
      child.stdout.on("data", (d) => {
        buf += d;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          try {
            const ev = JSON.parse(line);
            if (ev.type === "tool_execution_start") consoleLine(`watch ${name}: ${ev.toolName} ${JSON.stringify(ev.args || {}).slice(0, 100)}`);
            else if (ev.type === "message_end" && ev.message?.role === "assistant")
              for (const c of ev.message.content || []) {
                const t = (c.type === "thinking" ? c.thinking : c.type === "text" ? c.text : "") || "";
                if (t.trim()) consoleLine(`watch ${name}${c.type === "thinking" ? " (thinking)" : ""}: ${t.replace(/\s+/g, " ").slice(0, 200)}`);
              }
          } catch {}
        }
      });
      let err = "";
      child.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
      const t = setTimeout(() => this.abort(`it ran over ${target.lookMinutes} minutes`), limitMs(effort));
      child.on("exit", (c) => {
        clearTimeout(t);
        this.child = null;
        if (c && !this.stopped && err) this.log(`watch ${name}: pi exited ${c}: ${err.trim().split("\n").pop()}`);
        resolve(c);
      });
    });
    const secs = Math.round((Date.now() - started) / 1000);
    // the look's evidence file is closed with what the look came to
    const closeEvidence = (status) => {
      if (!ev) return null;
      Object.assign(ev.run, { status, endedAt: new Date().toISOString(), seconds: secs });
      saveRun(ev.dir, ev.run);
      const t = tally(readEvidence(ev.dir));
      return { file: `Research/looks/${ev.run.id}/evidence.md`, effort, angles: t.angles, searches: t.searches, read: t.places_read, claims: t.claims };
    };
    if (this.stopped) {
      this.log(`watch ${name}: stopped after ${secs} s (${this.stopped})`);
      return { stopped: this.stopped, evidence: closeEvidence("stopped") };
    }
    if (!existsSync(out)) {
      this.log(`watch ${name}: no report after ${secs} s (pi exited ${code})`);
      return { worth_telling: false, summary: `the look ended without a report (pi exited ${code})`, evidence: closeEvidence("no report") };
    }
    const report = JSON.parse(readFileSync(out, "utf8"));
    // what this look cost, from the session file its pi wrote
    const files = readdirSync(dir).filter((n) => n.endsWith(".jsonl")).map((n) => join(dir, n)).filter((f) => statSync(f).mtimeMs >= started - 1000);
    report.cost = lookCost(files).money;
    report.evidence = closeEvidence("done");
    report.seconds = secs;
    this.log(`watch ${name}: reported after ${secs} s: ${report.worth_telling ? "worth telling" : "nothing"}`);
    return report;
  }
}
