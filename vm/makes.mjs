// Music and narration for its computer (Stage 16), made here on the Mac by the keeper. Nothing
// inside its computer makes sound, so pi's make_music and narrate tools leave a request in the
// house (house/makes.mjs); the keeper asks for the waiting ones every few seconds, makes each
// here, one at a time, sends the file across the wall into its Inbox, and says it is done.
//
//  - Music: ACE-Step 1.5 (the local-music skill's server, 127.0.0.1:8002). It holds about 4 GB,
//    so it is started for a request and stopped once no more music waits. Each file is levelled
//    to -16 LUFS (local renders come out quiet) and measured.
//  - Speech: the house's own voice (voice/server.py, /speak), sentence by sentence, joined with a
//    short pause; then heard back through the same voice service's /hear, so pi can check the words.
//
// Nothing is played: files are made, measured and sent. Every step is a line in the keeper's log.
import { execFile, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const HOME = homedir();
const MUSIC_DIR = process.env.ACESTEP_DIR || join(HOME, "Desktop/claude-code/ace-step-1.5");
const MUSIC_SCRIPT = process.env.GLASS_HOUSE_MUSIC_SCRIPT || join(HOME, ".claude/skills/local-music/scripts/server.sh");
const MUSIC_PORT = Number(process.env.ACESTEP_PORT || 8002);
const MUSIC_MODEL = "ACE-Step 1.5 turbo (acestep-v15-turbo, 5Hz LM 1.7B), on the Mac";
const PATH = [join(HOME, ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", process.env.PATH].join(":");
const FFMPEG = process.env.GLASS_HOUSE_FFMPEG || "/opt/homebrew/bin/ffmpeg";
const FFPROBE = process.env.GLASS_HOUSE_FFPROBE || "/opt/homebrew/bin/ffprobe";

// ---------------------------------------------------------------- the job's log, over the wall
// Stage 18 (GL-5): what the Mac does for a make is shown inside its computer, in a Terminal there.
// The computer never reaches out: the keeper pushes the lines in with its updates. A log file the
// job writes to (ACE-Step's server.log, the voice's log) is followed while the job runs.
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
export function followLog(file, onLines, everyMs = 2000) {
  let pos = 0;
  try {
    pos = statSync(file).size;
  } catch {}
  const tick = () => {
    try {
      const size = statSync(file).size;
      if (size < pos) pos = 0;
      if (size === pos) return;
      const fd = openSync(file, "r");
      const buf = Buffer.alloc(Math.min(size - pos, 64 * 1024));
      readSync(fd, buf, 0, buf.length, Math.max(pos, size - buf.length));
      closeSync(fd);
      pos = size;
      const lines = buf.toString("utf8").replace(ANSI, "").split(/\r?\n|\r/).map((l) => l.trimEnd()).filter(Boolean);
      if (lines.length) onLines(lines.slice(-30).map((l) => l.slice(0, 300)));
    } catch {}
  };
  const t = setInterval(tick, everyMs);
  // a job that failed half way never says stop: following ends on its own after 40 minutes
  const cap = setTimeout(() => clearInterval(t), 40 * 60000);
  return () => {
    tick();
    clearInterval(t);
    clearTimeout(cap);
  };
}

// ---------------------------------------------------------------- measuring
export async function lengthOf(file) {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file]);
  return Math.round(parseFloat(stdout) * 100) / 100;
}
// integrated loudness (EBU R128), as ffmpeg's ebur128 filter sums it up
export async function loudnessOf(file) {
  const { stderr } = await run(FFMPEG, ["-hide_banner", "-nostats", "-i", file, "-af", "ebur128", "-f", "null", "-"], { maxBuffer: 64 * 1024 * 1024 });
  const m = stderr.match(/Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS/);
  return m ? parseFloat(m[1]) : null;
}

// ---------------------------------------------------------------- speech
// A WAV's PCM and format (the voice answers 16-bit mono).
export function pcmOf(buf) {
  if (buf.toString("ascii", 0, 4) !== "RIFF") throw new Error("not a WAV");
  let i = 12;
  let fmt = null;
  while (i + 8 <= buf.length) {
    const id = buf.toString("ascii", i, i + 4);
    const size = buf.readUInt32LE(i + 4);
    if (id === "fmt ") fmt = { channels: buf.readUInt16LE(i + 10), rate: buf.readUInt32LE(i + 12), bits: buf.readUInt16LE(i + 22) };
    if (id === "data") return { ...fmt, data: buf.subarray(i + 8, i + 8 + size) };
    i += 8 + size + (size % 2);
  }
  throw new Error("no audio in the WAV");
}
export function wavOf(chunks, rate) {
  const data = Buffer.concat(chunks);
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write("WAVEfmt ", 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write("data", 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}
// Sentences, with long ones split at commas, so each reading stays short (the voice drifts on long ones).
export function sentences(text, max = 280) {
  const out = [];
  for (const s of String(text).replace(/\s+/g, " ").trim().match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || []) {
    let t = s.trim();
    while (t.length > max) {
      const cut = t.lastIndexOf(",", max - 1);
      const at = cut > 40 ? cut + 1 : t.lastIndexOf(" ", max);
      out.push(t.slice(0, at).trim());
      t = t.slice(at).trim();
    }
    if (t) out.push(t);
  }
  return out;
}

export class Makes {
  constructor({ cfg, voice, sendIn, log }) {
    this.cfg = cfg;
    this.voice = voice;
    this.sendIn = sendIn; // (file) => wall folder delivered into its Inbox
    this.log = log;
    this.busy = false;
    this.out = join(cfg.dir, "..", "makes-out");
  }

  async tick(house) {
    if (this.busy || !house) return;
    this.busy = true;
    try {
      const list = await fetch(`${house}/api/makes`, { signal: AbortSignal.timeout(5000) }).then((r) => (r.ok ? r.json() : []));
      for (const m of Array.isArray(list) ? list : []) {
        const post = (change) => fetch(`${house}/api/makes/update`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: m.id, ...change }) }).catch(() => null);
        // every step is also a line in its computer's Terminal for this make (GL-5)
        const tell = (change) => post({ ...change, say: [...(change.say || []), ...(change.note ? [`${change.state === "failed" ? "✕ " : change.state === "done" ? "✓ " : ""}${change.note}${change.error ? `: ${change.error}` : ""}`] : [])] });
        m.say = (lines) => post({ say: lines });
        const started = new Date().toISOString();
        const t0 = Date.now();
        try {
          const done = m.kind === "music" ? await this.music(m, tell) : await this.speech(m, tell);
          const folder = this.sendIn(done.file);
          this.log(`made ${m.kind} for pi: ${m.file} (${done.seconds} s, ${done.loudness} LUFS), sent in as ${folder}`);
          await tell({ state: "done", note: "made, in its Inbox", started, ended: new Date().toISOString(), took: Math.round((Date.now() - t0) / 1000), seconds: done.seconds, loudness: done.loudness, heard: done.heard, log: done.log, model: done.model });
        } catch (e) {
          this.log(`could not make ${m.kind} for pi (${m.file}): ${e.message}`);
          await tell({ state: "failed", note: "failed on the Mac", error: String(e.message).slice(0, 300), ended: new Date().toISOString() });
        }
        // the music model is let go as soon as no more music waits
        const more = await fetch(`${house}/api/makes`, { signal: AbortSignal.timeout(5000) })
          .then((r) => r.json())
          .catch(() => []);
        if (m.kind === "music" && !more.some((x) => x.kind === "music" && x.id !== m.id)) await this.stopMusic();
      }
    } catch {
    } finally {
      this.busy = false;
    }
  }

  async musicUp() {
    try {
      return (await fetch(`http://127.0.0.1:${MUSIC_PORT}/health`, { signal: AbortSignal.timeout(2000) })).ok;
    } catch {
      return false;
    }
  }
  startMusic() {
    return new Promise((ok, fail) => {
      const child = spawn("/bin/bash", [MUSIC_SCRIPT, "start"], { env: { ...process.env, PATH, ACESTEP_DIR: MUSIC_DIR, ACESTEP_PORT: String(MUSIC_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
      let said = "";
      child.stdout.on("data", (d) => (said += d));
      child.stderr.on("data", (d) => (said += d));
      child.on("close", (code) => (code === 0 ? ok(said.trim()) : fail(new Error(`ACE-Step did not start: ${said.trim().split("\n").slice(-3).join(" ")}`))));
    });
  }
  async stopMusic() {
    if (!(await this.musicUp())) return;
    const { stdout } = await run("/bin/bash", [MUSIC_SCRIPT, "stop"], { env: { ...process.env, PATH, ACESTEP_PORT: String(MUSIC_PORT) } }).catch((e) => ({ stdout: e.message }));
    this.log(`ACE-Step: ${stdout.trim()} (no more music waiting)`);
  }

  async music(m, tell) {
    const dir = join(this.out, m.id);
    mkdirSync(dir, { recursive: true });
    if (!(await this.musicUp())) {
      await tell({ state: "making", note: "starting the music model on the Mac (about a minute)" });
      this.log(`ACE-Step: starting for ${m.file}`);
      this.log(`ACE-Step: ${await this.startMusic()}`);
    }
    await tell({ state: "making", note: `making ${m.seconds} s of music on the Mac: ${String(m.description).slice(0, 160)}` });
    // ACE-Step's own log while it works
    const stopFollowing = followLog(join(MUSIC_DIR, "server.log"), (lines) => m.say(lines.map((l) => `  ace-step │ ${l}`)));
    const body = {
      model: "acemusic/acestep-v1.5-turbo",
      messages: [{ role: "user", content: `<prompt>${m.description}</prompt>` }],
      audio_config: { duration: Math.round(m.seconds), format: "mp3", instrumental: true },
    };
    const r = await fetch(`http://127.0.0.1:${MUSIC_PORT}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(30 * 60000) }).finally(stopFollowing);
    if (!r.ok) throw new Error(`ACE-Step answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
    const j = await r.json();
    const url = j.choices?.[0]?.message?.audio?.[0]?.audio_url?.url;
    if (!url) throw new Error("ACE-Step gave no audio");
    const raw = join(dir, "raw.mp3");
    writeFileSync(raw, Buffer.from(url.split(",", 2)[1], "base64"));
    await tell({ state: "making", note: "levelling and measuring the music" });
    const file = join(dir, m.file);
    await run(FFMPEG, ["-y", "-loglevel", "error", "-i", raw, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", "-b:a", "192k", file]);
    rmSync(raw, { force: true });
    return { file, seconds: await lengthOf(file), loudness: await loudnessOf(file), log: join(MUSIC_DIR, "server.log"), model: MUSIC_MODEL };
  }

  async speech(m, tell) {
    const dir = join(this.out, m.id);
    mkdirSync(dir, { recursive: true });
    await this.voice.ensure();
    const parts = sentences(m.text);
    const stopFollowing = this.voice.logFile ? followLog(this.voice.logFile, (lines) => m.say(lines.map((l) => `  voice │ ${l}`))) : () => {};
    const chunks = [];
    let rate = 24000;
    for (let i = 0; i < parts.length; i++) {
      await tell({ state: "making", note: `reading sentence ${i + 1} of ${parts.length} on the Mac`, say: [`  “${parts[i].slice(0, 200)}”`] });
      let r = null;
      for (let tries = 0; tries < 3 && !r?.ok; tries++) {
        if (tries) await new Promise((x) => setTimeout(x, 5000)); // the voice may still be starting
        r = await fetch(`http://127.0.0.1:${this.voice.port}/speak`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: parts[i], ...(m.voice ? { voice: m.voice } : {}) }), signal: AbortSignal.timeout(5 * 60000) }).catch((e) => ({ ok: false, text: async () => e.message }));
      }
      if (!r.ok) throw new Error(`the voice could not read "${parts[i].slice(0, 40)}…": ${(await r.text()).slice(0, 200)}`);
      const p = pcmOf(Buffer.from(await r.arrayBuffer()));
      rate = p.rate;
      chunks.push(p.data);
      // a breath between sentences
      if (i < parts.length - 1) chunks.push(Buffer.alloc(Math.round(rate * 0.3) * 2));
    }
    stopFollowing();
    const file = join(dir, m.file);
    writeFileSync(file, wavOf(chunks, rate));
    await tell({ state: "making", note: "listening back to the narration" });
    const heard = await fetch(`http://127.0.0.1:${this.voice.port}/hear`, { method: "POST", headers: { "Content-Type": "audio/wav", "X-Glass-House-Source": `file:${m.file}` }, body: readFileSync(file), signal: AbortSignal.timeout(5 * 60000) })
      .then((r) => r.json())
      .then((j) => j.text || "")
      .catch(() => "");
    return { file, seconds: await lengthOf(file), loudness: await loudnessOf(file), heard, log: this.voice.logFile, model: `Qwen3-TTS 0.6B Base, voice ${m.voice || "lumen_warm"}, on the Mac`, size: statSync(file).size };
  }
}
