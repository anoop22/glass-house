// Sends recorded clips (a .wav with its .txt beside it) to the voice's hear endpoint through
// the keeper, and prints what was said, what was heard and the share of words wrong.
//   node tools/voice-hear.mjs [clip.wav ...]       (default: every clip in test/voice/)
//   GLASS_HOUSE_VOICE_URL=http://127.0.0.1:4872/voice   (the Mac app's path; the default)
import { readFileSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { wer } from "../test/voice-words.mjs";

const base = process.env.GLASS_HOUSE_VOICE_URL || "http://127.0.0.1:4872/voice";
const dir = new URL("../test/voice/", import.meta.url).pathname;
const clips = process.argv.slice(2).length ? process.argv.slice(2) : readdirSync(dir).filter((f) => f.endsWith(".wav")).map((f) => join(dir, f));
let worst = 0;
for (const clip of clips) {
  const said = readFileSync(clip.replace(/\.wav$/, ".txt"), "utf8").trim();
  const r = await fetch(`${base}/hear`, { method: "POST", body: readFileSync(clip), headers: { "X-Glass-House-Source": `file:${basename(clip)}`, "X-Glass-House-Final": "1" } });
  const { text, seconds, took, error } = await r.json();
  if (error) throw new Error(`${basename(clip)}: ${error}`);
  const w = wer(said, text);
  worst = Math.max(worst, w);
  console.log(JSON.stringify({ clip: basename(clip), seconds, took, said, heard: text, wer: Math.round(w * 1000) / 1000 }));
}
process.exitCode = worst <= 0.15 ? 0 : 1;
