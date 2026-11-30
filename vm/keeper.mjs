// The keeper: the Mac side of its computer. One Node process on 127.0.0.1:4871 that
//  - starts and stops the VM (lume) and says whether it is running,
//  - serves its screen to the window (noVNC, with a websocket to lume's VNC port),
//  - carries files across the wall: ~/Glass House/Inbox goes in, its Outbox comes out,
//  - lists snapshots and rolls the computer back to one,
//  - relays the house's chat page to 127.0.0.1:4872, so the Mac app talks only to this Mac
//    (an app reaching into the VM network directly makes macOS ask about local network access),
//  - opens a door on 127.0.0.1:4873 for a paired phone: the same screen and chat, token checked
//    on every request (door.mjs); tailscale serve carries it to the tailnet,
//  - starts the voice on 127.0.0.1:4874 if it is not there, and serves it under /voice/ on the
//    relay and the door (voice.mjs; docs/voice.md).
// It keeps no state of its own beyond a pid file: lume's files say what VMs exist, the process
// table says whether one runs, and the house answering says whether it is ready.
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, readFileSync, renameSync, statSync, watch, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { WebSocketServer } from "ws";
import { Lume, vmConfig } from "./lume.mjs";
import { Host } from "./host.mjs";
import { receive, send, waiting, watchDrops } from "../house/wall.mjs";
import { Door } from "./door.mjs";
import { Voice } from "./voice.mjs";
import { Gate } from "./gate.mjs";
import { Push } from "./apns.mjs";
import { signYes } from "./actkey.mjs";
import { Makes } from "./makes.mjs";
import { Shares } from "./shares.mjs";
import { ask as askScreen } from "../house/screen.mjs";
import { watchGlass } from "./glass-watch.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.error("[keeper]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const run = promisify(execFile);
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const cfg = vmConfig();
// its computer: the lume VM, or (Stage 23) the Mac the keeper runs on, which has nothing to boot
const lume = cfg.computer === "host" ? new Host(cfg) : new Lume(cfg);
const onHost = cfg.computer === "host";
const door = new Door(cfg.tokenFile);
const gate = new Gate({ data: dirname(cfg.dir), outbox: cfg.outbox, log: (m) => console.log(`[${new Date().toISOString()}] ${m}`) });
const voice = new Voice(cfg, (m) => console.log(`[${new Date().toISOString()}] ${m}`));
const push = new Push(cfg.apns, (m) => console.log(`[${new Date().toISOString()}] ${m}`));
// links he shares from the iPhone or the Mac (Stage 20): kept here at once, handed to the house
const shares = new Shares({ file: join(dirname(cfg.dir), "library-shares.jsonl"), house: () => (last.ip && last.state === "running" ? `http://${last.ip}:${cfg.housePort}` : null), log: (m) => console.log(`[${new Date().toISOString()}] ${m}`) });

// ---------------------------------------------------------------- is it running?
let doing = null; // "starting" | "stopping" | "going back" while the keeper itself is at it
let last = { state: "unknown" };
const pages = new Set();

async function hello(ip) {
  try {
    const r = await fetch(`http://${ip}:${cfg.housePort}/api/hello`, { signal: AbortSignal.timeout(2500) });
    return (await r.json()).glassHouse === true;
  } catch {
    return false;
  }
}

// A house that was up is counted gone only after it has missed MISSES checks in a row (SP17-4).
// One slow answer, or one relay request that met a restart, used to mark it gone at once: both
// apps then emptied the chat pane, and nothing looked again until some other request failed.
const MISSES = 3;
let misses = 0;
async function look() {
  const pid = await lume.runPid();
  // the address is asked of lume (a process) only when it may have changed
  let ip = pid ? (last.ip && last.house ? last.ip : await lume.ip()) : null;
  let houseUp = !!ip && (await hello(ip));
  if (!houseUp && pid && last.ip) {
    const fresh = await lume.ip();
    if (fresh && fresh !== ip) houseUp = await hello((ip = fresh));
  }
  if (houseUp) misses = 0;
  else if (pid && last.house && !doing && ++misses < MISSES) return last;
  const state = doing || (!pid ? "stopped" : houseUp ? "running" : "starting");
  return { state, ip, house: houseUp ? `http://127.0.0.1:${cfg.relayPort}/` : null, name: cfg.name, computer: cfg.computer };
}

