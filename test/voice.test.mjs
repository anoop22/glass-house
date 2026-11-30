import { existsSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { speakable, sentences } from "../page/voice-text.js";
import { wav } from "../page/voice.js";
import { wer } from "./voice-words.mjs";

test("a reply is spoken as words, not markdown; code is left out", () => {
  const md = "Done — **Safari** is open on `text.npr.org`.\n\n```sh\nls -la\n```\n- one thing\n- [a link](https://x.y) here\n# Heading";
  assert.equal(speakable(md), "Done — Safari is open on text.npr.org. one thing. a link here. Heading.");
});

test("sentences break at a stop before a space, not inside a domain or number", () => {
  assert.deepEqual(sentences("Open text.npr.org now, it has 2.5 stories today. Then tell me the headline please.", 10), [
    "Open text.npr.org now, it has 2.5 stories today.",
    "Then tell me the headline please.",
  ]);
  assert.deepEqual(sentences("Yes. No. Maybe later today."), ["Yes. No. Maybe later today."]);
});

test("the mic's samples become a 16 kHz 16-bit WAV", async () => {
  const second = new Float32Array(48000).map((_, i) => Math.sin(i / 10) * 0.5);
  const bytes = Buffer.from(await wav([second.subarray(0, 24000), second.subarray(24000)], 48000).arrayBuffer());
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.readUInt32LE(24), 16000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.readUInt32LE(40), 32000);
});

test("words compared without counting contractions, numerals or spelling", () => {
  assert.equal(wer("I have forty colour samples", "I've 40 color samples"), 0);
  assert.equal(wer("one two three four", "one two four"), 0.25);
});

test("every test clip is a recorded file with its words beside it", { skip: !existsSync(new URL("./voice/", import.meta.url)) && "the recorded voice clips are not in the public copy" }, () => {
  for (const name of ["ask", "ask-2", "butler", "dog"]) {
    const clip = readFileSync(new URL(`./voice/${name}.wav`, import.meta.url));
    assert.equal(clip.toString("ascii", 0, 4), "RIFF");
    assert.ok(readFileSync(new URL(`./voice/${name}.txt`, import.meta.url), "utf8").trim().length > 10);
  }
});

// Spoken as it is written (27 Nov): fed in pieces, a reply is spoken sentence by sentence, each
// once, in order, and the same sentences as speaking it whole at the end.
test("a reply followed as it streams speaks each sentence once, before the reply ends", async () => {
  const { Speaker } = await import("../page/voice.js");
  const replies = [
    "I checked your inbox. There are **two** new emails:\n\n- One from Prachi about your onboarding at Amex GBT\n- One from [HDFC](https://hdfc.example/x) about the transfer\n\nNeither needs a reply today. Want me to draft one anyway?",
    "Done — Safari is open on `text.npr.org`.\n\n```sh\nls -la\n```\nThe top story is about the weather. It says rain is coming tonight, so take an umbrella.",
    "Yes.",
  ];
  for (const full of replies) {
    for (const seed of [1, 7, 23]) {
      const said = [];
      const s = new Speaker({});
      s.enqueue = (lines) => said.push(...lines);
      s.begin();
      let text = "";
      let before = null; // how many sentences were already spoken when the last piece arrived
      for (let i = 0, n = seed; i < full.length; i += n, n = ((n * 31 + 7) % 13) + 1) {
        text = full.slice(0, i + n);
        if (text.length >= full.length) before = said.length;
        s.follow(text, false);
      }
      s.follow(full, true);
      assert.deepEqual(said, sentences(speakable(full)), `reply ${replies.indexOf(full)}, pieces ${seed}`);
      if (sentences(speakable(full)).length > 1) assert.ok(before > 0, "the first sentence was spoken before the end");
    }
  }
});

