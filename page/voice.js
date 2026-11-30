// Talking to it (DREAM 3): the mic records in the page and the words are heard by the voice on
// the Mac (/voice/hear, through the keeper); replies are spoken by /voice/speak when the speaker
// is on. Nothing here says "listening": the glow, the waveform and the crossed-out speaker do.
import { speakable, sentences } from "./voice-text.js";

const HEAR_RATE = 16000;
const PARTIAL_MS = 1200;
// The mic as he speaks (27 Nov): every quarter second the new sound goes to the Mac Studio's live
// transcription (Parakeet, through /voice/live), which answers with the words so far in about 0.15 s.
const LIVE_MS = 250;

// What tests read, and the proof they keep: how often the live mic was opened, which recorded
// files were fed instead, and what was spoken.
export const trace = { micOpened: 0, fed: [], heard: [], spoken: [] };

// 16-bit mono WAV at 16 kHz from float samples at any rate.
export function wav(chunks, rate) {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const length = Math.floor((total * HEAR_RATE) / rate);
  const out = new DataView(new ArrayBuffer(44 + length * 2));
  const put = (at, s) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
  put(0, "RIFF");
  out.setUint32(4, 36 + length * 2, true);
  put(8, "WAVEfmt ");
  out.setUint32(16, 16, true);
  out.setUint16(20, 1, true);
  out.setUint16(22, 1, true);
  out.setUint32(24, HEAR_RATE, true);
  out.setUint32(28, HEAR_RATE * 2, true);
  out.setUint16(32, 2, true);
  out.setUint16(34, 16, true);
  put(36, "data");
  out.setUint32(40, length * 2, true);
  // linear resampling over the joined chunks; plenty for speech
  const all = new Float32Array(total);
  let at = 0;
  for (const c of chunks) all.set(c, (at += c.length) - c.length);
  const step = rate / HEAR_RATE;
  for (let i = 0; i < length; i++) {
    const x = i * step;
    const j = Math.floor(x);
    const v = all[j] + ((all[Math.min(j + 1, total - 1)] ?? 0) - all[j]) * (x - j);
    out.setInt16(44 + i * 2, Math.max(-1, Math.min(1, v || 0)) * 32767, true);
  }
  return new Blob([out.buffer], { type: "audio/wav" });
}

async function hear(blob, source, final) {
  const r = await fetch("/voice/hear", { method: "POST", body: blob, headers: { "Content-Type": "audio/wav", "X-Glass-House-Source": source, "X-Glass-House-Final": final ? "1" : "0" } });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(body.error || `the voice answered ${r.status}`);
  return body.text || "";
}

// The mic's sound, a piece at a time, as 16 kHz 16-bit samples: what is left over from one piece (and
// where between two samples the next one falls) is carried into the next, so the pieces join seamlessly.
export class Resampler {
  constructor(rate) {
    this.step = rate / HEAR_RATE;
    this.pend = new Float32Array(0);
    this.pos = 0;
  }
  push(pieces) {
    const n = this.pend.length + pieces.reduce((k, p) => k + p.length, 0);
    const buf = new Float32Array(n);
    buf.set(this.pend);
    let at = this.pend.length;
    for (const p of pieces) (buf.set(p, at), (at += p.length));
    const out = new Int16Array(Math.max(0, Math.ceil((buf.length - 1 - this.pos) / this.step)));
    let x = this.pos;
    let k = 0;
    for (; x + 1 < buf.length && k < out.length; x += this.step, k++) {
      const j = Math.floor(x);
      const v = buf[j] + (buf[j + 1] - buf[j]) * (x - j);
      out[k] = Math.max(-1, Math.min(1, v || 0)) * 32767;
    }
    // the next sample may fall past this piece's end: keep its distance into the next one
    const keep = Math.min(Math.floor(x), buf.length);
    this.pend = buf.slice(keep);
    this.pos = x - keep;
    return out.subarray(0, k);
  }
}

