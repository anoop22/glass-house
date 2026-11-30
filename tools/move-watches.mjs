// Stage 14, once: move the watches out of Me/check-ins.md into Watches/, one file per account, with
// Anoop's notes carried over word for word. Runs inside its computer:
//   node tools/move-watches.mjs ~/Desktop/Me/check-ins.md ~/Desktop/Watches [--dry]
// It stops, changing nothing, if Watches/ already has files or the check-ins file isn't as expected.
// The old check-ins file is kept beside itself as check-ins.md.before-watches.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { watchText } from "../house/watches.mjs";

const [file, dir, dry] = process.argv.slice(2);
if (!file || !dir) throw new Error("usage: move-watches.mjs <check-ins.md> <Watches dir> [--dry]");
if (existsSync(dir) && readdirSync(dir).some((n) => n.endsWith(".md"))) throw new Error(`${dir} has watch files already; nothing moved`);
const text = readFileSync(file, "utf8");
const lines = text.split("\n");

// the watches part: from its heading to the last site line
const start = lines.findIndex((l) => l.startsWith("# The watches: how often it looks"));
const end = lines.findIndex((l) => /^reddit:\s*read only/.test(l));
if (start < 0 || end < start) throw new Error("the check-ins file doesn't have the watches part it had on 23 Nov; nothing moved");
const part = lines.slice(start, end + 1);

// his notes, by the paragraph they start: a run of # lines up to the next empty # line
const note = (first) => {
  const i = part.findIndex((l) => l.startsWith(first));
  if (i < 0) throw new Error(`no note starting "${first}"`);
  const out = [];
  for (let j = i; j < part.length && /^#/.test(part[j]) && part[j].trim() !== "#"; j++) {
    if (j > i && /^# (Gmail|X and Reddit|My accounts):?/.test(part[j])) break;
    out.push(part[j].replace(/^# ?/, ""));
  }
  return out.join("\n");
};
const said = note('# What I said on 23 Nov: "I want to add');
const gmail = note("# Gmail: important means");
const xr = note("# X and Reddit:");
// his words on read only, as they were; the last sentence was about the old file's site lines, so it
// now points at this file's "use:" line
const readOnly = note("# My accounts are read only.").replace('Change "read only" to\n"ask me" on a line below to let it ask me first instead.', 'Change "use: read only" at the\ntop of this file to "use: ask me" to let it ask me first instead.');

const rate = (name) => {
  const l = part.find((x) => x.startsWith(`watch ${name}:`));
  const m = l?.match(/every (\d+) (minutes|hours), (\d{1,2}:\d\d)-(\d{1,2}:\d\d)/);
  if (!m) throw new Error(`no watch line for ${name}`);
  return { every: Number(m[1]) * (m[2] === "hours" ? 60 : 1), from: m[3], to: m[4] };
};
const files = {
  "Gmail.md": { name: "Gmail", url: "https://mail.google.com/mail/u/0/#inbox", ...rate("gmail"), notes: [gmail, said, readOnly].join("\n\n") },
  "X.md": { name: "X", url: "https://x.com/home", ...rate("x"), notes: [xr, said, readOnly].join("\n\n") },
  "Reddit.md": { name: "Reddit", url: "https://www.reddit.com/", ...rate("reddit"), notes: [xr, said, readOnly].join("\n\n") },
};
const after = [
  ...lines.slice(0, start),
  "# The watches (Gmail, X, Reddit and any other account) moved to Watches/ on the Desktop on",
  "# 23 Nov, one file per account: how often it looks, between which hours, when it tells me, read",
  "# only, and my notes on what to look for (carried over word for word). Add a file to add a watch;",
  "# delete one to remove it. The app's Watches shows and changes the same files.",
  ...lines.slice(end + 1),
].join("\n");

for (const [n, w] of Object.entries(files)) {
  const t = watchText({ ...w, now: true, digest: null, use: "read only", on: true });
  if (dry) console.log(`--- Watches/${n}\n${t}`);
  else {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, n), t);
  }
}
if (dry) console.log(`--- check-ins.md after\n${after}`);
else {
  copyFileSync(file, file + ".before-watches");
  writeFileSync(file, after);
  console.log(`moved ${Object.keys(files).join(", ")} to ${dir}; the old file is ${file}.before-watches`);
}
