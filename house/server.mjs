// The house: one Node process on one port, on 127.0.0.1 or (inside its VM) the private address. It runs pi as a child in RPC mode,
// relays pi's events to every open page, and serves the chat page. Its state is pi's session
// files plus house.json (which conversation is open, which model and reasoning level); a restart
// rebuilds from them.
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, createReadStream, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, join, normalize, resolve } from "node:path";
import { ROOT, loadConfig } from "./config.mjs";
import { ResearchRun } from "./research-run.mjs";
import { runsOf } from "./research.mjs";
import { answerBrief, briefStarted, readBrief } from "./research-brief.mjs";
import { ownSkill } from "./memory.mjs";
import { Pi, endOrphanPi } from "./pi.mjs";
import { Relay, historyBefore, innerFor, lighten, windowed } from "./relay.mjs";
import { receive, send, waiting, watchDrops } from "./wall.mjs";
import { readEntries, branch, listSessions, summary, tokenTotals, told } from "./sessions.mjs";
import { LEVELS, levelsFor, splitModel } from "./models.mjs";
import { liveView, now as nowOf } from "./live.mjs";
import { oneList } from "./onelist.mjs";
import { nameConversation, needsTitle } from "./titles.mjs";
import { oneShot } from "./oneshot.mjs";
import { chosen } from "./models-file.mjs";
import { mayRun, readAllowance, writeLedger } from "./wallet.mjs";
import { answerWaiting, listWaiting, readWaiting, waitingCard } from "./waiting.mjs";
import { approve, raiseHeld } from "./skills-gate.mjs";
import { answeredSoul } from "./soul.mjs";
import { readStream } from "./specialists.mjs";
import { JOBS, agyModels, codexModels, mtimeOf, parse as parseModels, resolve as resolveModels, seedText, setLine, writeText } from "./models-file.mjs";
import { SignIns, overview as providersOverview, piProviders } from "./providers.mjs";
import { load as loadCliProviders, readCache as cliModelsCache } from "./cli-providers.mjs";
import { watch, watchFile } from "node:fs";
import { Wake } from "./wake.mjs";
import { Watcher } from "./watch.mjs";
import { digestGroups } from "./watches.mjs";
import { OFFERED, addWatch, lookFiles, readLooks, removeWatch, saveWatch, settleWatch, tellMeWords, watchRows } from "./watches.mjs";
import { execFile } from "node:child_process";
import { seedTeam, teamRows } from "./team.mjs";
import { readDisplay, writeDisplay } from "./display.mjs";
import { cutOffRunning, listPlans, planView, readPlan, updatePlan } from "./plans.mjs";
import { expected as expectedMakes, makes as listMakes, updateMake } from "./makes.mjs";
import { consoleLine, makeWindow } from "./console.mjs";
import { sweep, tidy } from "./workwin.mjs";
import { listMail, mailFile, openMessage } from "./mailbox.mjs";
import { sendFile } from "./files.mjs";
import { Library, shortLink } from "./library.mjs";
import { LibraryReader } from "./library-read.mjs";
import { embed, embedModel } from "./embed.mjs";
import { writeInterests } from "./interests.mjs";
import { longestRuns } from "./runs.mjs";
import { mtimeOf as fileTime, writeText as writeCheckins } from "./checkins.mjs";
import { outOfRoom, roomWords, researchRoomWhy } from "./room.mjs";
import { Recall, freshSettings, noteCovered, onDemandOn, noteCoveredUntil, notePrompt, readLoads, readNote, readWindow, runNow, runsSince, windowTokens, writeLoad, writeNote } from "./recall.mjs";
import { HOW_I_WAKE, available as contextAvailable, blockText, loadAll, loadOne, researchBlock, researchSkill, specOf, wakeText } from "./context.mjs";
import { SEED as DECISIONS_SEED, parse as parseDecisions, ask as askDecisions, decision as decisionOf, forMode, afterReply } from "./decide.mjs";
import { KeepGoing, whatItDid } from "./keep-going.mjs";
import { NightShift } from "./night-shift.mjs";
import { changedText, lookText, transcriptText, watchesText } from "./watch-admin.mjs";
import { SCREEN_NEEDED } from "./wake.mjs";

// The chat's reasoning set to Auto: the decision model picks each run's level (house/decide.mjs)
const AUTO = "auto";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[house]", ...a);

const cfg = loadConfig();
if (!cfg.host) {
  // started at login before the VM's network is up: exit, and launchd starts the house again
  console.error("No private network address yet.");
  process.exit(75);
}
for (const d of [cfg.data, cfg.sessions, cfg.work, cfg.logs, cfg.wallet, cfg.waiting, cfg.mail]) mkdirSync(d, { recursive: true });

// ---------------------------------------------------------------- state in files
function loadState() {
  try {
    return JSON.parse(readFileSync(cfg.stateFile, "utf8"));
  } catch {
    return {};
  }
}
// thinking: the level asked for, kept even while a model that cannot reason is chosen, so going
// back to one that can brings it back (pi clamps it to what the model takes)
const state = { current: null, model: cfg.model, thinking: null, ...loadState() };
const saveState = () =>
  writeFileSync(cfg.stateFile, JSON.stringify({ current: state.current, model: state.model, thinking: state.thinking }, null, 2) + "\n");

// ---------------------------------------------------------------- pi
const pi = new Pi(cfg);
const relay = new Relay();
let piState = null; // last get_state answer
let streaming = false;
let queue = { steering: [], followUp: [] };
let ready = null; // resolves when the current pi has answered get_state
let restarts = [];

let waiters = [];
function startPi() {
  pi.start({ sessionFile: state.current, model: state.model });
  ready = refreshState()
    // a choice that no longer works (a sign-in gone) must not keep pi from being ready
    .then(() => applyChoice().catch((e) => debug("choice not applied", e.message)))
    .then(() => waiters.splice(0).forEach((w) => w()))
    .catch((e) => debug("pi not ready", e.message));
  // his models file is settled once pi can list its models (not inside `ready`: that waits on it)
  ready.then(() => settleModels()).catch((e) => debug("models not settled", e.message));
  return ready;
}

// A request that arrives while pi is being restarted waits for the new pi instead of failing.
function whenPiReady(ms = 30000) {
  if (pi.up && piState) return ready;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(httpError(503, "pi is starting")), ms);
    waiters.push(() => {
      clearTimeout(t);
      resolve();
    });
  });
}

async function refreshState() {
  const r = await pi.send({ type: "get_state" });
  if (!r.success) throw new Error(r.error);
  piState = r.data;
  streaming = !!piState.isStreaming;
  if (state.current !== piState.sessionFile) {
    state.current = piState.sessionFile;
    saveState();
  }
  return piState;
}

// ---------------------------------------------------------------- code mode's inner calls
// A codemode script's own tool calls come as live events (with parentToolCallId) but pi keeps only
// their names and arguments in the session file, not what came back. The house keeps each one,
// output included, beside the conversation (Sessions/inner/<conversation file>), so the steps
// inside a script still show what they returned after a restart.
const innerStarts = new Map();
const DRAWN_DETAILS = ["specialist", "card", "researchAsk", "plan"];
const innerFile =(sessionFile) => join(cfg.sessions, "inner", sessionFile.split("/").pop());
const textOut = (r) => (typeof r === "string" ? r : (r?.content || []).map((c) => (c.type === "text" ? c.text : c.type === "image" ? "[image]" : "")).join(""));
function keepInner(ev) {
  if (ev.type === "tool_execution_start" && ev.parentToolCallId) innerStarts.set(ev.toolCallId, { args: ev.args, at: Date.now() });
  if (ev.type !== "tool_execution_end" || !ev.parentToolCallId || !state.current) return;
  const start = innerStarts.get(ev.toolCallId) || {};
  innerStarts.delete(ev.toolCallId);
  const out = textOut(ev.result);
  const rec = { id: ev.toolCallId, parent: ev.parentToolCallId, name: ev.toolName, args: start.args ?? ev.args, isError: !!ev.isError, durationMs: ev.durationMs, output: out.length > 20000 ? out.slice(0, 20000) + `\n… (${out.length - 20000} more characters not kept)` : out, at: new Date().toISOString() };
  // what the page draws from a call's details, which pi does not keep for inner calls: a specialist's
  // run (its stream), and a card put in front of him (30 Nov: a research card asked for inside a script
  // was made, but the page had nothing to draw it from, then or after a reload)
  for (const k of DRAWN_DETAILS) if (ev.result?.details?.[k]) rec[k] = ev.result.details[k];
  try {
    mkdirSync(join(cfg.sessions, "inner"), { recursive: true });
    appendFileSync(innerFile(state.current), JSON.stringify(rec) + "\n");
  } catch (e) {
    debug("inner call not kept", e.message);
  }
}
// where a specialist's run kept its stream (house/pi-ext/specialists.ts names it by the call id)
const streamFile = (callId) => join(cfg.sessions, "specialists", `${String(callId).replace(/[^A-Za-z0-9_-]/g, "_")}.json`);
const innerCalls = (sessionFile) => {
  if (!sessionFile) return [];
  try {
    return readFileSync(innerFile(sessionFile), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l))
      .map((r) => (r.name === "hand_over" && !r.specialist ? { ...r, specialist: readStream(streamFile(r.id)) || undefined } : r));
  } catch {
    return [];
  }
};

// ---------------------------------------------------------------- the specialists' runs
// A hand_over run writes its stream to Sessions/specialists/<call id>.json as it goes. pi's file
// keeps the finished run (in the step's result); a run pi never finished (the house or pi was
// restarted while it worked) is shown from the stream file instead.
function unfinishedSpecialists(entries) {
  const out = {};
  const results = new Set();
  const calls = [];
  for (const e of branch(entries)) {
    const m = e.type === "message" ? e.message : null;
    if (m?.role === "toolResult") results.add(m.toolCallId);
    if (m?.role === "assistant") for (const c of m.content || []) if (c.type === "toolCall" && c.name === "hand_over") calls.push(c.id);
  }
  const live = new Set((relay.run?.events || []).filter((ev) => ev.type === "tool_execution_start").map((ev) => ev.toolCallId));
  for (const id of calls) {
    if (results.has(id) || live.has(id)) continue;
    const run = readStream(streamFile(id));
    if (run) out[id] = run;
  }
  return out;
}