// The mic streamed live (27 Nov): pieces of any size, resampled one after another, give the same 16 kHz
// samples as the whole recording resampled at once, so the live transcription hears no seams.
test("the mic resampled piece by piece matches the whole recording resampled at once", async () => {
  const { Resampler } = await import("../page/voice.js");
  for (const rate of [48000, 44100]) {
    const all = Float32Array.from({ length: rate * 2 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / rate));
    const whole = new Resampler(rate).push([all]);
    const r = new Resampler(rate);
    const parts = [];
    for (let at = 0, n = 777; at < all.length; at += n, n = ((n * 37) % 4093) + 300) parts.push(r.push([all.subarray(at, at + n)]));
    const joined = new Int16Array(parts.reduce((k, p) => k + p.length, 0));
    let at = 0;
    for (const p of parts) (joined.set(p, at), (at += p.length));
    assert.ok(Math.abs(joined.length - whole.length) <= 1, `${rate}: ${joined.length} vs ${whole.length}`);
    let worst = 0;
    for (let i = 0; i < Math.min(joined.length, whole.length); i++) worst = Math.max(worst, Math.abs(joined[i] - whole[i]));
    assert.ok(worst <= 2, `${rate}: samples differ by ${worst}`);
    assert.ok(Math.abs(whole.length - 32000) <= 1, "two seconds at 16 kHz");
  }
});

// Spoken as it is made (28 Nov): a WAV that arrives in pieces cut anywhere, inside the header or a
// sample, gives the same samples as the whole file read at once, whether its lengths are real or
// a stream's placeholders, and with other chunks (ffmpeg's LIST) before the audio.
function testWav({ samples, rate = 24000, placeholder = false, list = false }) {
  const extra = list ? Buffer.concat([Buffer.from("LIST"), Buffer.from([6, 0, 0, 0]), Buffer.from("INFOab")]) : Buffer.alloc(0);
  const pcm = Buffer.alloc(samples.length * 2);
  samples.forEach((s, i) => pcm.writeInt16LE(Math.round(s * 32767), i * 2));
  const fmt = Buffer.alloc(24);
  fmt.write("fmt ", 0);
  fmt.writeUInt32LE(16, 4);
  fmt.writeUInt16LE(1, 8);
  fmt.writeUInt16LE(1, 10);
  fmt.writeUInt32LE(rate, 12);
  fmt.writeUInt32LE(rate * 2, 16);
  fmt.writeUInt16LE(2, 20);
  fmt.writeUInt16LE(16, 22);
  const head = Buffer.alloc(12);
  head.write("RIFF", 0);
  head.writeUInt32LE(placeholder ? 0xffffffff : 4 + fmt.length + extra.length + 8 + pcm.length, 4);
  head.write("WAVE", 8);
  const data = Buffer.alloc(8);
  data.write("data", 0);
  data.writeUInt32LE(placeholder ? 0xffffffff : pcm.length, 4);
  return new Uint8Array(Buffer.concat([head, fmt, extra, data, pcm]));
}

test("a WAV read in pieces cut anywhere gives the same samples as read whole", async () => {
  const { WavReader } = await import("../page/voice.js");
  const samples = Float32Array.from({ length: 2400 }, (_, i) => 0.6 * Math.sin(i / 7));
  for (const kind of [{}, { placeholder: true }, { list: true, placeholder: true }]) {
    const file = testWav({ samples, ...kind });
    const whole = new WavReader().push(file);
    assert.equal(whole.length, samples.length);
    for (const seed of [1, 3, 17, 101]) {
      const r = new WavReader();
      const got = [];
      for (let i = 0, n = seed; i < file.length; i += n, n = ((n * 31 + 7) % 97) + 1) got.push(...r.push(file.subarray(i, i + n)));
      assert.deepEqual(Float32Array.from(got), whole, `${JSON.stringify(kind)}, pieces ${seed}`);
      assert.equal(r.rate, 24000);
      const back = Buffer.from(r.wav());
      assert.equal(back.readUInt32LE(40), samples.length * 2, "the kept WAV has its real length");
      assert.deepEqual(new WavReader().push(new Uint8Array(back)), whole);
    }
  }
  const float = testWav({ samples });
  float[20] = 3; // format 3: float, not 16-bit PCM
  const r = new WavReader();
  assert.equal(r.push(float).length, 0, "not 16-bit PCM: no samples (decoded whole at the end instead)");
  assert.equal(r.pcm, false);
});