// One recording: from tap on to tap off. Its source is the mic, or a recorded file when a test
// has put one in its place (useFile); everything after the source is the same path.
export class Recording {
  constructor({ onWords, onLevel }) {
    this.onWords = onWords;
    this.onLevel = onLevel;
    this.chunks = [];
    this.busy = false;
    this.done = false;
    // the live transcription: its session, the samples not yet sent, the words so far
    this.live = { id: Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, "0")).join(""), taken: 0, out: [], busy: null, broken: false, text: "" };
  }

  async start(file) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx = new Ctx();
    await this.ctx.resume();
    let src;
    if (file) {
      const audio = await (await fetch(file)).arrayBuffer();
      src = this.ctx.createBufferSource();
      src.buffer = await this.ctx.decodeAudioData(audio);
      this.source = `file:${decodeURIComponent(file.split("/").pop())}`;
      trace.fed.push(this.source);
    } else {
      audioSession("auto");
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      trace.micOpened++;
      src = this.ctx.createMediaStreamSource(this.stream);
      this.source = "mic";
    }
    this.began = performance.now();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 1024;
    // ScriptProcessor runs everywhere WebKit does; it must reach the destination to run, so it
    // goes through a silent gain: nothing recorded is ever played back.
    const tap = this.ctx.createScriptProcessor(4096, 1, 1);
    tap.onaudioprocess = (e) => !this.done && this.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
    const silent = this.ctx.createGain();
    silent.gain.value = 0;
    src.connect(this.analyser);
    src.connect(tap);
    tap.connect(silent);
    silent.connect(this.ctx.destination);
    if (file) src.start();
    this.resampler = new Resampler(this.ctx.sampleRate);
    this.ticks = 0;
    // live: a piece every quarter second; if the live transcription fails, the whole recording is
    // heard as before (every 1.2 s while speaking, and all of it at the end)
    this.timer = setInterval(() => {
      this.ticks++;
      if (!this.live.broken) this.sendLive(false);
      else if (this.ticks % Math.round(PARTIAL_MS / LIVE_MS) === 0) this.partial();
    }, LIVE_MS);
    this.draw();
  }

  // The sound recorded since the last piece, as 16 kHz samples, waiting to be sent.
  takeNew() {
    const fresh = this.chunks.slice(this.live.taken);
    this.live.taken = this.chunks.length;
    if (fresh.length) this.live.out.push(this.resampler.push(fresh));
  }

  // One piece to the live transcription at a time; what is recorded meanwhile goes with the next.
  sendLive(final) {
    if (this.live.busy && !final) return this.live.busy;
    const go = async () => {
      if (this.live.busy) await this.live.busy.catch(() => {});
      this.takeNew();
      const total = this.live.out.reduce((n, p) => n + p.length, 0);
      if (!total && !final) return;
      const body = new Int16Array(total);
      let at = 0;
      for (const p of this.live.out) (body.set(p, at), (at += p.length));
      this.live.out = [];
      const r = await fetch(`/voice/live?session=${this.live.id}${final ? "&final=1" : ""}`, {
        method: "POST",
        body: body.buffer,
        headers: { "Content-Type": "application/octet-stream", "X-Glass-House-Source": this.source },
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `the voice answered ${r.status}`);
      this.live.text = j.text ?? [j.committed, j.partial].filter(Boolean).join(" ");
      if (!this.done || final) this.onWords?.(this.live.text);
    };
    const p = go().catch(() => {
      this.live.broken = true;
    });
    this.live.busy = p.finally(() => {
      if (this.live.busy === q) this.live.busy = null;
    });
    const q = this.live.busy;
    return p;
  }

  seconds() {
    return this.began ? (performance.now() - this.began) / 1000 : 0;
  }

  draw() {
    if (this.done) return;
    const data = new Uint8Array(this.analyser.fftSize);
    this.analyser.getByteTimeDomainData(data);
    this.onLevel?.(data, this.seconds());
    this.frame = requestAnimationFrame(() => this.draw());
  }

  // The words so far, shown faintly while you speak. One at a time; a slow answer is skipped.
  async partial() {
    if (this.busy || this.done || !this.chunks.length) return;
    this.busy = true;
    try {
      const text = await hear(wav(this.chunks, this.ctx.sampleRate), this.source, false);
      if (!this.done) this.onWords?.(text);
    } catch {}
    this.busy = false;
  }

  // Tap off: the mic is let go at once. Live, the last piece goes with "final" and the words are back in
  // a moment; otherwise the whole recording is heard as one message.
  async stop() {
    this.done = true;
    clearInterval(this.timer);
    cancelAnimationFrame(this.frame);
    this.stream?.getTracks().forEach((t) => t.stop());
    let text = null;
    if (!this.live.broken) {
      await this.sendLive(true);
      if (!this.live.broken) text = this.live.text.trim();
    }
    const blob = wav(this.chunks, this.ctx.sampleRate);
    this.ctx.close();
    if (text == null) text = (await hear(blob, this.source, true)).trim();
    trace.heard.push({ source: this.source, seconds: Math.round(this.seconds() * 10) / 10, text });
    return text;
  }
}