pi.on("event", (ev) => {
  if (ev.type === "agent_start") streaming = true;
  keepInner(ev);
  if (ev.type === "queue_update") queue = { steering: ev.steering || [], followUp: ev.followUp || [] };
  relay.event(ev);
  if (ev.type === "turn_end") {
    relay.broadcast({ kind: "tokens", tokens: currentTokens() });
    // only a turn that goes on to another model call (it asked for tools) can be cut short
    if (ev.message?.stopReason === "toolUse") checkWallet();
  }
  if (ev.type === "agent_settled") {
    streaming = false;
    stoppedForWallet = false;
    // a choice made in Settings during the run is taken now (choose())
    if (choiceWaiting) {
      choiceWaiting = false;
      settleModels().catch((e) => debug("models not settled", e.message));
    }
    ledger();
    // a run through an app (Claude Code) writes its plan limits a moment after the run settles
    // (Wallet/cli-calls.jsonl); the ledger is built again then, so its note carries them
    setTimeout(ledger, 4000);
    const ran = relay.run;
    const said = [...(ran?.events || [])].reverse().find((e) => e.type === "message_end" && e.message?.role === "assistant" && (e.message.content || []).some((c) => c.type === "text" && c.text?.trim()));
    const reply = said ? said.message.content.filter((c) => c.type === "text").map((c) => c.text).join("").trim() : "";
    // a deep research run's turns are the house's to follow up (house/research-run.mjs), not a
    // long run for the wake engine to tell him about: its report reaches Mail with a push
    const wasResearch = !!research?.active();
    // a request that filled its model's window is said, not passed off as a whole answer (house/room.mjs)
    try {
      const room = outOfRoom(ran?.events, piModels || []);
      if (room) houseSays(roomWords(room));
    } catch (e) {
      debug("room not checked", e.message);
    }
    if (!wasResearch) try {
      wake?.runEnded({ reply: event_aborted(ev) ? "" : reply, file: state.current, startedAt: ran?.startedAt || Date.now() });
    } catch (e) {
      debug("wake not told", e.message);
    }
    // a skill fetched during the run waits for his yes from now, not from the next run
    try {
      if (cfg.me) raiseHeld(cfg.skills, cfg.waiting);
    } catch (e) {
      debug("skills not checked", e.message);
    }
    queue = { steering: [], followUp: [] };
    relay.endRun();
    nameSoon(state.current);
    // fresh start: the new messages become searchable and the note of where things stand is written again
    recall.update();
    noteSoon();
    refreshState()
      .catch(() => {})
      .finally(() => {
        relay.broadcast(snapshot());
        if (wasResearch) research.settled().catch((e) => console.log(`[${new Date().toISOString()}] research: ${e.message}`));
        // a run pi asked for (start_research) or his card's answers came in while it worked: now; and
        // if none, it carries on when it asked to or its reply promised more (house/keep-going.mjs)
        else
          research
            .settledIdle()
            .catch((e) => {
              console.log(`[${new Date().toISOString()}] research not started: ${e.message}`);
              // one he asked for while it worked: he hears why it did not start
              if (e.plain) houseSays(e.message);
              return null;
            })
            .then((started) => (started ? null : carryOn({ ran, reply, aborted: event_aborted(ev) })))
            .catch((e) => console.log(`[${new Date().toISOString()}] not carried on: ${e.message}`));
      });
  }
});

// pi died on its own: say so to the pages, then start a new one on the same conversation. Several
// deaths in a minute means something is wrong with pi itself, so the house waits longer.
pi.on("exit", ({ code, signal, expected }) => {
  piState = null;
  if (expected) return;
  debug("pi exited", code, signal);
  streaming = false;
  queue = { steering: [], followUp: [] };
  if (relay.run) relay.event({ type: "house_pi_exited", code, signal });
  relay.endRun();
  relay.broadcast(snapshot());
  const now = Date.now();
  restarts = [...restarts.filter((t) => now - t < 60000), now];
  const wait = restarts.length > 3 ? 15000 : 500;
  setTimeout(() => {
    if (!pi.up) startPi().then(() => relay.broadcast(snapshot()));
  }, wait);
});

const event_aborted = (ev) => !!ev.aborted;

// ---------------------------------------------------------------- the wallet
// The ledger is rebuilt from the session files at start, after every run and before every check,
// so it is never a second account that could drift from pi's own.
const ledger = () => {
  try {
    return writeLedger({ sessions: cfg.sessions, wallet: cfg.wallet });
  } catch (e) {
    debug("ledger not written", e.message);
  }
};
const planNow = () => piState?.model?.provider || splitModel(state.model).provider;
// a model priced at nothing (a local one, like the Studio's Inkling 2 Mini) can't spend his money
const freeNow = () => {
  const c = piState?.model?.cost;
  return !!c && !c.input && !c.output && !c.cacheRead && !c.cacheWrite;
};
const wallet = () => mayRun({ sessions: cfg.sessions, wallet: cfg.wallet, plan: planNow(), free: freeNow() });

// ---------------------------------------------------------------- his model choices
// One plain file holds which model does which job (house/models-file.mjs). The house settles it
// at start, at the start of every run, and whenever the keeper brings in his edit; each job then
// reads what was settled. What can't be used is said in the chat, once, and that job keeps its
// last good choice.
const seedModels = () =>
  seedText({
    chat: state.model,
    chatThinking: state.thinking,
    screen: process.env.GLASS_HOUSE_SCREEN_MODEL || state.model,
    nightly: process.env.GLASS_HOUSE_NIGHTLY_MODEL || "openrouter/z-ai/glm-5.3-flash",
  });
// His models file lives in Me/ now (23 Nov); the copy the keeper used to keep in step is moved in
// once, without a judge line (the judge's model is set from the Mac).
{
  const old = join(cfg.data, "models.txt");
  if (cfg.modelsFile !== old && existsSync(old)) {
    if (!existsSync(cfg.modelsFile)) writeText(cfg.modelsFile, readFileSync(old, "utf8").replace(/^judge:.*\n/m, "").replace(/; judge says whether a click or keystroke there would act as you\. Cheap models for all three\./, ". Cheap models for both. The judge's model is set on the Mac (~/Glass House/judge.txt)."));
    renameSync(old, old + ".moved-to-Me");
  }
}
if (!existsSync(cfg.modelsFile)) writeText(cfg.modelsFile, seedModels());
let modelsSaid = new Set(); // problems already said, so each is said once while it stands
// Claude Code's models, as Claude Code itself last said (house/cli/claude-models.sh, kept on disk)
const claudeModels = () => {
  const m = cliModelsCache()["claude-code"]?.models;
  return m ? m.map((x) => x.id) : null;
};
let piModels = null;
async function settleModels() {
  if (!piModels && pi.up) piModels = await models().catch(() => null);
  const offers = { pi: piModels, codex: codexModels(), agy: await agyModels().catch(() => null), claude: claudeModels() };
  const r = resolveModels({ file: cfg.modelsFile, resolvedFile: cfg.modelsResolved, offers, fallback: parseModels(seedModels()).choices });
  const now = new Set(r.problems);
  for (const p of r.problems) if (!modelsSaid.has(p)) houseSays(`Your models file (~/Glass House/models.txt): ${p}`);
  modelsSaid = now;
  // the chat's choice: set in pi when it differs, while it is idle (Settings does the same)
  const chat = r.jobs.chat;
  if (chat && !streaming && (chat.model !== state.model || (chat.thinking || null) !== (state.thinking || null))) {
    const was = { model: state.model, thinking: state.thinking };
    Object.assign(state, { model: chat.model, thinking: chat.thinking || state.thinking });
    try {
      await applyChoice();
      saveState();
      relay.broadcast(snapshot());
    } catch (e) {
      Object.assign(state, was);
      houseSays(`Your models file: I couldn't switch the chat to ${chat.model}: ${e.message}. Keeping ${was.model}.`);
    }
  }
  return r;
}
// An edit to his file holds for every job at once, not only from the chat's next run: the wake, the
// watches and the chores read what was settled (28 Nov: moving them to MiMo waited for a chat run).
// Polled by path, so an editor that replaces the file is seen too.
watchFile(cfg.modelsFile, { interval: 5000 }, (now, before) => {
  if (now.mtimeMs !== before.mtimeMs) settleModels().catch((e) => debug("models not settled", e.message));
});

// Words the house says in the chat itself (a run it would not start), kept per conversation
// until the house restarts. They are not in pi's file: pi never saw them.
let houseNotes = [];
function houseSays(text) {
  const note = { file: state.current, at: historyBefore(branch(currentEntries()), null).length, text, time: new Date().toISOString() };
  houseNotes.push(note);
  relay.broadcast({ kind: "pi", ev: { type: "house_note", text } });
}

// A run going when the day's allowance runs out is stopped after the step it is on, so the worst
// case is the allowance plus one model call.
let stoppedForWallet = false;
function checkWallet() {
  if (stoppedForWallet) return;
  let w;
  try {
    w = wallet();
  } catch (e) {
    return debug("wallet check failed", e.message);
  }
  if (w.ok) return;
  stoppedForWallet = true;
  // the Diary writer (pi-ext/memory.ts) reads this, so the stop is not put down as Anoop's
  try {
    writeFileSync(join(cfg.wallet, "stopped.json"), JSON.stringify({ at: new Date().toISOString(), why: "the day's allowance was spent" }) + "\n");
  } catch {}
  houseSays(`${w.why.replace("I won't start another run", "I stopped this run, and won't start another")}`);
  if (research?.active()) research.ending = "house";
  stop().catch(() => {});
}

const currentEntries = () => (state.current ? readEntries(state.current) : []);
const currentTokens = () => tokenTotals(currentEntries());

function pictureOf(q) {
  // one from the run going (house/relay.mjs keep): kept until the next run begins
  if (q.get("run")) return relay.pictures.get(q.get("run")) || null;
  const name = q.get("f") || "";
  if (!/^[\w.-]+\.jsonl$/.test(name)) return null;
  const e = readEntries(join(cfg.sessions, name)).find((x) => x.id === q.get("e"));
  const m = e?.type === "message" ? e.message : null;
  const k = q.get("k") || "";
  if (!m) return null;
  if (k === "after") return m.details?.after ? { type: "image/jpeg", data: m.details.after } : null;
  const c = /^c\d+$/.test(k) ? m.content?.[Number(k.slice(1))] : null;
  return c?.type === "image" && c.data ? { type: c.mimeType || "image/png", data: c.data } : null;
}

// The page's own version: a hash of the page files as this house serves them. An open page that
// finds it differs (a deploy while the Mac app or the phone kept the old page) loads itself again;
// before, both apps went on showing the old page until reloaded by hand.
const PAGE_VERSION = (() => {
  const h = createHash("sha1");
  const walk = (d) => {
    for (const n of readdirSync(d).sort()) {
      const f = join(d, n);
      if (statSync(f).isDirectory()) walk(f);
      else h.update(n).update(readFileSync(f));
    }
  };
  try {
    walk(cfg.page);
  } catch {}
  return h.digest("hex").slice(0, 12);
})();

// The history of a conversation as a page is sent it: its latest part (house/relay.mjs windowed),
// with the house's notes and code mode's calls for that part, and the decisions made in it. A page
// asks for the part before when he scrolls up to it (GET /api/history), and for a whole message when
// he opens a fold whose long texts were cut (GET /api/full).
function historyPart(file, messages, run = null) {
  const w = windowed(messages, houseNotes.filter((n) => n.file === file));
  const first = Date.parse(w.messages.find((m) => m.at)?.at || "") || 0;
  const last = Date.parse(w.messages.findLast((m) => m.at)?.at || "") || 0;
  // a decision is made a moment before the message it is for is written
  const decisions = decisionsOf(file).filter((d) => !first || (Date.parse(d.at) >= first - 120000 && (run || Date.parse(d.at) <= last + 120000)));
  return { history: w.messages, from: w.from, notes: w.notes, inner: innerFor(innerCalls(file), w.messages, run?.events), decisions };
}
// a conversation's file, from the name a page has (only files among his conversations)
function sessionNamed(name) {
  if (!/^[\w.-]+\.jsonl$/.test(String(name || ""))) throw httpError(400, "Which conversation?");
  const f = join(cfg.sessions, name);
  if (!existsSync(f)) throw httpError(404, "No such conversation");
  return f;
}

function snapshot() {
  const entries = currentEntries();
  const sum = state.current && existsSync(state.current) ? summary(state.current) : { file: state.current, title: "New conversation" };
  const part = historyPart(state.current, lighten(historyBefore(branch(entries), relay.run), state.current), relay.run);
  return {
    kind: "snapshot",
    // where pi works and the home folder, so the page can show paths short
    session: { file: state.current, id: piState?.sessionId, title: sum.title, cwd: cfg.work, home: homedir() },
    history: part.history,
    // messages before the first one here, and the notes in this part, placed as it is
    from: part.from,
    run: relay.run ? { startedAt: relay.run.startedAt, events: relay.run.events } : null,
    state: {
      // whether token and spend numbers show (house/display.mjs); off by default
      showSpend: readDisplay(cfg.data).showSpend,
      piUp: pi.up,
      streaming,
      model: piState?.model ? { provider: piState.model.provider, id: piState.model.id, name: piState.model.name, reasoning: !!piState.model.reasoning } : null,
      thinkingLevel: piState?.thinkingLevel,
      // what Settings chose; the effective level above is pi's, clamped to the model (on Auto, the
      // level the decision model picked for the last run)
      choice: { model: state.model, thinking: state.thinking },
    },
    // what the decision model decided for each run of this part (on Auto)
    decisions: part.decisions,
    queue,
    tokens: tokenTotals(entries),
    notes: part.notes,
    waiting: waitingNow(),
    mail: mailNow(),
    inner: part.inner,
    specialists: unfinishedSpecialists(entries),
    research: research?.progress() || null,
    page: PAGE_VERSION,
    researchDone: research ? runsOf(cfg.research, state.current) : [],
  };
}

