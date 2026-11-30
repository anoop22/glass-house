// Makes a reply into speech through the keeper (/voice/speak), keeps the audio file, and proves
// what it says by hearing it back (/voice/hear): nothing is played aloud.
//   node tools/voice-speak.mjs <out dir> "<reply as written, markdown and all>"
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { speakable, sentences } from "../page/voice-text.js";
import { wer } from "../test/voice-words.mjs";

const base = process.env.GLASS_HOUSE_VOICE_URL || "http://127.0.0.1:4872/voice";
const [out, reply] = process.argv.slice(2);
if (!reply) throw new Error('usage: voice-speak.mjs <out dir> "<reply>"');
mkdirSync(out, { recursive: true });
const said = speakable(reply);
let worst = 0;
for (const [i, line] of sentences(said).entries()) {
  const began = Date.now();
  const r = await fetch(`${base}/speak`, { method: "POST", body: JSON.stringify({ text: line }), headers: { "Content-Type": "application/json" } });
  if (!r.ok) throw new Error(`speak: ${r.status} ${await r.text()}`);
  const wav = Buffer.from(await r.arrayBuffer());
  const took = (Date.now() - began) / 1000;
  const file = join(out, `sentence-${i + 1}.wav`);
  writeFileSync(file, wav);
  const heard = (await (await fetch(`${base}/hear`, { method: "POST", body: wav, headers: { "X-Glass-House-Source": `file:${file}` } })).json()).text;
  const w = wer(line, heard);
  worst = Math.max(worst, w);
  const seconds = (wav.length - 44) / 2 / 24000;
  console.log(JSON.stringify({ file, seconds: Math.round(seconds * 100) / 100, took, line, heard, wer: Math.round(w * 1000) / 1000 }));
}
process.exitCode = worst <= 0.15 ? 0 : 1;