// The player against a fake clock: pieces of one line play back to back with no gap, lines are asked
// for one after another in order, the next line starts where the first ends, the trace keeps each
// line's whole WAV, and hush stops both the sound and the request that was still making it.
test("a streamed line plays piece after piece with no gap, then the next line, and hush stops it", async () => {
  const sources = [];
  const ctx = {
    currentTime: 0,
    resume() {},
    createBuffer: (channels, n, rate) => ({ duration: n / rate, data: new Float32Array(n), getChannelData() { return this.data; } }),
    createBufferSource: () => {
      const s = { connect() {}, start(t) { s.t = t; sources.push(s); }, stop() { s.stopped = true; } };
      return s;
    },
    destination: {},
  };
  const advance = (t) => {
    ctx.currentTime = t;
    for (const s of sources) if (!s.done && !s.stopped && s.t + s.buffer.duration <= t + 1e-9) (s.done = true), s.onended?.();
  };
  const streams = [];
  const aborted = [];
  globalThis.window = { AudioContext: function () { return ctx; } };
  globalThis.fetch = async (url, opts) => {
    let feed;
    const body = new ReadableStream({ start: (c) => (feed = c) });
    opts.signal.addEventListener("abort", () => aborted.push(JSON.parse(opts.body).text));
    streams.push({ line: JSON.parse(opts.body), feed });
    return new Response(body, { status: 200 });
  };
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const { Speaker, trace } = await import("../page/voice.js");
  trace.spoken.length = 0;
  const samples = Float32Array.from({ length: 9600 }, (_, i) => 0.3 * Math.sin(i / 5)); // 0.4 s at 24 kHz
  const file = testWav({ samples, placeholder: true });
  const head = 44;
  const piece = (k) => file.subarray(head + k * 6400, head + (k + 1) * 6400); // three pieces of 0.133 s

  const spoken = [];
  const s = new Speaker({ onSpeaking: (on) => spoken.push(on) });
  s.enqueue(["First line.", "Second line."]);
  await tick();
  assert.equal(streams.length, 1, "one line asked for at a time, the first first");
  assert.equal(streams[0].line.stream, true);
  streams[0].feed.enqueue(file.subarray(0, head + 101)); // the header and a piece cut inside a sample
  await tick();
  assert.equal(sources.length, 1, "the first piece plays before the line is finished");
  streams[0].feed.enqueue(file.subarray(head + 101, head + 6400));
  await tick();
  streams[0].feed.enqueue(piece(1));
  streams[0].feed.enqueue(piece(2));
  assert.equal(streams.length, 1, "the second waits until the first is all made");
  streams[0].feed.close();
  await tick();
  assert.equal(streams.length, 2, "then the second is asked for, while the first still plays");
  streams[1].feed.enqueue(file.subarray(0, head));
  streams[1].feed.enqueue(piece(0));
  streams[1].feed.close();
  await tick();
  const first = sources.slice();
  const end = (x) => x.t + x.buffer.duration;
  for (let k = 1; k < first.length; k++) assert.ok(Math.abs(first[k].t - end(first[k - 1])) < 1e-9, "no gap between pieces");
  assert.ok(Math.abs(end(first.at(-1)) - first[0].t - 0.4) < 1e-9, "all 0.4 s of the line, each sample once");
  advance(end(first.at(-1)));
  await tick();
  assert.equal(sources.length, first.length + 1, "the second line follows");
  assert.ok(sources.at(-1).t >= end(first.at(-1)) - 1e-9);
  advance(end(sources.at(-1)));
  await tick();
  assert.deepEqual(trace.spoken.map((e) => e.line), ["First line.", "Second line."]);
  assert.equal(Buffer.from(trace.spoken[0].wav).readUInt32LE(40), 9600 * 2, "the trace keeps the whole first line");
  assert.equal(spoken.at(-1), false, "done speaking");

  s.enqueue(["Third line, cut short.", "Fourth line, never heard."]);
  await tick();
  streams[2].feed.enqueue(file.subarray(0, head + 6400));
  await tick();
  s.hush();
  await tick();
  assert.ok(sources.at(-1).stopped, "the sound stops");
  assert.deepEqual(aborted, ["Third line, cut short."], "and the request still making it is let go");
  assert.equal(streams.length, 3, "the line after it was never asked for");
  delete globalThis.window;
  delete globalThis.fetch;
});