// ---------------------------------------------------------------- waiting for you
// A request from this computer itself (pi's shell can reach the house) rather than from the Mac.
// When the keeper runs on this same Mac (the Mac Studio, Stage 23), everything it relays from his Mac and
// phone also comes from loopback; it then stamps those requests with a key from its own file
// (GLASS_HOUSE_KEEPER_KEY, a path), and a stamped request is his. On one account pi could read that file
// if it went looking: the stamp keeps pi from answering its own cards in the ordinary course of its work,
// it is not a wall (a wall would be a second macOS account).
// read when needed (and kept once found), so the house and the keeper may start in either order
let keeperKeySeen = null;
const keeperKey = () => {
  if (keeperKeySeen || !process.env.GLASS_HOUSE_KEEPER_KEY) return keeperKeySeen;
  try {
    keeperKeySeen = readFileSync(process.env.GLASS_HOUSE_KEEPER_KEY, "utf8").trim() || null;
  } catch {}
  return keeperKeySeen;
};
const fromInside = (req) => {
  const a = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
  const key = keeperKey();
  if (key && req.headers["x-glass-house-keeper"] === key) return false;
  return a === cfg.host || a === "127.0.0.1" || a === "::1";
};
// The open items, each with the card the chat draws for it, read from the files every time.
const waitingNow = () => listWaiting(cfg.waiting, { open: true }).map((item) => ({ item, card: waitingCard(item) }));
let waitingTimer = null;
const tellWaiting = () => {
  clearTimeout(waitingTimer);
  waitingTimer = setTimeout(() => {
    const now = waitingNow();
    relay.broadcast({ kind: "waiting", waiting: now });
    // a card made while nothing runs is a reason to wake (house/wake.mjs)
    wake?.cards(now.map((w) => w.item), streaming);
  }, 150);
};
try {
  watch(cfg.waiting, tellWaiting);
} catch (e) {
  debug("waiting not watched", e.message);
}

// What happens once an item is answered depends on who asked: a question pi asked comes back to
// pi as Anoop's next message (starting a run, or steering the one going). Sending is done on the
// Mac by the keeper before the answer reaches here (vm/keeper.mjs), and pi is told what happened.
const ACTED = {
  question: (item) => `[answered "${item.title}": ${item.answer.label}]`,
  soul: (item, done) => `[${done}]`,
  skill: (item) => (item.answer.value === "yes" ? `[Anoop said yes to the skill "${item.about.name}"; you have it from your next run]` : `[Anoop said no to the skill "${item.about.name}"; it stays in Me/how-to but is not loaded]`),
  send: (item, done) => (item.answer.value === "yes" ? `[Anoop said yes to "${item.title}"; ${done || "the Mac did not say it was sent"}]` : `[Anoop said no to "${item.title}"; nothing was sent]`),
  act: (item) =>
    item.answer.value === "yes"
      ? `[Anoop said yes to "${item.title}". Do exactly that action once now: ${item.about.tool} ${JSON.stringify(item.about.params)}, on ${item.about.url || "the same page"}. First bring the browser to the front on that page and look, so the action lands where he saw it on the card. If the screen has moved on, it will be held again.]`
      : `[Anoop said no to "${item.title}". Don't do it.]`,
};
async function answered(item, done) {
  const say = ACTED[item.kind]?.(item, done);
  if (!say) return;
  try {
    await prompt(say);
  } catch (e) {
    debug("answer not passed on", e.message);
  }
}

// ---------------------------------------------------------------- actions
// A run being started: its decision is made before pi is asked. A message that comes in meanwhile waits
// for it, then steers it (29 Nov: a wake and his "Thanks!" came in the same second; both passed the
// streaming check, pi refused his, and the house took itself for idle while the wake ran on).
let starting = null;
// `research`: a prompt of a deep research run (house/research-run.mjs), its own work (see startRun).
// `quiet`: a run it carries on by itself (house/keep-going.mjs): loaded as any run, with no hint.
async function prompt(text, { self = false, research = null, quiet = false } = {}) {
  await whenPiReady();
  // A watch's look is stopped only when a chat run needs the screen (house/pi-ext/screen.ts claims it,
  // POST /api/screen/claim), and then looks again once the chat is idle. Until 29 Nov every message he
  // sent stopped it, "thanks" too, and that look was lost: Reddit's 11:00 look, 12.8 minutes in.
  while (starting) await starting;
  if (streaming) {
    // a message while it works steers the run: delivered after the current step, before the next model call
    const r = await pi.send({ type: "prompt", message: text, streamingBehavior: "steer" });
    if (!r.success) throw httpError(500, r.error);
    return { steered: true };
  }
  let started;
  starting = new Promise((resolve) => (started = resolve));
  try {
    return await startRun(text, { self, research, quiet });
  } finally {
    starting = null;
    started();
  }
}

async function startRun(text, { self, research = null, quiet = false }) {
  // his models file, as it is now: an edit holds from this run
  await settleModels().catch((e) => debug("models not settled", e.message));
  // the allowance is the house's to enforce, before pi is asked anything
  const w = wallet();
  if (!w.ok) {
    houseSays(w.why);
    return { refused: true, why: w.why };
  }
  // On Auto the decision model picks this run's thinking first (about a fifth of a second); a hint it
  // adds goes to pi with his words, and the pages leave it out of his bubble. When every message starts
  // empty it also names what this message needs, and the house loads that in front of it.
  let message = text;
  // a run he started: what it carries on by itself is counted again from here
  if (!self && !research) {
    keepGoing.his();
    lastHisAt = Date.now();
  }
  const fresh = freshSettings(cfg.sessions);
  const empty = fresh.on && fresh.mode === "empty";
  if (research) {
    // A deep research run is its own work (29 Nov, Anoop: "just share it the tools and the research
    // question"): the decision model picks only its thinking, and it starts with its brief and method
    // (house/context.mjs researchBlock), not the chat's exchanges, the note or a hint.
    if (state.thinking === AUTO) await decideRun(text, { self: true, research: true, setLevel: true, empty: false }).catch((e) => debug("not decided", e.message));
    if (empty) writeLoad(cfg.sessions, { for: text.slice(0, 300), at: new Date().toISOString(), loaded: ["deep research"], block: researchBlock({ brief: research.brief || "", skill: researchSkill(cfg.skills) }) });
  } else if (state.thinking === AUTO || empty) {
    const d = await decideRun(text, { self, quiet, setLevel: state.thinking === AUTO, empty }).catch((e) => (debug("not decided", e.message), null));
    message = quiet ? text : withHints(text, d);
  }
  streaming = true;
  relay.beginRun();
  // pages show the request at once; pi's own user message replaces it when it arrives
  relay.event({ type: "house_prompt", text });
  const r = await pi.send({ type: "prompt", message });
  if (!r.success) {
    streaming = false;
    relay.endRun();
    relay.broadcast(snapshot());
    throw httpError(500, r.error);
  }
  return { started: true };
}

// Stop means stop: drop anything queued (abort would otherwise go on to it), then abort. pi answers
// abort once it is idle. Taking the request back is done in pi by house/pi-ext/withdraw.ts.
async function stop() {
  keepGoing.stopped();
  if (!pi.up) return { idle: true };
  await pi.send({ type: "clear_queue" });
  const r = await pi.send({ type: "abort" });
  return { idle: !!r.success };
}

async function whileIdle(fn) {
  await whenPiReady();
  if (streaming) throw httpError(409, "It is working. Stop it first.");
  const out = await fn();
  await refreshState();
  relay.broadcast(snapshot());
  return out;
}

// The choice in Settings holds for every conversation: pi starts a new one on its own default
// model and resumes an old one on the model it last used, so the house sets the chosen model and
// level again whenever they differ. Each change pi makes is written into the session file.
async function applyChoice() {
  const s = await refreshState();
  if (state.model && `${s.model?.provider}/${s.model?.id}` !== state.model) {
    const { provider, id } = splitModel(state.model);
    const r = await pi.send({ type: "set_model", provider, modelId: id });
    if (!r.success) throw httpError(400, r.error);
  }
  // on Auto the level is set per run, just before it starts (decideRun)
  if (state.thinking && state.thinking !== AUTO) {
    const r = await pi.send({ type: "set_thinking_level", level: state.thinking });
    if (!r.success) throw httpError(400, r.error);
  }
  return refreshState();
}

// ---------------------------------------------------------------- fresh start with recall
// Each model call sees a window of the conversation led by a note of where things stand (house/pi-ext/
// recall.ts); the rest is found by recall's two searches. The window holds still between rebuilds, so the
// note is needed only when one nears: the house writes it with the chores model (see chores()), behind the reply,
// once the window passes 60% of the rebuild point, covering every run since the note was last written
// (house/recall.mjs). Writing it after every reply kept Inkling's one slot busy (28 Nov: 8-12 s waits).
// how it wakes when every message starts empty: his file from now on (house/context.mjs)
if (cfg.me && !existsSync(join(cfg.me, "how-i-wake.md"))) writeText(join(cfg.me, "how-i-wake.md"), HOW_I_WAKE);
const recall = new Recall({ sessions: cfg.sessions, log: (m) => console.log(`[${new Date().toISOString()}] ${m}`) });
let noting = null;
let noteAgain = false;
function noteSoon() {
  const fresh = freshSettings(cfg.sessions);
  if (!fresh.on || !state.current) return;
  if (noting) return void (noteAgain = true);
  const file = state.current;
  const entries = currentEntries();
  // the window needs it only as a rebuild nears; when every message starts empty, after every reply
  if (fresh.mode !== "empty" && windowTokens(entries, readWindow(cfg.sessions, file)) < fresh.rebuildAt * 0.6) return;
  const runs = runsSince(entries, noteCovered(cfg.sessions, file));
  if (!runs.text) return;
  const job = chores();
  noting = (async () => {
    const r = await oneShot({ prompt: notePrompt(readNote(cfg.sessions, file), runs.text), model: job.model, thinking: job.thinking, what: "the note of where things stand", wallet: cfg.wallet, piCli: cfg.piCli, piAgentDir: cfg.piAgentDir, node: cfg.node, timeoutMs: 120000 });
    writeNote(cfg.sessions, file, r.text);
    noteCoveredUntil(cfg.sessions, file, runs.until);
  })()
    .catch((e) => debug("note not written", e.message))
    .finally(() => {
      noting = null;
      if (noteAgain) {
        noteAgain = false;
        noteSoon();
      }
    });
}
// The small jobs behind the chat (naming, the note) use the "chores" line of his models file, so they
// can run on a model other than the chat's; without one, the chat's own model, thinking off.
function chores() {
  const c = chosen(cfg.modelsResolved, "chores");
  if (c) return { model: c.model, thinking: c.thinking || "off" };
  return { model: piState?.model ? `${piState.model.provider}/${piState.model.id}` : state.model, thinking: "off" };
}
const shownPiece = (r) => ({ file: r.file, at: r.at, who: r.who, text: r.text, score: r.score });