// One look at a time: a relay error and the timer below asking together count as one check.
let looking = null;
function refresh() {
  looking ??= refreshNow().finally(() => (looking = null));
  return looking;
}
// Looked at every 4 s, so the pages hear a house that went or came back without anyone asking.
setInterval(() => !doing && refresh().catch(() => {}), 4000).unref();

// Whether the computer is meant to be on: set by starting it (or finding it on), cleared only by
// shutting it down from here. lume can crash by itself (Apple's VNC server assertion, see
// docs/evidence/stage-3/lume-crash.md and stage-17): the computer is then started again without
// waiting for him to press power, at most 3 times in 30 minutes, so a crash costs a minute.
let wanted = false;
let revived = [];
let reviving = false;
function reviveIfWanted(was, now) {
  if (!wanted || doing || reviving || now.state !== "stopped" || !["running", "starting"].includes(was.state)) return;
  const t = Date.now();
  revived = revived.filter((x) => t - x < 30 * 60000);
  if (revived.length >= 3) return log("its computer stopped by itself again; not starting it a 4th time in 30 minutes");
  revived.push(t);
  log("its computer stopped by itself (lume ended): starting it again");
  reviving = true;
  setTimeout(
    () =>
      start()
        .catch((e) => log(`could not start it again: ${e.message}`))
        .finally(() => (reviving = false)),
    3000,
  );
}

async function refreshNow() {
  const now = await look();
  if (now.state === "running") wanted = true;
  if (JSON.stringify(now) !== JSON.stringify(last)) {
    reviveIfWanted(last, now);
    const wasRunning = last.state === "running";
    last = now;
    debug("state", now);
    for (const p of pages) p.write(`data: ${JSON.stringify(now)}\n\n`);
    if (now.state === "running" && !wasRunning) {
      deliverWaiting();
      tellSnapshots();
      mirrorModels();
      mirrorCheckins();
      sendJudge();
    }
  }
  return now;
}

// Waits (bounded) for the computer to reach a state, telling the pages each step.
async function until(want, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) {
    if ((await refresh()).state === want) return true;
  }
  return false;
}

async function start() {
  if (doing) return last;
  wanted = true;
  if (await lume.runPid()) return until("running", 240000).then(refresh);
  doing = "starting";
  await refresh();
  try {
    await lume.start();
  } finally {
    doing = null;
  }
  // the house in it starts at login; booting to that point takes about a minute
  await until("running", 240000);
  checkScreenIsLocal();
  return refresh();
}

// The VM's VNC server must listen on this Mac only (vm/local-bind.c). Said in the log either way,
// loudly if it is open to the network.
async function checkScreenIsLocal() {
  const at = await lume.vncListens();
  // Screen Sharing listens on every interface; the Studio's packet filter keeps it to this Mac
  // and the tailnet (studio/lockdown.sh), which the log can't see from here
  if (onHost) return log(`its screen is this Mac's Screen Sharing: ${at.join(", ") || "not listening (Screen Sharing is off)"}`);
  const open = at.some((a) => !/^(127\.0\.0\.1|\[::1\]):/.test(a));
  console.log(`[${new Date().toISOString()}] ${open ? "WARNING: its screen's VNC port is open to the network" : "its screen's VNC port listens on this Mac only"}: ${at.join(", ") || "not listening"}`);
}

async function stop() {
  if (doing) return last;
  wanted = false;
  doing = "stopping";
  await refresh();
  try {
    return await lume.stop();
  } finally {
    doing = null;
    await refresh();
  }
}

// ---------------------------------------------------------------- snapshots
const SNAP = new RegExp(`^${cfg.name}-snap-(\\d{4})(\\d\\d)(\\d\\d)-(\\d\\d)(\\d\\d)(\\d\\d)$`);

async function snapshots() {
  if (onHost) return lume.backups();
  const all = await lume.list();
  return all
    .filter((v) => SNAP.test(v.name))
    .map((v) => {
      const [, y, mo, d, h, mi, s] = v.name.match(SNAP);
      return { name: v.name, at: new Date(+y, mo - 1, +d, +h, +mi, +s).toISOString() };
    })
    .sort((a, b) => (a.at < b.at ? 1 : -1));
}

// The live view in its computer shows the latest snapshot, but the list lives here on the Mac. So
// the keeper hands the house the list as it is (the house keeps it as a plain file it reads):
// when the computer comes up, after the keeper takes or goes back to one, and every few minutes
// (the nightly snapshot is taken by launchd, not the keeper).
async function tellSnapshots() {
  if (last.state !== "running") return;
  const list = await snapshots().catch(() => null);
  if (!list) return;
  await fetch(`http://${last.ip}:${cfg.housePort}/api/snapshots`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snapshots: list }),
    signal: AbortSignal.timeout(5000),
  }).catch((e) => debug("snapshots not told", e.message));
}
setInterval(tellSnapshots, 5 * 60 * 1000).unref();