// A WAV read as it arrives (28 Nov, Anoop: "build it", so a sentence starts in about 0.15 s instead
// of after all of it is made): the header gives the rate, then each piece of 16-bit samples comes
// back from push() as float samples, ready to play. The header's lengths are not trusted, since a
// streamed WAV's are placeholders; a whole WAV is read the same way. Anything but 16-bit PCM gives
// no samples, and the player decodes the whole file at the end instead.
export class WavReader {
  constructor() {
    this.head = new Uint8Array(0);
    this.started = false;
    this.pcm = false;
    this.rate = 0;
    this.channels = 1;
    this.parts = []; // every byte after the header, kept for the trace and the fallback
    this.left = new Uint8Array(0); // the end of a sample frame cut by a piece boundary
  }

  push(bytes) {
    if (!this.started) {
      this.head = join(this.head, bytes);
      bytes = this.header();
      if (!bytes) return new Float32Array(0);
    }
    if (!bytes.length) return new Float32Array(0);
    this.parts.push(bytes);
    if (!this.pcm) return new Float32Array(0);
    const all = join(this.left, bytes);
    const frame = 2 * this.channels;
    const usable = all.length - (all.length % frame);
    this.left = all.slice(usable);
    const view = new DataView(all.buffer, all.byteOffset, usable);
    const out = new Float32Array(usable / frame);
    for (let i = 0; i < out.length; i++) out[i] = view.getInt16(i * frame, true) / 32768; // the first channel
    return out;
  }

  // the audio after the header once it is all here (null until then)
  header() {
    const h = this.head;
    if (h.length < 12) return null;
    const tag = (at) => String.fromCharCode(...h.subarray(at, at + 4));
    if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("not a WAV");
    const view = new DataView(h.buffer, h.byteOffset, h.length);
    for (let at = 12; at + 8 <= h.length; ) {
      const size = view.getUint32(at + 4, true);
      if (tag(at) === "data") {
        this.started = true;
        this.head = null;
        return h.subarray(at + 8);
      }
      if (tag(at) === "fmt ") {
        if (at + 24 > h.length) return null;
        this.pcm = view.getUint16(at + 8, true) === 1 && view.getUint16(at + 22, true) === 16;
        this.channels = view.getUint16(at + 10, true) || 1;
        this.rate = view.getUint32(at + 12, true);
      }
      at += 8 + size + (size & 1);
    }
    return null;
  }