// ---------------------------------------------------------------- the decision model (Auto)
// His file of decisions (Me/decisions.md) is read before every run, so one he adds is asked from his next
// message. Each decision is kept beside the conversation (Sessions/decisions/<file>.jsonl) and sent to the
// pages, which show it under the reply.
const decisionsFile = (file) => join(cfg.sessions, "decisions", `${String(file).split("/").pop()}`);
function decisionsOf(file) {
  if (!file) return [];
  try {
    return readFileSync(decisionsFile(file), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch {
    return [];
  }
}
let decisionsSaid = new Set();
// Where the last run starts in saved entries: his (or the house's) message that does not follow a tool's result.
// where the run now began in the conversation's entries (house/recall.mjs runNow decides it)
function lastRunStart(entries) {
  const at = [];
  const messages = [];
  entries.forEach((e, i) => {
    if (e?.type !== "message") return;
    at.push(i);
    messages.push(e.message);
  });
  const { start } = runNow(messages, readLoads(cfg.sessions));
  return start < 0 ? entries.length : at[start];
}

function lastReplyText() {
  const ents = currentEntries();
  for (let i = ents.length - 1; i >= 0; i--) {
    const m = ents[i].type === "message" ? ents[i].message : null;
    if (m?.role !== "assistant") continue;
    const t = (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    if (t) return t;
  }
  return "";
}
const withHints = (text, d) => (d?.hints?.length ? `${text}\n\n[From the decision model: ${d.hints.join(" ")}]` : text);

// What this message starts with, when every message starts empty: what the decision named, loaded by the
// house (house/context.mjs) and kept for pi's context hook (house/pi-ext/recall.ts) to put in front of it.
const contextWhere = (message) => ({ me: cfg.me, watches: cfg.watchesDir, sessions: cfg.sessions, file: state.current, entries: currentEntries(), message, recall, library: cfg.library, models: cfg.modelsResolved, team: cfg.teamDir, skills: cfg.skills });
async function loadFor(message, d) {
  const where = contextWhere(message);
  const parts = await loadAll(d.loads || [], where);
  const older = where.entries.filter((e) => e?.type === "message" && e.message?.role !== "system").length;
  writeLoad(cfg.sessions, { for: message.slice(0, 300), at: new Date().toISOString(), loaded: parts.map((p) => p.name), block: blockText(parts, older, wakeText(cfg.me), { onDemand: onDemandOn(cfg.sessions) }) });
  return parts.map((p) => p.name);
}

async function decideRun(text, { self = false, research = false, quiet = false, setLevel = true, empty = false } = {}) {
  const file = cfg.decisionsFile;
  if (!existsSync(file)) writeText(file, DECISIONS_SEED);
  const parsed = parseDecisions(readFileSync(file, "utf8"));
  const { problems } = parsed;
  // blocks marked "only: empty start" (load this, look that up first) hold only when every message starts empty
  const decisions = forMode(parsed.decisions, { empty });
  const now = new Set(problems);
  for (const p of problems) if (!decisionsSaid.has(p)) houseSays(`Your decisions file (Me/decisions.md): ${p}`);
  decisionsSaid = now;
  const model = piState?.model;
  // everything the house knows about this run; each decision in his file sees all of it
  const context = {
    latest_message: text.slice(0, 3000),
    glass_house_previous_reply: lastReplyText().slice(-800),
    // a new conversation has nothing earlier to load
    messages_in_this_conversation: currentEntries().filter((e) => e?.type === "message" && ["user", "assistant"].includes(e.message?.role)).length,
    started_by: research ? "the house: a step of a deep research run" : self ? "Glass House itself (it woke, a watch found something, or a step of its own work)" : "Anoop",
    time_now: new Date().toLocaleString("en-US", { weekday: "long", year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }),
    chosen_model: model?.name || model?.id || "",
    its_thinking_levels: levelsFor(model),
  };
  let d;
  try {
    const r = await askDecisions({ decisions, context, model });
    d = decisionOf({ ...r, decisions, model, message: text });
  } catch (e) {
    d = decisionOf({ decisions, model, message: text, fallback: e.name === "TimeoutError" ? "no answer in time" : e.message });
  }
  if (d.level && setLevel) {
    const r = await pi.send({ type: "set_thinking_level", level: d.level });
    if (!r.success) debug("decided level not set", r.error);
  }
  if (!setLevel) d.level = null; // not on Auto: the run keeps the level he chose
  if (empty) {
    try {
      d.loaded = await loadFor(quiet ? text : withHints(text, d), d);
      d.words = [d.words, `loaded: ${d.loaded.join(", ") || "nothing"}`].filter(Boolean).join(" · ");
    } catch (e) {
      debug("nothing loaded", e.message);
    }
  }
  try {
    mkdirSync(join(cfg.sessions, "decisions"), { recursive: true });
    // with what the decision model was shown, so the nightly learning can ask it again (house/learn.mjs)
    if (state.current) appendFileSync(decisionsFile(state.current), JSON.stringify({ ...d, context }) + "\n");
  } catch (e) {
    debug("decision not kept", e.message);
  }
  relay.broadcast({ kind: "decision", decision: d });
  return d;
}

const openSession = (file) =>
  whileIdle(async () => {
    const path = resolve(file);
    if (!path.startsWith(resolve(cfg.sessions) + "/") || !existsSync(path)) throw httpError(404, "No such conversation");
    const r = await pi.send({ type: "switch_session", sessionPath: path });
    if (!r.success) throw httpError(500, r.error);
    await applyChoice();
  });

const newSession = () =>
  whileIdle(async () => {
    const r = await pi.send({ type: "new_session" });
    if (!r.success) throw httpError(500, r.error);
    await applyChoice();
  });

async function models() {
  await whenPiReady();
  const r = await pi.send({ type: "get_available_models" });
  if (!r.success) throw httpError(500, r.error);
  return r.data.models.map((m) => ({
    provider: m.provider,
    id: m.id,
    name: m.name,
    reasoning: !!m.reasoning,
    levels: levelsFor(m),
    contextWindow: m.contextWindow,
    cost: m.cost ? { input: m.cost.input, output: m.cost.output } : null,
  }));
}

// Settings: a model, a level, or both. Taken only while idle, so it applies from the next turn.
// While a run is going (often one of its own: a watch, a wake), the choice is written into his file at
// once and taken when the run ends, as a hand edit is. Refusing it left the sheet dead for minutes while
// the watches ran back to back (28 Nov: Auto could not be picked).
let choiceWaiting = false;
const choose = async ({ provider, id, level }) => {
  if (level != null && level !== AUTO && !LEVELS.includes(level)) throw httpError(400, `No such level: ${level}`);
  if (!streaming) return chooseNow({ provider, id, level });
  const want = { model: provider && id ? `${provider}/${id}` : state.model, thinking: level ?? state.thinking };
  const text = existsSync(cfg.modelsFile) ? readFileSync(cfg.modelsFile, "utf8") : seedModels();
  writeText(cfg.modelsFile, setLine(text, "chat", want));
  choiceWaiting = true;
  await settleModels();
  return { model: want.model, thinkingLevel: piState?.thinkingLevel, waiting: true };
};
const chooseNow = ({ provider, id, level }) =>
  whileIdle(async () => {
    const want = { model: provider && id ? `${provider}/${id}` : state.model, thinking: level ?? state.thinking };
    const was = { model: state.model, thinking: state.thinking };
    Object.assign(state, want);
    try {
      await applyChoice();
    } catch (e) {
      Object.assign(state, was);
      throw e;
    }
    saveState();
    // the sheet and his file never disagree: the choice is written into the file's chat line
    try {
      const text = existsSync(cfg.modelsFile) ? readFileSync(cfg.modelsFile, "utf8") : seedModels();
      writeText(cfg.modelsFile, setLine(text, "chat", { model: state.model, thinking: state.thinking }));
      await settleModels();
    } catch (e) {
      debug("models file not written", e.message);
    }
    return { model: `${piState.model?.provider}/${piState.model?.id}`, thinkingLevel: piState.thinkingLevel };
  });

// ---------------------------------------------------------------- it carries on (29 Nov)
// keep_going's next step, or a nudge when its reply promised more (house/keep-going.mjs). Its runs go
// through prompt() like a wake's, so the allowance, the models file and the steering hold for them too.
const keepGoing = new KeepGoing({
  check: ({ decisions, context }) => askDecisions({ decisions, context, model: piState?.model }).then((r) => r.answers),
  // only when nothing else has started meanwhile (his message, a wake, a research run)
  start: (text) => (streaming || starting ? null : prompt(text, { self: true, quiet: true })),
  says: (text) => houseSays(text),
  log: (m) => debug(m),
});
async function carryOn({ ran, reply, aborted }) {
  let decisions = [];
  try {
    if (existsSync(cfg.decisionsFile)) decisions = afterReply(parseDecisions(readFileSync(cfg.decisionsFile, "utf8")).decisions);
  } catch (e) {
    debug("decisions not read", e.message);
  }
  const message = (ran?.events || []).find((e) => e.type === "house_prompt")?.text || "";
  // the decision model judges the work against what was asked: for a run it carried on by itself, the
  // message that began the chain, not the house's "carry on" (29 Nov: that alone read as unfinished work)
  const asked = keepGoing.asked(message);
  const r = await keepGoing.ended({
    reply,
    aborted,
    research: !!research?.active(),
    decisions,
    context: {
      latest_message: asked.slice(0, 2000),
      glass_house_reply: reply.slice(-2000),
      // what the run really did, for a reply that says it did something (30 Nov)
      what_it_did: whatItDid((ran?.events || []).filter((e) => e.type === "tool_execution_end").map((e) => ({ name: e.toolName, isError: !!e.isError, output: textOut(e.result) }))),
      started_by: /^\[(woke|keep going|A message from)/.test(message) ? "Glass House itself" : "Anoop",
      time_now: new Date().toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" }),
    },
  });
  // one line in the console and the log, to check it by (house/keep-going.mjs)
  const said = (a) => (a?.type === "choice" ? `${a.choice} ${Math.round((a.probabilities?.[a.choice] ?? 0) * 100)}%` : `${Math.round((a?.noul ?? 0) * 100)}%`);
  if (r.did !== "nothing" || r.answers) {
    const line = `carry on: ${r.did}${r.why ? ` (${r.why})` : ""}${r.answers ? ` · ${Object.entries(r.answers).map(([n, a]) => `${n}: ${said(a)}`).join(", ")}` : ""}`;
    consoleLine(line);
    console.log(`[${new Date().toISOString()}] ${line}`);
  }
  return r;
}

// ---------------------------------------------------------------- the night shift (29 Nov)
// His Me/night-shift.md: long jobs done once a night while the Mac is idle (house/night-shift.mjs). Each
// is a deep research run in a conversation of its own; when the night's tasks are done his chat goes back
// to the conversation it was on.
let lastHisAt = 0;
// he has sent nothing for this long (GLASS_HOUSE_NIGHT_AWAY_MIN only for a throwaway house's check)
const AWAY_MS = Number(process.env.GLASS_HOUSE_NIGHT_AWAY_MIN || 20) * 60000;
const nightShift = cfg.me
  ? new NightShift({
      file: join(cfg.me, "night-shift.md"),
      stateFile: join(cfg.sessions, "notes", "night-shift.json"),
      // nor while a watch looks: both need the screen (a watch's hours may now run into the night, 29 Nov)
      idle: () => !streaming && !starting && pi.up && !!piState && !research?.active() && !keepGoing.busy() && !wake.watching && !wake.working && Date.now() - lastHisAt > AWAY_MS,
      start: async (task, brief, st) => {
        if (!st.back) st.back = state.current;
        await newSession();
        return research.start({ question: brief, effort: "deep", minutes: task.minutes, wants: { pictures: true }, by: "night shift", night: { name: task.name } });
      },
      back: (file) => (file && file !== state.current && existsSync(file) ? openSession(file) : null),
      log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
    })
  : null;
if (nightShift) setInterval(() => nightShift.tick().catch((e) => debug("night shift", e.message)), 60000).unref();

// ---------------------------------------------------------------- it speaks first (Stage 11)
// The wake engine (house/wake.mjs) decides each wake; its runs go through prompt() like his, so
// the allowance, the models file and the steering all hold for them too.
// His check-ins file lives in Me/ now; a copy the keeper used to keep in step (the main copy was on
// the Mac until 23 Nov) is moved in once, so nothing he wrote is lost.
{
  const old = join(cfg.data, "check-ins.txt");
  if (cfg.checkinsFile !== old && existsSync(old)) {
    if (!existsSync(cfg.checkinsFile)) writeCheckins(cfg.checkinsFile, readFileSync(old, "utf8"));
    renameSync(old, old + ".moved-to-Me");
  }
}
const watcher = new Watcher(cfg, (m) => console.log(`[${new Date().toISOString()}] ${m}`));
const STALE_MS = 3 * 3600000; // a conversation quiet this long: a run of its own starts a new one
const wake = new Wake({
  cfg,
  isBusy: () => streaming || !pi.up || !piState || !!research?.active() || keepGoing.busy(),
  startRun: (text) => prompt(text, { self: true }),
  houseSays,
  wallet: () => wallet(),
  freshConversation: async () => {
    const last = currentEntries().at(-1)?.timestamp;
    if (state.current && last && Date.now() - Date.parse(last) < STALE_MS) return;
    if (state.current && !last) return;
    await newSession().catch((e) => debug("no new conversation", e.message));
  },
  runWatch: (o) => watcher.run(o),
});
// The one scheduler (Stage 14): it reads his check-ins file and the watch files, sleeps until the
// nearest look, digest or morning time, and reads them again whenever one changes (pi may edit
// them, he may in its Finder, the app does through the routes below). Pages hear of each change.
wake.onChange = () => relay.broadcast({ kind: "watches" });
wake.start();

// ---------------------------------------------------------------- deep research (Stage 15)
// Its own skill, put in Me/how-to/ once as its own (logged in the Diary, never held), and the
// chat's research run, whose clock is the house's (house/research-run.mjs).
if (cfg.me) {
  try {
    const made = ownSkill(cfg.skills, cfg.diary, join(ROOT, "house/skills/deep-research/SKILL.md"), "my own method for deep research, so I dig instead of skimming (Stage 15)");
    if (made) console.log(`[${new Date().toISOString()}] its own skill is in: ${made}`);
  } catch (e) {
    debug("skill not put in", e.message);
  }
}
// ---------------------------------------------------------------- the team (Stage 16)
// Team/ on its Desktop (seeded once), its own method for team work in Me/how-to/, and plans: a step
// still marked running when the house starts was cut off with the last pi.
if (cfg.me) {
  try {
    const seeded = seedTeam(cfg.teamDir);
    if (seeded.length) console.log(`[${new Date().toISOString()}] the team is in Team/: ${seeded.join(", ")}`);
    const made = ownSkill(cfg.skills, cfg.diary, join(ROOT, "house/skills/team-work/SKILL.md"), "my own method for work that needs more than one member of the team: plan, his go, side by side, a review (Stage 16)");
    if (made) console.log(`[${new Date().toISOString()}] its own skill is in: ${made}`);
    // Stage 20: proposing ideas for his channel from what he shares (house/skills/content-ideas)
    const ideas = ownSkill(cfg.skills, cfg.diary, join(ROOT, "house/skills/content-ideas/SKILL.md"), "my own method for proposing ideas for his YouTube channel from what he shares in his Library (Stage 20)");
    if (ideas) console.log(`[${new Date().toISOString()}] its own skill is in: ${ideas}`);
    for (const f of cutOffRunning(cfg.projects)) console.log(`[${new Date().toISOString()}] a plan's running step was cut off by the restart: ${f}`);
  } catch (e) {
    debug("team not set up", e.message);
  }
  // pages hear when a member's file changes (pi may edit one, he may in its Finder)
  try {
    let t = null;
    watch(cfg.teamDir, () => {
      clearTimeout(t);
      t = setTimeout(() => relay.broadcast({ kind: "team" }), 300);
    });
  } catch {}
}
const planFile = (f) => {
  const p = resolve(cfg.work, String(f || ""));
  if (!p.startsWith(cfg.projects + "/") || !p.endsWith("/plan.md") || !existsSync(p)) throw httpError(404, "No such plan");
  return p;
};
const teamNow = () => teamRows(cfg.teamDir, cfg.wallet);
const teamPlanView = (f) => planView(planFile(f), { work: cfg.work, wallet: cfg.wallet, team: teamNow() });

const research = new ResearchRun({
  cfg,
  prompt: (text, o) => prompt(text, o),
  stop: () => stop(),
  isStreaming: () => streaming,
  currentFile: () => state.current,
  roomWhy: () => researchRoomWhy(piState?.model),
  openConversation: (file) => openSession(file),
  briefStarted: (id, run) => {
    briefStarted(cfg.researchBriefs, id, run);
    relay.broadcast({ kind: "brief", id });
  },
  mailArrived: (m) => wake.mailArrived(m),
  changed: () => (research.active() ? relay.broadcast({ kind: "research", research: research.progress() }) : relay.broadcast(snapshot())),
  log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
});

// ---------------------------------------------------------------- the watches (Stage 14)
// The app's table reads the watch files (with the last looks); a change from the app is written into
// the watch's own file, which is the truth, and the engine reads it again at once.
const rows = () => ({ dir: "Watches", rows: watchRows(wake.watches, { dataDir: cfg.data, sessionsDir: cfg.sessions, watchesDir: cfg.watchesDir, watchLast: wake.state.watchLast, watching: wake.watching }), offered: Object.fromEntries(Object.entries(OFFERED).map(([k, o]) => [k, { site: o.site, every: o.every, from: o.from, to: o.to, tellMe: tellMeWords({ now: o.now ?? true, digest: o.digest || null }), notes: o.notes }])), next: wake.next ? { what: wake.next.what, at: wake.next.at.toISOString() } : null });
const afterWrite = (out) => {
  wake.load();
  wake.tick();
  return { ...out, ...rows() };
};
// Safari at a site inside its computer, for him to sign in (his step: nothing here types or reads
// what he enters). Not while a run or a look is using the screen.
function openForSignIn(url) {
  if (streaming || wake.watching) return { opened: false, why: "It is using its screen right now; open it again when it is done." };
  execFile("/usr/bin/open", ["-a", "Safari", url], () => {});
  console.log(`[${new Date().toISOString()}] opened ${url} in Safari for Anoop to sign in`);
  return { opened: true };
}
const SIGN_IN_MS = 15 * 60000; // a new watch's first look waits this long, for him to sign in
const fileOf = (b) => String(b.file || "").replace(/^.*\//, "");

// Glass House's own hand on the watches (29 Nov, Anoop: "give it complete admin access to set the
// 'watches' because i do not think its working well, so we could work together to fix this"): what the
// app's table does, and what fixing them needs, each look's findings and its own steps.
const watchByFile = (f) => {
  const n = fileOf({ file: f }).replace(/\.md$/i, "").toLowerCase();
  const w = Object.values(wake.watches).find((x) => x.file.toLowerCase() === `${n}.md` || x.key === n || String(x.name).toLowerCase() === n);
  if (!w) throw httpError(404, `No watch "${f}". The watches: ${Object.values(wake.watches).map((x) => x.file).join(", ") || "none"}.`);
  return w;
};
async function watchAdmin(b) {
  const a = String(b.action || "list");
  if (a === "list") return { text: watchesText(rows()) };
  if (a === "read") {
    const w = watchByFile(b.file);
    return { text: `Watches/${w.file}:\n${readFileSync(join(cfg.watchesDir, w.file), "utf8")}` };
  }
  if (a === "write" || a === "change") {
    const w = a === "change" ? watchByFile(b.file) : null;
    const file = w ? w.file : `${fileOf(b).replace(/\.md$/i, "")}.md`;
    const path = join(cfg.watchesDir, file);
    if (a === "write" && !existsSync(path)) throw httpError(404, `No watch file ${file}: add one with action add.`);
    const text = a === "change" ? changedText(readFileSync(path, "utf8"), b.change || {}) : String(b.text || "");
    const check = settleWatch(text, file);
    if (check.problems.length) throw httpError(400, check.problems.join(" "));
    writeFileSync(path + ".tmp", text);
    renameSync(path + ".tmp", path);
    console.log(`[${new Date().toISOString()}] Glass House changed Watches/${file}`);
    afterWrite({});
    return { text: `Saved Watches/${file}. ${watchesText(rows()).split("\n").find((l) => l.includes(`(Watches/${file})`)) || ""}` };
  }
  if (a === "add") {
    const w = addWatch(cfg.watchesDir, { site: b.site, address: b.address });
    wake.state.watchLast[w.key] = new Date(Date.now() - w.every * 60000 + SIGN_IN_MS).toISOString();
    wake.save();
    afterWrite({});
    return { text: `Added Watches/${w.file}; its first look is in 15 minutes, so he can sign in first. Read it and change its notes and times as he wants.` };
  }
  if (a === "remove") {
    const r = removeWatch(cfg.watchesDir, watchByFile(b.file).file);
    afterWrite({});
    return { text: `Removed ${r.removed}; a copy is kept in ${r.kept}.` };
  }
  if (a === "look") {
    const w = watchByFile(b.file);
    if (wake.watching === w.key || wake.queue.some((q) => q.reason === "watch" && q.detail.name === w.key)) return { text: `${w.name} is looking or about to.` };
    wake.event("watch", { name: w.key, site: w.name, url: w.url, asked: true });
    wake.state.watchLast[w.key] = new Date().toISOString();
    wake.save();
    return { text: `${w.name} looks as soon as the screen is free (after this run). Its result is in looks, and its steps in transcript.` };
  }
  if (a === "digest") {
    const w = watchByFile(b.file);
    if (!w.digest) throw httpError(400, `${w.name} has no digest (its "tell me" line names none).`);
    const g = Object.values(digestGroups(wake.watchSet)).find((x) => x.watches.includes(w.key));
    if (!g) throw httpError(400, `${w.name} is off.`);
    await wake.digest({ detail: { key: g.key, asked: true } });
    return { text: `The ${g.key} digest was sent to his Mail.` };
  }
  if (a === "sign_in") {
    const r = openForSignIn(watchByFile(b.file).url);
    return { text: r.opened === false ? r.why : "Opened in Safari on its screen, for him to sign in. Nothing types or reads what he enters." };
  }
  if (a === "looks") {
    const w = b.file ? watchByFile(b.file) : null;
    const n = Math.min(30, Number(b.n) || 8);
    const looks = readLooks(cfg.data, { key: w?.key || null }).slice(-n);
    return { text: looks.length ? looks.map(lookText).join("\n\n") : "No looks recorded yet." };
  }
  if (a === "transcript") {
    const w = watchByFile(b.file);
    const looks = readLooks(cfg.data, { key: w.key });
    const look = b.at ? looks.find((l) => String(l.at).startsWith(String(b.at)) || String(l.started).startsWith(String(b.at))) : looks.at(-1);
    if (!look) throw httpError(404, `No look of ${w.name}${b.at ? ` at ${b.at}` : ""}.`);
    const files = lookFiles(cfg.sessions, look);
    if (!files.length) return { text: `${lookText(look)}\n\n(its steps were not kept)` };
    return { text: `${lookText(look)}\n\nIts steps:\n${files.map((f) => transcriptText(readEntries(f))).join("\n---\n")}` };
  }
  throw httpError(400, `The action is list, read, write, change, add, remove, look, digest, sign_in, looks or transcript, not "${a}".`);
}

// ---------------------------------------------------------------- its mailbox to him (SF-16)
// Messages from it to Anoop, read in his app (house/mailbox.mjs). A new one, whoever wrote it (its
// own run, or pi's send_to_anoop), goes to the pages' count and, when he isn't looking, to his phone.
function mailNow() {
  const all = listMail(cfg.mail);
  return { unread: all.filter((m) => !m.read).length, total: all.length };
}
let mailTimer = null;
const tellMail = () => {
  clearTimeout(mailTimer);
  mailTimer = setTimeout(() => {
    for (const m of listMail(cfg.mail)) if (!m.read) wake.mailArrived(m);
    relay.broadcast({ kind: "mail", mail: mailNow() });
  }, 300);
};
try {
  watch(cfg.mail, tellMail);
} catch (e) {
  debug("mail not watched", e.message);
}

// ---------------------------------------------------------------- short names (OL-9)
// A conversation with a few turns and no name yet is named by a cheap model (the "wake" line of his
// models file), one at a time; the name is kept next to the session (house/titles.mjs).
const naming = [];
let namingNow = false;
function nameSoon(file) {
  if (!file || naming.includes(file)) return;
  try {
    if (!needsTitle(file)) return;
  } catch {
    return;
  }
  naming.push(file);
  nameNext();
}
async function nameNext() {
  if (namingNow || !naming.length) return;
  namingNow = true;
  const file = naming.shift();
  try {
    const { model, thinking } = chores();
    const title = await nameConversation(file, (prompt) => oneShot({ prompt, model, thinking, what: "a conversation's name", wallet: cfg.wallet, piCli: cfg.piCli, piAgentDir: cfg.piAgentDir, node: cfg.node, timeoutMs: 60000 }));
    if (title) {
      console.log(`[${new Date().toISOString()}] named ${file.split("/").pop()}: ${title}`);
      if (file === state.current) relay.broadcast(snapshot());
    }
  } catch (e) {
    debug("not named", file, e.message);
  } finally {
    namingNow = false;
    setTimeout(nameNext, 200);
  }
}

// ---------------------------------------------------------------- http
const SENT = Symbol("sent"); // a route that wrote its own answer
function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let s = "";
  for await (const c of req) {
    s += c;
    if (s.length > 1e6) throw httpError(413, "Too large");
  }
  return s ? JSON.parse(s) : {};
}

function serveStatic(req, res, pathname) {
  const rel = pathname === "/" ? "index.html" : pathname.slice(1);
  const file = normalize(join(cfg.page, rel));
  if (!file.startsWith(cfg.page + "/") || !existsSync(file) || !statSync(file).isFile()) return sendJson(res, 404, { error: "not found" });
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
  createReadStream(file).pipe(res);
}

function stream(req, res) {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
  const client = { send: (msg, line) => res.write(`data: ${line ?? JSON.stringify(msg)}\n\n`) };
  relay.join(client, snapshot());
  // a beat every 15 s: a page that hears nothing for longer knows its stream is dead (a relay
  // that never passed on a restart) and opens a new one
  const beat = setInterval(() => res.write(`data: {"kind":"beat"}\n\n`), 15000);
  req.on("close", () => {
    clearInterval(beat);
    relay.leave(client);
  });
}

// ---------------------------------------------------------------- providers and jobs (Stage 13)
// A sign-in that lands is taken in by pi at its next start: the house starts it again when idle,
// so the new provider's models are in the lists at once.
// which providers are signed in on a plan, from pi, at start (the wallet reads it)
piProviders(cfg).catch(() => {});
// pi reads its providers and models when it starts, so a change to them reaches it by a restart,
// made once pi is free (a run going is waited for, up to two minutes, then left until the next change)
async function restartPiWhenIdle() {
  piModels = null;
  for (let i = 0; i < 120 && streaming; i++) await new Promise((r) => setTimeout(r, 1000));
  if (!streaming && pi.up) await pi.stop().then(() => startPi()).catch((e) => debug("pi not restarted", e.message));
  relay.broadcast(snapshot());
}
const signIns = new SignIns(cfg, {
  onDone: async () => {
    // the wallet must know at once whether the new sign-in is one of his plans
    await piProviders(cfg, { fresh: true }).catch(() => {});
    await restartPiWhenIdle();
  },
});
// pi's own models file (a local model like the Studio's Inkling 2 Mini is added there): a model
// added or changed shows in Settings and his models file without restarting the house
let piModelsTimer = null;
try {
  watch(cfg.piAgentDir, (type, name) => {
    if (name !== "models.json") return;
    clearTimeout(piModelsTimer);
    piModelsTimer = setTimeout(() => restartPiWhenIdle().catch((e) => debug("pi not restarted", e.message)), 1000);
  });
} catch (e) {
  debug("pi's models file not watched", e.message);
}

// Every job, what it uses now and what his file says, and the lists to pick from.
async function jobsNow() {
  let resolved = {};
  try {
    resolved = JSON.parse(readFileSync(cfg.modelsResolved, "utf8"));
  } catch {}
  const written = parseModels(existsSync(cfg.modelsFile) ? readFileSync(cfg.modelsFile, "utf8") : "").choices;
  const pi = piModels || (piModels = await models().catch(() => null));
  const cache = cliModelsCache();
  return {
    jobs: Object.entries(JOBS).map(([job, j]) => ({ job, kind: j.kind, words: j.words, now: resolved.jobs?.[job] || null, written: written[job] ? { model: written[job].model, thinking: written[job].thinking || null } : null })),
    lists: {
      pi: pi || [],
      claude: (cache["claude-code"]?.models || []).map((m) => ({ id: m.id, name: m.name })),
      codex: (codexModels() || []).map((id) => ({ id, name: id })),
      agy: ((await agyModels().catch(() => null)) || []).map((id) => ({ id, name: id })),
    },
    listedAt: { claude: cache["claude-code"]?.at || null },
    judge: cfg.judgeModel,
    problems: resolved.problems || [],
  };
}

// A job's model from the sheet: written into his file (the plain file of truth), then settled the
// way a hand edit is. The chat's own choice goes through choose(), which also sets it in pi.
async function chooseFor({ job, model, thinking }) {
  if (!JOBS[job]) throw httpError(400, `No such job: ${job}`);
  if (job === "chat") {
    const slash = String(model).indexOf("/");
    return choose({ provider: String(model).slice(0, slash), id: String(model).slice(slash + 1), level: thinking ?? undefined });
  }
  const m = String(model || "").trim();
  if (!m || /\s/.test(m)) throw httpError(400, "Send a model");
  if (thinking != null && !LEVELS.includes(thinking)) throw httpError(400, `No such level: ${thinking}`);
  const text = existsSync(cfg.modelsFile) ? readFileSync(cfg.modelsFile, "utf8") : seedModels();
  writeText(cfg.modelsFile, setLine(text, job, { model: m, thinking: JOBS[job].kind === "pi" ? thinking || null : null }));
  const r = await settleModels();
  const now = r.jobs[job];
  const problem = r.problems.find((p) => p.toLowerCase().includes(job.replace("-", " ")) || p.startsWith(job));
  return { job, now, ...(now?.model !== m ? { problem: problem || `Kept ${now?.model} for ${job}.` } : {}) };
}

// his Library (Stage 20): the files on its Desktop, read once each on its screen, searched by meaning
const library = new Library(cfg.library);
// research prompts (house/research.mjs) read his interests from here
process.env.GLASS_HOUSE_LIBRARY ||= cfg.library;
const libraryLog = (m) => console.log(`[${new Date().toISOString()}] ${m}`);
const reader = new LibraryReader({ cfg, library, embed, embedModel, busy: () => streaming || !!research.progress(), log: libraryLog });
try {
  const tidied = library.tidy();
  if (tidied) libraryLog(`library: ${tidied} link files brought up to date (addresses, names)`);
} catch (e) {
  libraryLog(`library: tidy failed: ${e.message}`);
}
const libraryNow = () => ({ ...reader.state(), recent: library.all().slice(0, 30).map(shortLink) });
async function librarySearch(q) {
  const r = await library.search(q.get("q") || "", { embed, limit: Math.min(30, Number(q.get("limit") || 8)), since: q.get("since"), until: q.get("until"), site: q.get("site"), kind: q.get("kind") });
  consoleLine(`library: searched “${String(q.get("q") || "").slice(0, 80)}”: ${r.length} found${r[0] ? `, first “${(r[0].link.title || "").slice(0, 60)}”` : ""}`);
  return { query: q.get("q") || "", found: r.map(shortLink), total: library.counts().links };
}
function libraryAdd(b) {
  const r = library.add({ url: b.url, note: b.note, title: b.title, summary: b.summary, about: b.about, id: b.id || null, from: String(b.from || "Glass House").slice(0, 40), saved: b.saved ? new Date(b.saved) : new Date() });
  libraryLog(`library: ${r.added ? "saved" : "saved again"} ${r.link.address} (from ${b.from || "Glass House"})`);
  consoleLine(`library: ${r.added ? "a new link" : "a link saved again"} from ${b.from || "Glass House"}: ${r.link.address}`);
  // read soon, when the screen is free
  setTimeout(() => reader.start(), 3000);
  return { added: r.added, link: shortLink(r.link), total: library.counts().links };
}
// Sage's links, copied from his iPhone by tools/sage-import.mjs: each brought in with its own save
// time; the same page twice stays one link. The counts let the Mac side check nothing was lost.
function libraryImport(b) {
  library.ensure();
  const before = library.counts().links;
  let added = 0, again = 0;
  const problems = [];
  for (const x of b.links || []) {
    try {
      const r = library.add({ url: x.url, title: x.title, note: x.note, summary: x.summary, about: x.about, saved: x.saved ? new Date(x.saved) : new Date(), from: String(b.from || "Sage"), id: x.id || null });
      r.added ? added++ : again++;
    } catch (e) {
      problems.push(`${String(x.url).slice(0, 80)}: ${e.message}`);
    }
  }
  const after = library.counts().links;
  libraryLog(`library: brought in ${added} new and ${again} known links from ${b.from || "Sage"} (${before} → ${after})`);
  consoleLine(`library: brought in ${added} links from ${b.from || "Sage"}; the Library has ${after}`);
  return { sent: (b.links || []).length, before, added, again, after, problems };
}

const routes = {
  "GET /api/library": () => libraryNow(),
  "GET /api/library/search": (b, req) => librarySearch(new URL(req.url, "http://x").searchParams),
  // recall (fresh start): the older parts of the conversations, by words and by meaning (house/recall.mjs)
  // load_context (house/pi-ext/recall.ts): one thing loaded by name, or what there is to load
  "GET /api/context": async (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const what = String(q.get("what") || "").trim();
    const list = contextAvailable({ me: cfg.me, watches: cfg.watchesDir });
    if (!what) return { available: list };
    const spec = specOf(what);
    if (!spec || spec.kind === "none") throw httpError(400, `I can't load "${what}". You can load: ${list.join(", ")}.`);
    const where = contextWhere(String(q.get("q") || ""));
    // the run now is already in the conversation: its recent exchanges are the ones before it
    if (spec.kind === "recent") where.entries = where.entries.slice(0, lastRunStart(where.entries));
    const part = await loadOne(spec, where);
    consoleLine(`context: loaded ${spec.name}${part ? "" : " (nothing there)"}`);
    return { text: part ? `## ${part.title}\n${part.text}` : `There is nothing in ${spec.name} now.` };
  },
  "GET /api/recall/words": async (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const found = await recall.words(q.get("q") || "", Math.min(12, Number(q.get("limit") || 6)));
    consoleLine(`recall: words “${String(q.get("q") || "").slice(0, 80)}”: ${found.length} found`);
    return { found: found.map(shownPiece) };
  },
  "GET /api/recall/meaning": async (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const found = await recall.meaning(q.get("q") || "", Math.min(12, Number(q.get("limit") || 6)));
    consoleLine(`recall: meaning “${String(q.get("q") || "").slice(0, 80)}”: ${found.length} found`);
    return { found: found.map(shownPiece) };
  },
  "POST /api/library/add": (b) => libraryAdd(b),
  "POST /api/library/import": (b) => libraryImport(b),
  "POST /api/library/repair-sage": (b) => {
    const fixed = library.repairFromSage(b.links || [], b.urls || []);
    libraryLog(`library: ${fixed} links Sage sent before its fields were kept were put right from Sage's own rows`);
    return { fixed, asked: (b.urls || []).length };
  },
  "POST /api/library/read": () => reader.start(),
  // read a link again (when the reading has learnt something new, as times in transcripts did)
  "POST /api/library/reread": (b) => {
    const l = library.get(String(b.file || b.id || ""));
    if (!l) throw httpError(404, "No such link");
    l.read = "not yet";
    library.write(l);
    return reader.start();
  },
  "POST /api/library/index": async () => ({ indexed: await library.index(embed, embedModel) }),
  "POST /api/library/interests": async () => writeInterests({ cfg, library }),
  "GET /api/hello": () => ({ glassHouse: true, pid: process.pid, port: cfg.port, piUp: pi.up, streaming, judge: cfg.judgeModel }),
  "GET /api/sessions": () => listSessions(cfg.sessions).map(({ file, title, last, messages }) => ({ file, title, last, messages, current: file === state.current })),
  "POST /api/sessions/open": (b) => openSession(b.file),
  "POST /api/sessions/new": () => newSession(),
  "POST /api/prompt": (b) => {
    const text = String(b.text || "").trim();
    if (!text) throw httpError(400, "Nothing to send");
    return prompt(text);
  },
  // his Stop during deep research ends the research too, with no report (the evidence stays). Only
  // his: the house stopping pi (a shutdown, the budget's end, the allowance) is not a stop of his.
  "POST /api/stop": async () => {
    if (research.stopped() && !streaming) await research.finish("stopped");
    return stop();
  },
  // deep research from the chat: his question, an effort and a budget; the report early
  "POST /api/research": async (b) => {
    await whenPiReady();
    // while pi is working, the run waits for its turn to end
    return research.request({ question: b.text, effort: b.effort, minutes: b.minutes, by: "Anoop" });
  },
  "POST /api/research/report": () => research.reportNow(),
  // the night shift (house/pi-ext/night-shift.ts and the app): his file, changed and read through here
  "GET /api/night-shift": () => {
    if (!nightShift) throw httpError(404, "No night shift here");
    return { text: nightShift.summary(), ...nightShift.parsed() };
  },
  "POST /api/night-shift": async (b) => {
    if (!nightShift) throw httpError(404, "No night shift here");
    return { text: nightShift.change({ action: b.action, name: b.name, task: b.task, every: b.every, minutes: b.minutes, on: b.on }) };
  },
  // a chat run is about to use the screen (house/pi-ext/screen.ts): a watch looking at it stops, and looks
  // again when the chat is idle (house/wake.mjs)
  "POST /api/screen/claim": () => {
    const looking = wake.watching;
    if (!looking) return { free: true };
    watcher.abort(SCREEN_NEEDED);
    console.log(`[${new Date().toISOString()}] watch ${looking}: stopped, the chat needs the screen`);
    return { stopped: looking };
  },
  // the watches, run by Glass House itself (house/pi-ext/watches.ts, house/watch-admin.mjs)
  "POST /api/watches/admin": async (b) => watchAdmin(b),
  // keep_going (house/pi-ext/keep-going.ts): what to start it with when this run ends
  "POST /api/keep-going": async (b) => ({ text: keepGoing.request(b.next) }),
  // a question card before a run (DR-12): as it is now, and his answers, which start the run
  "GET /api/research/brief": (b, req) => {
    const id = new URL(req.url, "http://x").searchParams.get("id");
    const brief = readBrief(cfg.researchBriefs, id);
    if (!brief) throw httpError(404, "No such question card");
    return brief;
  },
  "POST /api/research/brief/answer": async (b) => {
    // one run at a time: a card answered while one is going is refused before it is written, so it
    // can be answered again when that run ends
    if (research.active()) throw httpError(409, "A deep research run is going now: answer this when it has ended.");
    const brief = answerBrief(cfg.researchBriefs, String(b.id || ""), b.answers || {}, b.from);
    console.log(`[${new Date().toISOString()}] question card ${brief.id} answered from his ${brief.from}`);
    relay.broadcast({ kind: "brief", id: brief.id });
    const f = brief.final;
    const r = await research.request({ question: f.question, minutes: f.minutes, effort: f.effort, wants: { pictures: true, video: !!f.video }, asked: { card: brief.id, answers: brief.answers, from: brief.from, at: brief.answeredAt }, by: `his answers on the question card (${brief.from})`, brief: brief.id });
    return { brief, ...r };
  },
  "GET /api/research": () => ({ now: research.progress() }),
  "GET /api/models": () => models(),
  "POST /api/model": (b) => choose(b),
  // Stage 13: providers ready and addable, sign-ins, and every job's model from a list
  "GET /api/providers": (b, req) => providersOverview(cfg, { fresh: new URL(req.url, "http://x").searchParams.has("fresh") }),
  // a sign-in is his step: started and answered from his pages only, never from inside its computer
  "POST /api/providers/add": (b, req) => {
    if (fromInside(req)) throw httpError(403, "A sign-in is started from Anoop's pages only.");
    if (!/^[a-z0-9][a-z0-9-]*$/.test(String(b.provider || "")) || !["oauth", "api_key", "app"].includes(b.type)) throw httpError(400, "Send provider and type");
    return signIns.start({ provider: b.provider, type: b.type, name: b.name });
  },
  "GET /api/signin": () => signIns.state(),
  "POST /api/signin/answer": (b, req) => {
    if (fromInside(req)) throw httpError(403, "A sign-in is answered from Anoop's pages only.");
    return signIns.answer({ id: b.id, text: b.text });
  },
  "POST /api/signin/cancel": () => signIns.cancel(),
  "GET /api/jobs": () => jobsNow(),
  "POST /api/job": (b) => chooseFor(b),
  "GET /api/told": () => told(currentEntries()),
  // the part of a conversation before message `before` (the page has the part from there on)
  "GET /api/history": (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const file = q.get("f") ? sessionNamed(q.get("f")) : state.current;
    const before = Math.max(0, Number(q.get("before")) || 0);
    const run = file === state.current ? relay.run : null;
    const all = lighten(historyBefore(branch(readEntries(file)), run), file).slice(0, before);
    const p = historyPart(file, all);
    // a note at `before` goes with the part after it, which the page has
    return { messages: p.history, from: p.from, notes: p.notes.filter((n) => n.at + p.from < before), inner: p.inner, decisions: p.decisions };
  },
  // a message whole, its long texts not cut: by its entry, or a tool's result by its call; or one of
  // code mode's calls as the house kept it
  "GET /api/full": (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const file = q.get("f") ? sessionNamed(q.get("f")) : state.current;
    if (q.get("inner")) {
      const inner = innerCalls(file).find((r) => r.id === q.get("inner"));
      if (!inner) throw httpError(404, "Not kept");
      return { inner };
    }
    const all = lighten(historyBefore(branch(readEntries(file)), null), file);
    const message = q.get("e") ? all.find((m) => m.entryId === q.get("e")) : q.get("call") ? all.findLast((m) => m.role === "toolResult" && m.toolCallId === q.get("call")) : null;
    if (!message) throw httpError(404, "Not in the conversation yet");
    return { message };
  },
  // waiting for you: every item (answered too), and answering one (the answer goes into its file)
  "GET /api/waiting": () => listWaiting(cfg.waiting),
  "POST /api/waiting/answer": (b, req) => {
    // A send card is answered only through the keeper on the Mac, which carries out the yes (vm/gate.mjs).
    // One answered from inside this computer (pi's own reach) is refused, so it stays open for him.
    const it = readWaiting(cfg.waiting, String(b.id || ""));
    if (it && it.kind !== "question" && fromInside(req)) throw httpError(403, "This card is answered only by Anoop, from his Mac or phone.");
    const item = answerWaiting(cfg.waiting, String(b.id || ""), String(b.value || ""), b.from, { signature: it?.kind === "act" ? b.signature : undefined });
    // a skill he said yes to is approved for exactly the content the card was made from
    if (item.kind === "skill" && item.answer.value === "yes") approve(cfg.skills, item.about.name, item.about.hash);
    // a soul change is written only now, with his answer (house/soul.mjs)
    if (item.kind === "soul" && cfg.me) b.done = answeredSoul({ me: cfg.me, diary: cfg.diary }, item);
    tellWaiting();
    answered(item, b.done ? String(b.done) : "");
    return { item };
  },
  "GET /api/tokens": () => currentTokens(),
  // a picture from a conversation's file, by address (see lighten); it never changes, so it is kept
  "GET /api/picture": (b, req, res) => {
    const p = pictureOf(new URL(req.url, "http://x").searchParams);
    if (!p) throw httpError(404, "No picture");
    res.writeHead(200, { "Content-Type": p.type, "Cache-Control": "private, max-age=31536000, immutable" });
    res.end(Buffer.from(p.data, "base64"));
    return SENT;
  },
  // the picture of the screen kept with a held action's card (house/actgate.mjs)
  "GET /api/waiting/shot": (b, req, res) => {
    const id = new URL(req.url, "http://x").searchParams.get("id") || "";
    const f = join(cfg.waiting, `${id}.jpg`);
    if (!/^[\w-]+$/.test(id) || !existsSync(f)) throw httpError(404, "No picture");
    res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store" });
    createReadStream(f).pipe(res);
    return SENT;
  },
  // one list underneath (OL-1): chat, mail and log items, read from their files now (house/onelist.mjs)
  "GET /api/list": (b, req) => {
    const q = new URL(req.url, "http://x").searchParams;
    const kind = ["chat", "mail", "log"].includes(q.get("kind")) ? q.get("kind") : null;
    return oneList({ sessionFile: state.current, mailDir: cfg.mail, diaryDir: cfg.diary, houseLog: cfg.houseLog }, { kind, q: q.get("q") || "", limit: Math.min(2000, Number(q.get("limit")) || 400) });
  },
  // what it is doing now (or last did), from the newest session file, as the live view reads it
  "GET /api/now": () => nowOf(cfg.sessions, streaming),
  // the live view: everything it shows, read from disk now (house/live.mjs)
  // the five longest runs he asked for (TT-3), for the scorecard on its screen
  "GET /api/runs": () => ({ ...longestRuns(cfg.sessions, { busy: streaming ? state.current : null, desktop: cfg.work }), working: streaming, current: state.current, page: PAGE_VERSION }),
  "GET /api/live": () => ({ ...liveView(cfg, { working: streaming }), showSpend: readDisplay(cfg.data).showSpend }),
  // the keeper's list of snapshots (they live on the Mac): kept as a plain file the live view reads
  // his models file as it is now, for the keeper's read-only mirror on the Mac
  "GET /api/models-file": () => ({ text: existsSync(cfg.modelsFile) ? readFileSync(cfg.modelsFile, "utf8") : "", changedAt: mtimeOf(cfg.modelsFile) }),
  // the judge's model, from the keeper on the Mac only (a request from inside its computer is refused);
  // pi is started again, when idle, to take it in its environment
  "POST /api/judge": async (b, req) => {
    if (fromInside(req)) throw httpError(403, "The judge's model is set from Anoop's Mac only.");
    const m = String(b.model || "").trim();
    if (!/^[\w.-]+\/[\w./:-]+$/.test(m)) throw httpError(400, "Send provider/model");
    if (m === cfg.judgeModel) return { judge: m, changed: false };
    cfg.judgeModel = m;
    console.log(`[${new Date().toISOString()}] the judge's model is now ${m} (from the Mac)`);
    if (!streaming && pi.up) await pi.stop().then(() => startPi()).catch((e) => debug("pi not restarted", e.message));
    return { judge: m, changed: true };
  },
  "POST /api/snapshots": (b) => {
    const snaps = (Array.isArray(b.snapshots) ? b.snapshots : []).slice(0, 50).map((s) => ({ name: String(s.name), at: String(s.at) }));
    writeFileSync(cfg.snapshotsFile, JSON.stringify({ listed: new Date().toISOString(), snapshots: snaps }, null, 2) + "\n");
    return { kept: snaps.length };
  },
  // the Mac put something in a fresh wall folder: take it into the Inbox on its Desktop
  "POST /api/wall/in": (b) => {
    if (!cfg.wall) throw httpError(404, "No wall here");
    const names = receive(cfg.wall, String(b.folder || ""), cfg.inbox);
    if (names.length) landed(names);
    return { received: names };
  },
  // its mailbox: the list (newest first), one message in full (opening it marks it read), its files
  "GET /api/mail": () => listMail(cfg.mail),
  "GET /api/mail/item": (b, req) => {
    const id = new URL(req.url, "http://x").searchParams.get("id") || "";
    const opened = openMessage(cfg.mail, id);
    if (!opened) throw httpError(404, "No such message");
    if (opened.changed) tellMail();
    return opened.message;
  },
  "GET /api/mail/file": (b, req, res) => {
    const q = new URL(req.url, "http://x").searchParams;
    const f = mailFile(cfg.mail, q.get("id") || "", q.get("name") || "");
    if (!f) throw httpError(404, "No such file");
    sendFile(req, res, f);
    return SENT;
  },
  // a page saying whether it is open and in front (SF-2): arrivals are logged with when he was last here
  "POST /api/here": (b) => wake.here({ device: String(b.device || "mac"), looking: !!b.looking }),
  // what it said first while he wasn't looking, for the keeper to send to his phone (SF-7)
  "GET /api/notices": (b, req) => wake.notices(Number(new URL(req.url, "http://x").searchParams.get("after") || 0)),
  // the watches: the table, a change to one, removing one (a copy kept in Watches/.removed/), adding
  // one (opened in Safari for him to sign in), opening one to sign in again, a look now
  "GET /api/watches": () => rows(),
  "POST /api/watches/save": (b) => afterWrite({ saved: saveWatch(cfg.watchesDir, fileOf(b), b.change || {}).file }),
  "POST /api/watches/remove": (b) => afterWrite(removeWatch(cfg.watchesDir, fileOf(b))),
  "POST /api/watches/add": (b) => {
    const w = addWatch(cfg.watchesDir, { site: b.site, address: b.address });
    console.log(`[${new Date().toISOString()}] a watch was added from the app: Watches/${w.file}`);
    // its first look waits a quarter of an hour: the screen is his while he signs in
    wake.state.watchLast[w.key] = new Date(Date.now() - w.every * 60000 + SIGN_IN_MS).toISOString();
    wake.save();
    return afterWrite({ added: w.file, signIn: openForSignIn(w.url), firstLook: new Date(Date.now() + SIGN_IN_MS).toISOString() });
  },
  "POST /api/watches/open": (b) => {
    const w = Object.values(wake.watches).find((x) => x.file === fileOf(b));
    if (!w) throw httpError(404, "No such watch");
    return openForSignIn(w.url);
  },
  // a watch's digest now, not at its time (Stage 20: to see what the Library changed without
  // waiting for Sunday); the same mail its time would send, and what it sends counts as told
  "POST /api/watches/digest": async (b) => {
    const w = Object.values(wake.watches).find((x) => x.file === fileOf(b));
    if (!w) throw httpError(404, "No such watch");
    if (!w.digest) throw httpError(400, `${w.name} has no digest (its "tell me" line names none)`);
    const g = Object.values(digestGroups(wake.watchSet)).find((x) => x.watches.includes(w.key));
    if (!g) throw httpError(400, `${w.name} is off`);
    await wake.digest({ detail: { key: g.key, asked: true } });
    return { sent: true, digest: g.key, watches: g.watches };
  },
  "POST /api/watches/look": (b) => {
    const w = Object.values(wake.watches).find((x) => x.file === fileOf(b));
    if (!w) throw httpError(404, "No such watch");
    if (wake.watching === w.key || wake.queue.some((q) => q.reason === "watch" && q.detail.name === w.key)) return { queued: true, already: true };
    wake.event("watch", { name: w.key, site: w.name, url: w.url, asked: true });
    wake.state.watchLast[w.key] = new Date().toISOString();
    wake.save();
    return { queued: true };
  },
  // the one display setting: token and spend numbers shown or not (the counting never stops)
  "POST /api/display": (b) => {
    const d = writeDisplay(cfg.data, { showSpend: b.showSpend });
    console.log(`[${new Date().toISOString()}] token and spend numbers ${d.showSpend ? "shown" : "hidden"} (${b.from || "app"})`);
    relay.broadcast({ kind: "display", display: d });
    return d;
  },
  // the team as filed, and each member's runs from the wallet
  "GET /api/team": () => ({ dir: "Team", rows: teamNow() }),
  // a plan as the card draws it (the file, the waves, each step's state and spend), and the plans
  "GET /api/plan": (b, req) => teamPlanView(new URL(req.url, "http://x").searchParams.get("file")),
  "GET /api/plans": () => listPlans(cfg.projects).map((f) => ({ file: f.slice(cfg.work.length + 1), title: readPlan(f).title, status: readPlan(f).status })),
  // his change on the card: a step's member or model, written into the file (the truth)
  "POST /api/plan/change": (b) => {
    const f = planFile(b.file);
    const team = teamNow();
    updatePlan(f, (p) => {
      const s = p.steps.find((x) => x.n === Number(b.step));
      if (!s) throw httpError(404, "No such step");
      if (s.state !== "waiting") throw httpError(409, `Step ${s.n} is ${s.state} already`);
      if (b.who != null) {
        const m = team.find((x) => x.name.toLowerCase() === String(b.who).toLowerCase());
        if (!m && String(b.who).toLowerCase() !== "pi") throw httpError(400, `${b.who} is not on the team`);
        s.who = m ? m.name : "pi";
        // a new member brings its own model unless he picks one
        if (b.model == null) s.model = "";
      }
      if (b.model != null) s.model = String(b.model).trim();
    });
    console.log(`[${new Date().toISOString()}] step ${b.step} of ${b.file} changed on the card (${b.from || "app"}): ${b.who != null ? `who ${b.who}` : ""}${b.model != null ? ` model ${b.model || "the member's own"}` : ""}`);
    relay.broadcast({ kind: "plan", file: b.file });
    return teamPlanView(b.file);
  },
  // his go: written into the file, then pi is told, as his message
  "POST /api/plan/go": async (b) => {
    const f = planFile(b.file);
    const p = updatePlan(f, (p) => {
      if (!/waiting for your go/i.test(p.status)) throw httpError(409, `This plan is ${p.status}`);
      p.status = "going";
      p.go = `${new Date().toISOString()} from his ${b.from === "phone" ? "phone" : "Mac"}`;
    });
    relay.broadcast({ kind: "plan", file: b.file });
    await prompt(`[go - plan: ${b.file}]`);
    return { ok: true, status: p.status };
  },
  // music and speech asked of the Mac: the keeper asks for what waits, and says how it is going
  "GET /api/makes": () => listMakes(cfg.makes).filter((m) => m.state === "waiting" || m.state === "making"),
  "POST /api/makes/update": (b) => {
    const m = updateMake(cfg.makes, String(b.id || ""), b);
    if (!m) throw httpError(404, "No such request");
    // what the Mac is doing for it, in a Terminal in its computer (Stage 18, GL-5)
    makeWindow(m, Array.isArray(b.say) ? b.say : [], b.state);
    if (b.state && b.state !== "making") console.log(`[${new Date().toISOString()}] the Mac ${b.state === "done" ? "made" : "could not make"} ${m.kind} for pi: ${m.file}${b.error ? ` (${b.error})` : ""}`);
    return { ok: true };
  },
  // his check-ins file as it is now, for the keeper's read-only mirror on the Mac (no way in from there)
  "GET /api/checkins-file": () => ({ text: existsSync(cfg.checkinsFile) ? readFileSync(cfg.checkinsFile, "utf8") : "", changedAt: fileTime(cfg.checkinsFile) }),
};

// A file came into its Inbox: a line in the house's log (Log shows it, OL-7), then the wake.
function landed(names) {
  // music or speech pi asked the Mac for is the answer to its tool, not news to wake it for
  let asked = new Set();
  try {
    asked = expectedMakes(cfg.makes);
  } catch {}
  const answers = names.filter((n) => asked.has(n));
  const news = names.filter((n) => !asked.has(n));
  if (answers.length) console.log(`[${new Date().toISOString()}] landed in Inbox, made on the Mac for pi: ${answers.join(", ")}`);
  if (!news.length) return;
  console.log(`[${new Date().toISOString()}] landed in Inbox: ${news.join(", ")}`);
  wake.event("inbox", { names: news });
}

// Inside its VM: what it puts in its Outbox goes across to the Mac, and anything the Mac sent
// while the house was down is taken in now.
if (cfg.wall) {
  for (const f of waiting(cfg.wall, "in")) {
    const names = receive(cfg.wall, f, cfg.inbox);
    if (names.length) landed(names);
  }
  watchDrops(cfg.outbox, (p) => send(p, cfg.wall, "out"));
  mkdirSync(cfg.inbox, { recursive: true });
}

// Only pages served from this house may call it (a web page elsewhere could otherwise reach
// the house through a rebinding DNS name).
const okHost = (h) => h === `${cfg.host}:${cfg.port}` || (cfg.host === "127.0.0.1" && h === `localhost:${cfg.port}`);

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (!okHost(req.headers.host)) return sendJson(res, 403, { error: "wrong host" });
  if (url.pathname === "/api/stream") return stream(req, res);
  const route = routes[`${req.method} ${url.pathname}`];
  if (!route) return req.method === "GET" ? serveStatic(req, res, url.pathname) : sendJson(res, 404, { error: "not found" });
  try {
    const body = req.method === "POST" ? await readBody(req) : {};
    const out = await route(body, req, res);
    if (out !== SENT) sendJson(res, 200, out ?? { ok: true });
  } catch (e) {
    sendJson(res, e.status || 500, { error: e.message });
  }
});

server.on("error", async (e) => {
  if (e.code !== "EADDRINUSE") throw e;
  // someone has the port: if it is a house already, this one is not needed
  const other = await fetch(`http://${cfg.host}:${cfg.port}/api/hello`).then((r) => r.json()).catch(() => null);
  console.error(other?.glassHouse ? `Glass House is already running (pid ${other.pid}).` : `Port ${cfg.port} is taken by something else.`);
  process.exit(other?.glassHouse ? 0 : 1);
});

server.listen(cfg.port, cfg.host, () => {
  ledger();
  // recall's index catches up with the conversations, behind everything else (house/recall.mjs)
  setTimeout(() => recall.update(), 5000);
  readAllowance(cfg.wallet); // seeds Wallet/allowance.md ($2 a day for openrouter) the first time
  const orphan = endOrphanPi(cfg);
  if (orphan) console.error(`Ended pi ${orphan} left by an earlier house.`);
  startPi();
  // its screen after a restart (Stage 18): stale work windows forgotten, old Terminal copies closed,
  // the console opened again; old window folders swept
  setTimeout(() => {
    sweep();
    tidy().then(() => consoleLine("the house started")).catch(() => {});
  }, 8000);
  // a research run cut off by a restart resumes, or is reported if its time is gone
  ready?.then(() => research.resume()).catch((e) => console.log(`[${new Date().toISOString()}] research not resumed: ${e.message}`));
  // links not read yet (a share that came while it was off, or a reading cut off): read them once
  // the house has settled
  setTimeout(() => library.unread().length && reader.start(), 60000);
  // conversations from before short names, newest first (a few cents in all, once)
  setTimeout(() => listSessions(cfg.sessions).slice(0, 40).forEach((c) => nameSoon(c.file)), 20000);
  console.log(`Glass House on http://${cfg.host}:${cfg.port}/ (pid ${process.pid}, data ${cfg.data})`);
});

async function shutdown() {
  server.close();
  // a research run going is left as it is on disk: the next start resumes it
  research?.leave();
  if (streaming) await stop().catch(() => {});
  await pi.stop();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