// ---------------------------------------------------------------- his files, mirrored
// The real check-ins and models files live inside its computer, in Me/ (his choice, 23 Nov): he edits
// them there, or asks it to. The Mac keeps read-only mirrors in ~/Glass House, written from inside
// only: an edit made to a mirror is not taken in, and is put back at the next look.
function mirror(api, file, name, head) {
  let busy = false;
  async function look() {
    if (busy || last.state !== "running" || !last.ip) return;
    busy = true;
    try {
      const inside = await fetch(`http://${last.ip}:${cfg.housePort}${api}`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null));
      if (!inside?.text) return;
      const want = head + inside.text;
      let have = null;
      try {
        have = readFileSync(file, "utf8");
      } catch {}
      if (have === want) return;
      const tmp = file + ".tmp";
      writeFileSync(tmp, want, { mode: 0o444 });
      renameSync(tmp, file);
      log(have == null ? `${name}: mirror made from the file inside` : `${name}: mirror brought up to date from the file inside`);
    } catch (e) {
      debug(`${name} not mirrored`, e.message);
    } finally {
      busy = false;
    }
  }
  setInterval(look, 5000).unref();
  return look;
}
const mirrorCheckins = mirror("/api/checkins-file", cfg.checkinsMirror, "check-ins.md", "<!-- A read-only mirror. The real file is Me/check-ins.md in its computer: edit it there, or ask it in the chat. -->\n");
const mirrorModels = mirror("/api/models-file", cfg.modelsMirror, "models.txt", "# A read-only mirror. The real file is Me/models.txt in its computer: edit it there, or ask it in the chat.\n");

// ---------------------------------------------------------------- the judge's model
// The act-as-him judge's model is not in the models file (its computer can change that file). It is
// one line in ~/Glass House/judge.txt on the Mac, which only he edits; the keeper sends it to the
// house, which refuses it from anywhere but here, and pi takes it in its environment when it starts.
const JUDGE_SEED = "# The judge's model: the cheap model that says whether a click or keystroke on X, Reddit or Gmail\n# would act as you. It lives here on your Mac so its computer can't change it. One line, provider/model.\n\nopenrouter/z-ai/glm-5.3-flash\n";
let judgeSent = null;
async function sendJudge() {
  if (last.state !== "running" || !last.ip) return;
  try {
    if (!existsSync(cfg.judgeFile)) writeFileSync(cfg.judgeFile, JUDGE_SEED);
    const model = readFileSync(cfg.judgeFile, "utf8").split("\n").map((l) => l.trim()).find((l) => l && !l.startsWith("#"));
    if (!model) return;
    const hello = await fetch(`http://${last.ip}:${cfg.housePort}/api/hello`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json());
    if (hello.judge === model) return void (judgeSent = model);
    const r = await fetch(`http://${last.ip}:${cfg.housePort}/api/judge`, { method: "POST", headers: stamp({ "Content-Type": "application/json" }), body: JSON.stringify({ model }), signal: AbortSignal.timeout(30000) });
    const j = await r.json();
    if (r.ok) log(`judge.txt: the judge's model ${model} sent to the house${j.changed ? "" : " (it had it)"}`);
    else if (judgeSent !== `refused:${model}`) log(`judge.txt: the house refused ${model}: ${j.error}`);
    judgeSent = r.ok ? model : `refused:${model}`;
  } catch (e) {
    debug("judge not sent", e.message);
  }
}
setInterval(sendJudge, 10000).unref();