  // what was heard so far as a plain WAV with its real lengths (for the trace, and for decoding)
  wav() {
    const body = this.parts.reduce((all, p) => join(all, p), new Uint8Array(0));
    const out = new DataView(new ArrayBuffer(44 + body.length));
    const put = (at, s) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
    put(0, "RIFF");
    out.setUint32(4, 36 + body.length, true);
    put(8, "WAVEfmt ");
    out.setUint32(16, 16, true);
    out.setUint16(20, 1, true);
    out.setUint16(22, this.channels, true);
    out.setUint32(24, this.rate, true);
    out.setUint32(28, this.rate * 2 * this.channels, true);
    out.setUint16(32, 2 * this.channels, true);
    out.setUint16(34, 16, true);
    put(36, "data");
    out.setUint32(40, body.length, true);
    new Uint8Array(out.buffer).set(body, 44);
    return out.buffer;
  }
}

function join(a, b) {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

// With the speaker on, a reply sounds the way a player's does, not a ringtone's: heard with the iPhone
// on silent too (29 Nov: every sentence was made and played in time on his phone, and he heard
// nothing). WebKit's audio session API; the app's videos do the same (ios/GlassHouse/Viewer.swift).
// Back to "auto" when the reply ends, so the mic gets the session WebKit picks for it.
function audioSession(type) {
  try {
    if (navigator.audioSession && navigator.audioSession.type !== type) navigator.audioSession.type = type;
  } catch {}
}

// Scheduled this far ahead of now, so a piece never starts in the past and the next piece has
// time to arrive (they come about four times faster than they play).
const LEAD_S = 0.05;

// Replies spoken aloud, one sentence after another, each played while it is still being made;
// the next is asked for while one plays.
export class Speaker {
  constructor({ onSpeaking }) {
    this.onSpeaking = onSpeaking;
    this.queue = [];
    this.playing = null;
    this.round = 0;
  }

  // Called from a tap (the speaker button), so the page is allowed to play sound later.
  unlock() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.ctx ||= new Ctx();
    this.ctx.resume();
  }

  // The voice loads its model only when it is wanted and lets it go when idle; asking early keeps
  // that load off the first spoken word.
  warm() {
    fetch("/voice/warm", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ what: "talk" }) }).catch(() => {});
  }

  // A reply as it is being written (27 Nov: speaking waited for the whole reply, so the model's
  // writing time came before the first word). Each finished sentence is spoken while the rest is
  // still coming; the last piece waits for more text, or for `done`. Sentences already said are
  // counted, not said again: those before the last are the same however much more text follows
  // (voice-text.js groups them left to right).
  follow(markdown, done = false) {
    const lines = sentences(speakable(markdown));
    const ready = done ? lines : lines.slice(0, -1);
    const fresh = ready.slice(this.followed || 0);
    this.followed = done ? 0 : ready.length;
    if (fresh.length) this.enqueue(fresh);
  }

  // a new message starts its own count
  begin() {
    this.followed = 0;
  }

  say(markdown) {
    this.enqueue(sentences(speakable(markdown)));
  }

  enqueue(lines) {
    if (!lines.length) return;
    const round = this.round;
    for (const line of lines) this.queue.push({ line, sound: null, round, queuedAt: Date.now() });
    this.fetchAhead();
    if (!this.playing) this.next();
  }

  // Lines are asked for one at a time, in order, each once the one before is all made. Asked
  // together they raced for the one voice, and the first line was sometimes made last (2.75 s
  // before its first sound, measured 28 Nov). Each is made about four times faster than it plays,
  // so the next is ready long before it is wanted.
  fetchAhead() {
    let before = this.playing;
    for (const item of this.queue.slice(0, 2)) {
      if (!item.sound && before?.sound && !before.sound.ended) return;
      item.sound ||= this.ask(item.line);
      before = item;
    }
  }

  // A line's sound, filled as it arrives: the response is read at once (not when its turn comes), so
  // the voice is never held back by a reader that has not started. `sound.more` hears of each
  // new piece; `sound.first` settles with the first samples, or at the end if there are none.
  ask(line) {
    const sound = { reader: new WavReader(), pieces: [], ended: false, stop: new AbortController(), more: null };
    sound.first = new Promise((found) => (sound.found = found));
    const heard = () => {
      sound.found();
      sound.more?.();
    };
    // "talk": voice mode's own voice (VibeVoice on the Studio's gateway, voice/server.py), not the
    // narrator's; "stream": its pieces as they are made
    fetch("/voice/speak", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: line, for: "talk", stream: true }), signal: sound.stop.signal })
      .then(async (r) => {
        if (!r.ok) throw new Error(`speak ${r.status}`);
        const add = (bytes) => {
          const samples = sound.reader.push(bytes);
          if (samples.length) sound.pieces.push(samples), heard();
        };
        const parts = r.body?.getReader?.();
        if (!parts) return add(new Uint8Array(await r.arrayBuffer()));
        for (;;) {
          const { done, value } = await parts.read();
          if (done) return;
          add(value);
        }
      })
      .catch(() => {})
      .finally(() => {
        sound.ended = true;
        heard();
        this.fetchAhead(); // the next line's turn
      });
    return sound;
  }

  async next() {
    const item = this.queue.shift();
    if (!item) {
      this.playing = null;
      this.onSpeaking?.(false);
      audioSession("auto");
      return;
    }
    audioSession("playback");
    this.playing = item;
    this.onSpeaking?.(true);
    const sound = (item.sound ||= this.ask(item.line));
    this.fetchAhead();
    await sound.first;
    if (item.round !== this.round) return;
    this.unlock();
    const ctx = this.ctx;
    item.sources = [];
    let at = 0;
    let finished = false;
    let entry = null;
    const finish = () => {
      if (finished || item.round !== this.round) return;
      finished = true;
      if (entry) Object.assign(entry, { seconds: Math.round(at ? (at - entry.at) * 100 : 0) / 100, wav: sound.reader.wav() });
      this.next();
    };
    const play = (buffer) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      at = Math.max(at, ctx.currentTime + LEAD_S); // behind (a slow piece): a short gap, never a skip
      if (!entry) {
        entry = { line: item.line, seconds: 0, startedAt: Date.now() + Math.round((at - ctx.currentTime) * 1000), queuedAt: item.queuedAt, at, wav: null };
        trace.spoken.push(entry);
      }
      src.start(at);
      at += buffer.duration;
      item.sources.push(src);
      src.onended = () => sound.ended && !sound.pieces.length && src === item.sources.at(-1) && finish();
    };
    const drain = async () => {
      while (sound.pieces.length) {
        const samples = sound.pieces.shift();
        const buffer = ctx.createBuffer(1, samples.length, sound.reader.rate);
        buffer.getChannelData(0).set(samples);
        play(buffer);
      }
      if (!sound.ended) return;
      sound.more = null;
      if (!item.sources.length && sound.reader.parts.length && !sound.reader.pcm) {
        // not 16-bit PCM: decoded whole, the way every line was played before 28 Nov
        const buffer = await ctx.decodeAudioData(sound.reader.wav()).catch(() => null);
        if (buffer && item.round === this.round) return play(buffer);
      }
      if (!item.sources.length || ctx.currentTime >= at) finish(); // nothing came, or it has all played
    };
    sound.more = () => item.round === this.round && drain();
    drain();
  }

  // Off, Stop, or a new conversation: whatever is queued or playing ends now, and what is still
  // being made is let go (closing the request stops the voice making it).
  hush() {
    this.round++;
    for (const item of [this.playing, ...this.queue]) {
      item?.sound?.stop.abort();
      for (const src of item?.sources || []) {
        try {
          src.stop();
        } catch {}
      }
    }
    this.queue = [];
    this.followed = 0;
    this.playing = null;
    this.onSpeaking?.(false);
    audioSession("auto");
  }
}
