// Every path and setting the house uses, from the environment with Mac defaults. The house will
// later run unchanged inside a macOS VM, so nothing below may assume this particular Mac: change
// an environment variable, not the code.
import { homedir, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// GLASS_HOUSE_HOST: an address to listen on, or "private" for this machine's own address on a
// private network (inside the VM, the one the Mac reaches it on). Never all interfaces: a house
// must not answer on a public address. "private" gives null until the network is up.
export function resolveHost(value = "127.0.0.1", nets = networkInterfaces()) {
  if (value !== "private") return value;
  const isPrivate = (a) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a);
  for (const list of Object.values(nets))
    for (const n of list || []) if (n.family === "IPv4" && !n.internal && isPrivate(n.address)) return n.address;
  return null;
}

export function loadConfig(env = process.env) {
  const data = env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House");
  return {
    host: resolveHost(env.GLASS_HOUSE_HOST || "127.0.0.1"),
    port: Number(env.GLASS_HOUSE_PORT || 4870),
    data,
    // pi's own files: one JSONL per conversation, written by pi alone
    sessions: env.GLASS_HOUSE_SESSIONS || join(data, "sessions"),
    // the scratch folder pi works in (its tools act here)
    work: env.GLASS_HOUSE_WORK || join(data, "work"),
    // every record the house and pi exchanged, one file per pi process
    logs: join(data, "logs"),
    // skills pi may load (folders holding SKILL.md); pi's own discovery is off so nothing else leaks in
    skills: env.GLASS_HOUSE_SKILLS || join(data, "skills"),
    // the house's only state of its own: which conversation is open and the chosen model
    stateFile: join(data, "house.json"),
    piPidFile: join(data, "pi.pid"),
    // pi's agent dir holds the provider sign-ins; the house points pi at it and never reads it
    piAgentDir: env.GLASS_HOUSE_PI_AGENT_DIR || join(homedir(), "paperclip-local/pi-agent"),
    piCli: env.GLASS_HOUSE_PI_CLI || join(ROOT, "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js"),
    node: env.GLASS_HOUSE_NODE || process.execPath,
    model: env.GLASS_HOUSE_MODEL || "openrouter/z-ai/glm-5.3-flash",
    page: join(ROOT, "page"),
    // put first on pi's PATH: commands that must go through the house's own helpers (screencapture)
    bin: join(ROOT, "house/bin"),
    // inside its VM: the shared folder files cross the wall through, and its Inbox and Outbox
    wall: env.GLASS_HOUSE_WALL || null,
    // what the live view reads (house/live.mjs): Me/ (its journey), the Diary, its Downloads, and
    // the snapshot list the keeper leaves here
    me: env.GLASS_HOUSE_ME || null,
    diary: env.GLASS_HOUSE_DIARY || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Diary"),
    downloads: env.GLASS_HOUSE_DOWNLOADS || join(homedir(), "Downloads"),
    snapshotsFile: join(data, "snapshots.json"),
    // Anoop's model choices: his ~/Glass House/models.txt, kept in step by the keeper, and what
    // each job uses now as the house last settled it (house/models-file.mjs)
    // his models file lives inside its computer, in Me/ beside check-ins.md (his choice, 23 Nov); the
    // Mac keeps a read-only mirror
    modelsFile: env.GLASS_HOUSE_MODELS_FILE || (env.GLASS_HOUSE_ME ? join(env.GLASS_HOUSE_ME, "models.txt") : join(data, "models.txt")),
    // what the decision model is asked about each message on Auto (house/decide.mjs); his file, beside models.txt
    decisionsFile: env.GLASS_HOUSE_DECISIONS_FILE || (env.GLASS_HOUSE_ME ? join(env.GLASS_HOUSE_ME, "decisions.md") : join(data, "decisions.md")),
    // the act-as-him judge's model is not in that file (pi can edit it): the keeper sends it from the
    // Mac (POST /api/judge, refused from inside), and pi gets it in its environment when it starts
    judgeModel: env.GLASS_HOUSE_JUDGE_MODEL || "openrouter/z-ai/glm-5.3-flash",
    modelsResolved: env.GLASS_HOUSE_MODELS_RESOLVED || join(data, "models.resolved.json"),
    // what wakes it by itself (house/checkins.mjs, house/wake.mjs): inside its computer, in Me/ on
    // its Desktop, where Anoop edits it on its screen or asks it to (his choice, 23 Nov); so it is
    // also one of its context files, read before every run
    checkinsFile: env.GLASS_HOUSE_CHECKINS_FILE || (env.GLASS_HOUSE_ME ? join(env.GLASS_HOUSE_ME, "check-ins.md") : join(data, "check-ins.txt")),
    // the watches (Stage 14, house/watches.mjs): one file per watched account, on its Desktop
    watchesDir: env.GLASS_HOUSE_WATCHES || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Watches"),
    // one writer per change: the folders a specialist is changing now (house/specialists.mjs)
    locks: env.GLASS_HOUSE_LOCKS || join(data, "locks"),
    // the wallet (house/wallet.mjs): the ledger, the daily allowance, calls made outside a session
    // what waits for Anoop, one file each (house/waiting.mjs)
    waiting: env.GLASS_HOUSE_WAITING || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Waiting"),
    wallet: env.GLASS_HOUSE_WALLET || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Wallet"),
    // its mailbox to him, read in his app (house/mailbox.mjs)
    // the house's own log (launchd's output in its computer): arrivals and Inbox landings for Log
    houseLog: env.GLASS_HOUSE_LOG || join(homedir(), "Library/Logs/glass-house.log"),
    mail: env.GLASS_HOUSE_MAIL || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Mail"),
    inbox: env.GLASS_HOUSE_INBOX || join(homedir(), "Desktop/Inbox"),
    outbox: env.GLASS_HOUSE_OUTBOX || join(homedir(), "Desktop/Outbox"),
    // deep research (Stage 15, house/research.mjs): one folder per run on its Desktop, and the
    // pointer to the chat's run going now, which the evidence tool reads
    research: env.GLASS_HOUSE_RESEARCH || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Research"),
    researchNow: join(data, "research-now.json"),
    // a run asked for while pi was working, started when its turn ends (house/research-run.mjs)
    researchQueue: join(data, "research-queue.json"),
    // question cards before a run (DR-12): one file each
    researchBriefs: join(env.GLASS_HOUSE_WORK || join(data, "work"), "Research", ".briefs"),
    // the team (Stage 16, house/team.mjs): one file per member on its Desktop; plans live in each
    // project's folder (house/plans.mjs); music and speech asked of the Mac wait in makes/
    teamDir: env.GLASS_HOUSE_TEAM || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Team"),
    projects: join(env.GLASS_HOUSE_WORK || join(data, "work"), "Projects"),
    makes: env.GLASS_HOUSE_MAKES || join(data, "makes"),
    // his Library (Stage 20, house/library.mjs): one file per link he saved, on its Desktop
    library: env.GLASS_HOUSE_LIBRARY || join(env.GLASS_HOUSE_WORK || join(data, "work"), "Library"),
    // GLASS_HOUSE_NO_WITHDRAW=1 runs pi without the withdraw extension (only to show what it fixes)
    extensions: [
      ...(env.GLASS_HOUSE_NO_WITHDRAW ? [] : [join(ROOT, "house/pi-ext/withdraw.ts")]),
      // code mode (DREAM 14): pi's own, which --no-extensions would otherwise leave out, loaded through the
      // house so the fresh start can have its tools found on demand (house/pi-ext/codemode.ts); the tool
      // itself is turned on in pi's settings.json ("defaultTools": ["+codemode"])
      ...(env.GLASS_HOUSE_CODEMODE ? [join(ROOT, "house/pi-ext/codemode.ts")] : []),
      // cards in the chat: the show tool (house/pi-ext/cards.ts)
      join(ROOT, "house/pi-ext/cards.ts"),
      // what waits for Anoop: the ask_anoop tool, and the gate on sending (house/pi-ext/gate.ts)
      join(ROOT, "house/pi-ext/gate.ts"),
      // inside its computer: Desktop/Me is what it is told (house/pi-ext/me.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/me.ts")] : []),
      // inside its computer: only its own skills and those he said yes to (house/pi-ext/skills.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/skills.ts")] : []),
      // inside its computer: the Diary, dated facts, things it got wrong (house/pi-ext/memory.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/memory.ts")] : []),
      // inside its computer: a fresh start for every reply, with recall (house/pi-ext/recall.ts)
      ...(env.GLASS_HOUSE_ME && !env.GLASS_HOUSE_NO_RECALL ? [join(ROOT, "house/pi-ext/recall.ts")] : []),
      // inside its computer: deep research's evidence file and report (house/pi-ext/research.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/research.ts")] : []),
      // inside its computer: the coding apps it can hand work to (house/pi-ext/specialists.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/specialists.ts")] : []),
      // inside its computer: the team, plans, and music and speech made on the Mac (house/pi-ext/team.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/team.ts")] : []),
      // inside its computer: apps signed in there (Claude Code) as pi's model providers, listed in
      // Me/cli-providers.txt (house/pi-ext/cli-provider.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/cli-provider.ts")] : []),
      // inside its computer: its own shell and file edits shown in a "pi shell" Terminal (Stage 18)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/shell.ts")] : []),
      // inside its computer: his Library, searched by meaning (house/pi-ext/library.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/library.ts")] : []),
      // inside its computer: its screen, through the screen helper app (house/pi-ext/screen.ts)
      ...(env.GLASS_HOUSE_SCREEN ? [join(ROOT, "house/pi-ext/screen.ts")] : []),
      // inside its computer: keep_going, so a job longer than one run carries on (house/pi-ext/keep-going.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/keep-going.ts")] : []),
      // inside its computer: night_shift, the long jobs he wants done once a night (house/pi-ext/night-shift.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/night-shift.ts")] : []),
      // inside its computer: the watches, run by Glass House itself (house/pi-ext/watches.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/watches.ts")] : []),
      // last: with the fresh start's "on_demand", the prompt is one line (house/pi-ext/on-demand.ts)
      ...(env.GLASS_HOUSE_ME ? [join(ROOT, "house/pi-ext/on-demand.ts")] : []),
    ],
  };
}