// ---------------------------------------------------------------- notices for his phone (SF-7)
// The house writes a notice when it spoke first and he wasn't looking (house/wake.mjs); the keeper
// sends each one once, by Apple push. Which ones were sent is kept beside the push key.
const sentFile = join(cfg.apns, "sent.json");
let noticesSent = (() => {
  try {
    return JSON.parse(readFileSync(sentFile, "utf8")).n || 0;
  } catch {
    return -1; // first run: don't send what is already there
  }
})();
let pushing = false;
let saidWhy = null;
async function sendNotices() {
  if (pushing || last.state !== "running" || !last.ip) return;
  pushing = true;
  try {
    const list = await fetch(`http://${last.ip}:${cfg.housePort}/api/notices?after=${Math.max(0, noticesSent)}`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : null));
    if (!Array.isArray(list)) return;
    if (noticesSent < 0) {
      noticesSent = list.at(-1)?.n || 0;
      writeFileSync(sentFile, JSON.stringify({ n: noticesSent }) + "\n");
      return;
    }
    for (const n of list) {
      // a notice that waited (no key yet, the keeper down) is old news: not sent later
      if (Date.now() - Date.parse(n.at) > 30 * 60000) {
        log(`notice ${n.n} not sent to his phone: over 30 minutes old`);
        noticesSent = n.n;
        writeFileSync(sentFile, JSON.stringify({ n: noticesSent }) + "\n");
        continue;
      }
      const why = push.why();
      if (why) {
        if (saidWhy !== why) log(`notice ${n.n} not sent to his phone: ${why}`);
        saidWhy = why;
        break; // kept until it can be sent
      }
      saidWhy = null;
      const r = await push.send({ title: n.title, body: n.body, session: n.session, mail: n.mail, n: n.n }).catch((e) => [{ ok: false, error: e.message }]);
      log(`notice ${n.n} sent to his phone: ${r.map((x) => (x.ok ? "delivered to Apple" : `refused (${x.status || ""} ${x.reason || x.error || ""})`)).join(", ")}`);
      noticesSent = n.n;
      writeFileSync(sentFile, JSON.stringify({ n: noticesSent }) + "\n");
    }
  } catch (e) {
    debug("notices", e.message);
  } finally {
    pushing = false;
  }
}
setInterval(sendNotices, 5000).unref();

const snapshotScript = join(ROOT, "vm/snapshot.sh");
const snapshot = (args, env = {}) => run("/bin/zsh", [snapshotScript, ...args], { env: { ...process.env, ...env }, timeout: 300000 });
const takeSnapshot = (env) => {
  if (onHost) throw Object.assign(new Error("On the Mac Studio, the nightly backup takes the place of snapshots."), { status: 409 });
  return snapshot(["take"], env);
};

// Going back: stop it, keep how it is now as one more snapshot (so going back can itself be
// undone), then make the VM a copy of the chosen snapshot and start it (vm/snapshot.sh).
async function rollBack(name) {
  if (onHost) throw Object.assign(new Error("On the Mac Studio there is no going back to a snapshot: restore from a backup instead."), { status: 409 });
  if (!(await snapshots()).some((s) => s.name === name)) throw Object.assign(new Error("No such snapshot"), { status: 404 });
  if (doing) throw Object.assign(new Error(`Busy: ${doing}`), { status: 409 });
  await stop();
  doing = "going back";
  await refresh();
  try {
    // no pruning yet: the oldest snapshot may be the one being gone back to
    await takeSnapshot({ GLASS_HOUSE_KEEP: "999" });
    await snapshot(["restore", name]);
    await snapshot(["prune"]);
  } finally {
    doing = null;
  }
  return start();
}

// ---------------------------------------------------------------- the wall
async function deliver(folder) {
  if (last.state !== "running") return false; // the house takes it in when it next starts
  const r = await fetch(`http://${last.ip}:${cfg.housePort}/api/wall/in`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ folder }),
  }).catch(() => null);
  debug("delivered", folder, r?.status);
  return r?.ok;
}
function deliverWaiting() {
  for (const f of waiting(cfg.wall, "in")) deliver(f);
}
watchDrops(cfg.inbox, (p) => deliver(send(p, cfg.wall, "in")));
// what it put in its Outbox arrives as an out-… folder in the wall
watchDrops(cfg.wall, (p) => {
  const folder = p.split("/").pop();
  if (folder.startsWith("out-")) receive(cfg.wall, folder, cfg.outbox);
});
watchDrops(cfg.outbox, () => {}); // only makes sure the folder exists

// ---------------------------------------------------------------- music and narration for pi
// (Stage 16, vm/makes.mjs): what pi asked for is made here and sent in like any dropped file.
const makes = new Makes({
  cfg,
  voice,
  sendIn: (file) => {
    const folder = send(file, cfg.wall, "in");
    deliver(folder);
    return folder;
  },
  log: (m) => console.log(`[${new Date().toISOString()}] ${m}`),
});
setInterval(() => last.state === "running" && last.ip && makes.tick(`http://${last.ip}:${cfg.housePort}`), 4000).unref();

// ---------------------------------------------------------------- http
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };
const STATIC = { "/screen/": join(ROOT, "vm/screen"), "/novnc/": join(ROOT, "node_modules/@novnc/novnc") };

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
async function readBody(req) {
  let s = "";
  for await (const c of req) s += c;
  return s ? JSON.parse(s) : {};
}

const routes = {
  "GET /api/hello": () => ({ glassHouseKeeper: true, pid: process.pid }),
  "GET /api/computer": () => refresh(),
  "POST /api/computer/start": () => start(),
  "POST /api/computer/stop": () => stop(),
  // the screen page asks for the VNC password; only pages served from here can (host check)
  // (on the Studio, Glass's viewer when GLASS_HOUSE_GLASS_URL names one: no VNC password is handed out then)
  // with its screen's size (from the screen helper), so the app can give the screen pane that shape
  "GET /api/screen": async () =>
    onHost && process.env.GLASS_HOUSE_GLASS_URL
      ? { glass: process.env.GLASS_HOUSE_GLASS_URL, ...(await askScreen({ cmd: "info" }, { timeoutMs: 3000 }).then((r) => r.screen || {}).catch(() => ({}))) }
      : { password: lume.vncPassword(), port: cfg.vncPort, video: onHost },
  "GET /api/snapshots": () => snapshots(),
  "POST /api/snapshots/take": async () => (await takeSnapshot(), tellSnapshots(), snapshots()),
  "POST /api/snapshots/rollback": (b) => rollBack(String(b.name || "")),
  // a one-time code for pairing a phone; the Mac app shows it (Computer > Pair a Phone)
  "POST /api/pair": () => door.newCode(),
  // the Mac's share menu (Stage 20): a link for his Library
  "POST /api/library/share": (b) => shares.take({ ...b, from: b.from || "Mac" }),
};

// What a phone may ask the keeper through the door: only what its screen page uses.
// On the Mac Studio the Mac app comes through the door too (Stage 23), so pairing a phone and the
// backup list are there; shutting down and going back stay off it.
const PHONE = new Set(["GET /api/screen", "GET /api/computer", "GET /api/computer/stream", "POST /api/computer/start",
  ...(onHost ? ["POST /api/pair", "GET /api/snapshots", "POST /api/library/share"] : [])]);
const forPhone = (method, path) => PHONE.has(`${method} ${path}`) || (method === "GET" && Object.keys(STATIC).some((p) => path.startsWith(p)));

const okHost = (h) => h === `127.0.0.1:${cfg.keeperPort}` || h === `localhost:${cfg.keeperPort}`;

const server = createServer((req, res) => {
  if (!okHost(req.headers.host)) return sendJson(res, 403, { error: "wrong host" });
  handle(req, res, new URL(req.url, "http://x"));
});

async function handle(req, res, url) {
  if (url.pathname === "/") {
    res.writeHead(302, { Location: "/screen/" });
    return res.end();
  }
  if (url.pathname === "/api/computer/stream") {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
    pages.add(res);
    res.write(`data: ${JSON.stringify(last)}\n\n`);
    req.on("close", () => pages.delete(res));
    refresh();
    return;
  }
  const route = routes[`${req.method} ${url.pathname}`];
  if (route) {
    try {
      const body = req.method === "POST" ? await readBody(req) : {};
      return sendJson(res, 200, (await route(body)) ?? { ok: true });
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message });
    }
  }
  for (const [prefix, dir] of Object.entries(STATIC)) {
    if (req.method !== "GET" || !url.pathname.startsWith(prefix)) continue;
    let file = normalize(join(dir, url.pathname.slice(prefix.length) || "index.html"));
    if (file.startsWith(dir + "/") && existsSync(file) && statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
      return createReadStream(file).pipe(res);
    }
  }
  sendJson(res, 404, { error: "not found" });
}

// The screen: a websocket from the page, bytes passed straight to lume's VNC server on this Mac.
// When the VM goes away the VNC socket closes, which is also when the pages hear it has stopped.
//
// lume must never see its last viewer leave. Measured 22 Nov (docs/evidence/stage-3/lume-crash.md):
// when no viewer has been connected for about 20 s or more, the next one to connect crashes lume
// (an assertion in Apple's VNC server, -[_VZVirtualMachineAccessor addAccessorObserver:]), and
// the VM with it. Gaps of 15 s or less, and viewers coming and going while another watches, never
// did. So when the last viewer leaves, its connection to lume is kept open and quiet ("parked":
// it asks for nothing, so lume sends next to nothing) until a new viewer has been on for a while.
const wss = new WebSocketServer({ noServer: true });
const PING_MS = 4000;
const HANDOVER_MS = 5000;
let viewers = 0;
let parked = null;
const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

function park(vnc) {
  parked?.destroy();
  parked = vnc;
  vnc.removeAllListeners("data");
  vnc.on("data", () => {});
  vnc.once("close", () => parked === vnc && (parked = null));
  log("kept the last viewer's VNC connection open");
}

server.on("upgrade", (req, socket, head) => {
  if (!okHost(req.headers.host)) return socket.destroy();
  screenSocket(req, socket, head);
});
// Its screen as video (Stage 23, screen/Stream.swift): on the Studio the screen helper encodes the screen as
// H.264 and serves it on loopback; each viewer gets its own connection, and each of the helper's messages
// (a 4-byte length, then the message) goes on as one websocket message. Only the picture comes this way;
// the pointer and keys still go through /vnc.
const STREAM_PORT = Number(process.env.GLASS_HOUSE_STREAM_PORT || 4875);
function videoSocket(req, socket, head) {
  if (!onHost) return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    const src = connect({ port: STREAM_PORT, host: "127.0.0.1" });
    const who = req.headers["x-forwarded-for"] || req.socket.remoteAddress;
    let buf = Buffer.alloc(0);
    let sent = 0;
    let skipping = false;
    src.on("connect", () => log(`screen video opened (${who})`));
    src.on("data", (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= 4) {
        const n = buf.readUInt32BE(0);
        if (buf.length < 4 + n) break;
        const msg = buf.subarray(4, 4 + n);
        buf = buf.subarray(4 + n);
        // a viewer that has fallen far behind (a phone on a slow link) skips to the next key frame
        // rather than queueing ever more; a frame depends on the ones before it, so once one is
        // skipped every frame up to the next key frame is (kind 1 = config, 2 = key frame, 3 = frame)
        if (msg[0] === 2) skipping = false;
        else if (msg[0] === 3 && (skipping || ws.bufferedAmount > 2 * 1024 * 1024)) {
          skipping = true;
          continue;
        }
        if (ws.readyState === ws.OPEN) ws.send(msg);
        sent += msg.length;
      }
    });
    const end = () => {
      src.destroy();
      if (ws.readyState === ws.OPEN) ws.close();
    };
    src.on("error", (e) => {
      log(`screen video: the screen helper did not answer (${e.code || e.message})`);
      end();
    });
    src.on("close", end);
    ws.on("close", () => {
      src.destroy();
      log(`screen video closed (${who}), ${Math.round(sent / 1024)} KB sent`);
    });
  });
}
function screenSocket(req, socket, head) {
  if (new URL(req.url, "http://x").pathname === "/stream") return videoSocket(req, socket, head);
  if (new URL(req.url, "http://x").pathname !== "/vnc") return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => {
    // "localhost": lume's VNC server listens on ::1 and/or 127.0.0.1 (vm/local-bind.c)
    const vnc = connect({ port: cfg.vncPort, host: "localhost", autoSelectFamily: true });
    const who = req.headers["x-forwarded-for"] || req.socket.remoteAddress;
    viewers++;
    log(`screen viewer opened (${who}), ${viewers} watching`);
    let got = 0;
    vnc.on("data", (d) => {
      got += d.length;
      if (ws.readyState === ws.OPEN) ws.send(d);
    });
    ws.on("message", (d) => vnc.write(d));
    // once this viewer is properly on, the parked connection can go
    const handover = setTimeout(() => {
      if (!ended && parked && parked !== vnc) {
        parked.destroy();
        parked = null;
      }
    }, HANDOVER_MS);
    // A phone put away is frozen by iOS without closing its socket; a viewer that stops
    // answering pings is let go rather than left holding a dead connection.
    let alive = true;
    ws.on("pong", () => (alive = true));
    const beat = setInterval(() => {
      if (!alive) return end("stopped answering");
      alive = false;
      ws.ping();
    }, PING_MS);
    let ended = false;
    const end = (why = "closed") => {
      if (ended) return;
      ended = true;
      clearInterval(beat);
      clearTimeout(handover);
      viewers--;
      log(`screen viewer ${why} (${who}), ${viewers} watching`);
      // the last viewer, past the VNC handshake, with lume still there: keep its connection
      // (lume only: Screen Sharing has no such crash, and a kept connection would keep its "being
      // watched" indicator on)
      if (!onHost && viewers === 0 && !vnc.destroyed && got > 1000 && !why.includes("VNC server")) park(vnc);
      else vnc.destroy();
      ws.terminate();
      refresh();
    };
    vnc.on("error", () => end("lost the VNC server"));
    vnc.on("close", () => end("closed by the VNC server"));
    ws.on("close", () => end());
  });
}

// The relay: every request to 127.0.0.1:4872 goes to the house in the VM as it is (event streams
// included), with the Host the house expects. Nothing is changed or kept on the way.
const relay = createServer((req, res) => {
  if (!okRelayHost(req.headers.host)) return sendJson(res, 403, { error: "wrong host" });
  if (req.url.startsWith("/voice/")) return voice.pass(req, res);
  if (req.method === "POST" && req.url === "/api/waiting/answer") return answerThrough(req, res, "mac");
  toHouse(req, res);
});

// Anoop answering a waiting card, from one of his pages. A "send" card is the gate (vm/gate.mjs):
// his yes is written down here on the Mac and carried out here, then the answer goes on to the
// house, which writes it into the card's file and tells pi what happened. Other cards pass through.
async function answerThrough(req, res, via) {
  let body;
  try {
    body = await readBody(req);
  } catch {
    return sendJson(res, 400, { error: "bad answer" });
  }
  if (!last.ip) return sendJson(res, 503, { error: "its computer is not running" });
  const house = `http://${last.ip}:${cfg.housePort}`;
  const items = await fetch(`${house}/api/waiting`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => []);
  const item = Array.isArray(items) ? items.find((i) => i.id === body.id) : null;
  let done = "";
  // only a card still open: one already answered (even by a yes written inside its computer) is
  // not Anoop's to carry out now
  if (item?.kind === "send" && !item.answer) done = await gate.answered(item, String(body.value), via);
  // an action held as him (house/actgate.mjs): his answer is signed here, with a key that never
  // enters its computer, so only a yes that came through his pages lets the action through
  let signature;
  if (item?.kind === "act" && !item.answer) {
    signature = signYes(cfg.actKey, `${item.id}|${String(body.value)}|${item.about?.digest}`);
    log(`act card ${item.id}: Anoop said ${body.value} (${via}); signed`);
  }
  const r = await fetch(`${house}/api/waiting/answer`, {
    method: "POST",
    headers: stamp({ "Content-Type": "application/json" }),
    body: JSON.stringify({ id: body.id, value: body.value, from: via, ...(done ? { done } : {}), ...(signature ? { signature } : {}) }),
  }).catch((e) => ({ ok: false, status: 502, json: async () => ({ error: e.message }) }));
  sendJson(res, r.status || 502, await r.json().catch(() => ({})));
}
// The chat page's own files, from this Mac, when the house can't serve them (SP17-6): the page then
// still opens, shows what it last had and says plainly that the house is away, and fills in by
// itself when it is back. Only the page's files: every /api/ request still goes to the house.
const PAGE = join(ROOT, "page");
function pageFromMac(req, res) {
  if (req.method !== "GET") return false;
  const path = req.url.split("?")[0];
  if (path.startsWith("/api/") || path.startsWith("/voice/")) return false;
  const file = normalize(join(PAGE, path === "/" ? "index.html" : path.slice(1)));
  if (!file.startsWith(PAGE + "/") || !existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Cache-Control": "no-store" });
  createReadStream(file).pipe(res);
  return true;
}
// On the host (Stage 23) the house sees the keeper's requests come from loopback, like pi's own; the
// keeper's key, in a 0600 file the house is pointed at (GLASS_HOUSE_KEEPER_KEY), marks the ones it
// relays as his. A key a client sent is always replaced, so only the keeper sets it.
// (read once, on first use: a function, so a call before this line has run still works)
function keeperKey() {
  if (!onHost) return null;
  if (stamp.key) return stamp.key;
  const file = join(cfg.dir, "house-key");
  if (!existsSync(file)) writeFileSync(file, randomBytes(24).toString("base64url"), { mode: 0o600 });
  return (stamp.key = readFileSync(file, "utf8").trim());
}
function stamp(headers) {
  delete headers["x-glass-house-keeper"];
  const key = keeperKey();
  if (key) headers["x-glass-house-keeper"] = key;
  return headers;
}
keeperKey(); // written at start, so the house finds it whenever it looks
function toHouse(req, res) {
  if (!last.ip) return pageFromMac(req, res) || sendJson(res, 503, { error: "its computer is not running" });
  const up = request(
    { host: last.ip, port: cfg.housePort, method: req.method, path: req.url, headers: stamp({ ...req.headers, host: `${last.ip}:${cfg.housePort}` }) },
    (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
      // the house went away mid-answer (a restart): end the page's side too, so its stream
      // reconnects instead of waiting forever on a connection nothing will write to again
      r.on("close", () => !r.complete && res.destroy());
    },
  );
  up.on("error", (e) => {
    log(`relay to the house failed: ${req.method} ${req.url.split("?")[0]}: ${e.code || ""} ${e.message}`);
    refresh();
    if (!res.headersSent && pageFromMac(req, res)) return;
    if (!res.headersSent) res.writeHead(502, { "Content-Type": "application/json" });
    res.end();
  });
  res.on("close", () => up.destroy());
  req.pipe(up);
}
const okRelayHost = (h) => h === `127.0.0.1:${cfg.relayPort}` || h === `localhost:${cfg.relayPort}`;
relay.listen(cfg.relayPort, "127.0.0.1");

// The door: everything the Mac app sees, for a phone with the token. Its pairing is the one
// request that needs no token (it is how the token is got), and a wrong code costs a try.
const doorServer = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  if (req.method === "POST" && url.pathname === "/pair") {
    const token = door.pair((await readBody(req).catch(() => ({}))).code);
    debug("pairing", token ? "accepted" : "refused");
    return token ? sendJson(res, 200, { token }) : sendJson(res, 403, { error: "That code is not right, or it has run out. Show a new one on the Mac." });
  }
  if (!door.allowed(req.headers)) return sendJson(res, 401, { error: "Not paired" });
  if (url.pathname === "/door") return sendJson(res, 200, { glassHouseDoor: true, computer: last.state });
  if (forPhone(req.method, url.pathname)) return handle(req, res, url);
  if (url.pathname.startsWith("/voice/")) return voice.pass(req, res);
  if (req.method === "POST" && url.pathname === "/api/waiting/answer") return answerThrough(req, res, "phone");
  // links shared on his iPhone (Stage 20): Sage sends each link it saves here (his one share target
  // on the phone, his choice of 24 Nov); kept on the Mac at once, even while the house is busy or away
  if (req.method === "POST" && url.pathname === "/library/share") {
    try {
      const b = await readBody(req);
      return sendJson(res, 200, shares.take({ ...b, from: b.from === "Sage" ? "Sage" : "iPhone" }));
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message });
    }
  }
  // the phone app's push token (SF-7); kept on the Mac only
  if (req.method === "POST" && url.pathname === "/push/register") {
    try {
      const r = push.register(await readBody(req));
      log("push: the phone app registered for notices");
      return sendJson(res, 200, r);
    } catch (e) {
      return sendJson(res, e.status || 500, { error: e.message });
    }
  }
  if (url.pathname.startsWith("/api/computer") || url.pathname.startsWith("/api/snapshots") || url.pathname === "/api/pair" || url.pathname.startsWith("/api/wall")) {
    return sendJson(res, 403, { error: "not from a phone" });
  }
  toHouse(req, res);
});
doorServer.on("upgrade", (req, socket, head) => {
  if (!door.allowed(req.headers)) {
    socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    return;
  }
  screenSocket(req, socket, head);
});
doorServer.listen(cfg.doorPort, "127.0.0.1");

server.on("error", (e) => {
  console.error(e.code === "EADDRINUSE" ? `Port ${cfg.keeperPort} is taken (a keeper may be running).` : e.message);
  process.exit(1);
});
// On a real Mac (Stage 23) the machine is its computer, so it must not go to sleep while the keeper
// runs: macOS's own caffeinate holds that (the display may still sleep), and ends with the keeper.
if (onHost) {
  const { spawn } = await import("node:child_process");
  spawn("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], { stdio: "ignore", detached: true }).unref();
}

server.listen(cfg.keeperPort, "127.0.0.1", async () => {
  console.log(`Glass House keeper on http://127.0.0.1:${cfg.keeperPort}/ (pid ${process.pid}, ${onHost ? "its computer is this Mac" : `VM ${cfg.name}`})`);
  if (onHost) {
    // the keeper running means Glass House is wanted: all of it, not only the part that was started
    const loaded = await lume.ensureAgents().catch((e) => (log(`agents not checked: ${e.message}`), []));
    if (loaded.length) log(`agents that were off, loaded again: ${loaded.join(", ")}`);
    // its screen pane's stream comes back by itself when a display change stops it (vm/glass-watch.mjs)
    if (process.env.GLASS_HOUSE_GLASS_URL) watchGlass({ log });
  }
  await refresh();
  voice.ensure();
  setInterval(() => voice.ensure(), 30000).unref();
});
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
