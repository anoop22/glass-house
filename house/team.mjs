// The team (Stage 16): one plain file per member in Team/ on its Desktop, like the watches. A
// member is an app (Claude Code, Codex, agy) on one model, or a house tool (music, narration) the
// Mac makes for it. Each file names the app, its model, what it is good at in Anoop's words, what
// it takes in and makes, and what it spends; the folder is the list, so adding a member is a new
// file. pi is given the folder before every run (house/pi-ext/team.ts) and plans with it; the app
// shows it read only, the way the watches show.
//
//   app: Codex
//   model: gpt-6.2-sol
//   good at: "Codex on 6.2 (Astra or Sol) is good for reviewing." (Anoop, 23 Nov)
//   takes in: text, code, images
//   makes: text, code, reviews
//   spends: his ChatGPT plan (limits, not a bill)
//   role: reviewer
//
//   Anything after the empty line is notes, for pi.
//
// The model line is the member's own: two members can be one app on two models (the research
// member is Claude Code on another model). Me/models.txt stays each app's model when pi hands work
// over without naming a member.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// what each app line means to the house: a harness hand_over runs, or a house tool
export const APPS = {
  "claude code": { harness: "claude-code", plan: "claude" },
  codex: { harness: "codex", plan: "chatgpt" },
  agy: { harness: "agy", plan: "google" },
  antigravity: { harness: "agy", plan: "google" },
  "make_music": { tool: "make_music", plan: "free" },
  music: { tool: "make_music", plan: "free" },
  narrate: { tool: "narrate", plan: "free" },
  narration: { tool: "narrate", plan: "free" },
};
const KEYS = { app: "app", model: "model", "good at": "goodAt", "takes in": "takesIn", makes: "makes", spends: "spends", role: "role" };
const list = (s) =>
  String(s || "")
    .split(/,\s*/)
    .map((x) => x.trim())
    .filter(Boolean);

// The members it starts with, in his words of 23 Nov where he gave them. agy's takes-in line
// holds only what was tested to work (TM-4, docs/evidence/stage-16/agy-media.md).
export const SEED = {
  "Claude Code.md": `app: Claude Code
model: claude-opus-5-5
good at: "Claude Code on Opus is great for general work." (Anoop, 23 Nov) Larger code changes across several files, writing, building a piece end to end (a Remotion or ffmpeg video, a script, a page).
takes in: text, code, images
makes: text, code, files
spends: his Claude plan (usage against his 5-hour and 7-day limits, not a bill)

Opus is the heaviest on his 7-day limit; for a small step name claude-sonnet-5-5 in the plan.
`,
  "Codex.md": `app: Codex
model: gpt-6.2-sol
good at: "Codex on 6.2 (Astra or Sol) is good for reviewing." (Anoop, 23 Nov) Focused code changes, fixing a failing test, and a second opinion on a finished piece.
takes in: text, code, images
makes: text, code, reviews
spends: his ChatGPT plan (usage against its 5-hour and weekly limits, not a bill)
role: reviewer

The default reviewer: a finished piece goes to Codex before it reaches Anoop. gpt-6.2-astra for complex work.
`,
  "agy.md": `app: agy
model: gemini-4-neon-medium
good at: "agy is best at videos and visual work, because it takes video, image and audio in natively." (Anoop, 23 Nov) Making pictures (ask for generate_image by name), and looking at or listening to finished pieces: it reads a picture, a video or an audio file with its own file reader.
takes in: text, code, images, video, audio
makes: text, code, images
spends: his Google plan (no limits reported, not a bill)

What it takes in is what was tested to work headless in its computer on 24 Nov (a PNG, an MP4 with two scenes, an MP3 and a WAV, each read right with its read_file tool alone; a 1200x896 picture made). Give it the file's path in the task. Google refuses pi's own prompt through agy, so it is a member, never your model.
`,
  "Research.md": `app: Claude Code
model: claude-sonnet-5-5
good at: Finding things out on the open web with its own web search and fetch, the research member of deep research (Me/how-to/deep-research).
takes in: text
makes: text, notes with links
spends: his Claude plan (usage against his limits, not a bill)
role: research
`,
  "Music.md": `app: make_music
model: ACE-Step 1.5 turbo, on the Mac
good at: Background music made locally (an mp3 of the length asked): a bed under a voice, a jingle, a score. Describe the instruments, energy and mood, and what to leave out; ask for the full length needed.
takes in: text
makes: audio
spends: free, local on the Mac (about 1 to 2 minutes for a minute of music)
`,
  "Narration.md": `app: narrate
model: Qwen3-TTS 0.6B Base, cloning the house's own voice (lumen_warm), on the Mac
good at: Reading a script aloud in the voice the chat speaks with (a wav), and hearing it back so you can check the words.
takes in: text
makes: audio
spends: free, local on the Mac (about as long as the speech)
`,
};

// Put the starting members in once; a file he removed is not put back while any member is there.
export function seedTeam(dir) {
  mkdirSync(dir, { recursive: true });
  const have = readdirSync(dir).filter((n) => n.endsWith(".md") && !n.startsWith("."));
  if (have.length) return [];
  const made = [];
  for (const [name, text] of Object.entries(SEED)) {
    writeFileSync(join(dir, name), text);
    made.push(name);
  }
  return made;
}

export function parseMember(file, text) {
  const name = file.replace(/\.md$/, "");
  const m = { file, name, notes: "", problems: [] };
  const [head, ...rest] = String(text).replace(/\r/g, "").split(/\n\s*\n/);
  for (const line of head.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const i = line.indexOf(":");
    const key = i > 0 ? KEYS[line.slice(0, i).trim().toLowerCase()] : null;
    if (!key) {
      m.problems.push(`"${line.trim().slice(0, 60)}" is not one of: ${Object.keys(KEYS).join(", ")}`);
      continue;
    }
    m[key] = line.slice(i + 1).trim();
  }
  m.notes = rest.join("\n\n").trim();
  m.takesIn = list(m.takesIn);
  m.makes = list(m.makes);
  const app = APPS[String(m.app || "").toLowerCase()];
  if (!m.app) m.problems.push("no app line");
  else if (!app) m.problems.push(`app "${m.app}" is not one the house can run (${Object.keys(APPS).join(", ")})`);
  Object.assign(m, app || {});
  return m;
}

export function readTeam(dir) {
  if (!dir || !existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".md") && !n.startsWith("."))
    .sort()
    .map((n) => parseMember(n, readFileSync(join(dir, n), "utf8")));
}

// A member by its name (the file's name without .md), any case.
export function memberNamed(dir, name) {
  const want = String(name || "").trim().toLowerCase().replace(/\.md$/, "");
  return readTeam(dir).find((m) => m.name.toLowerCase() === want) || null;
}

// What pi is given before every run: the folder as it is, one file each, so an edit shows next run.
export function teamContext(dir) {
  const team = readTeam(dir);
  if (!team.length) return null;
  const lines = team.map((m) => `## ${m.name} (Team/${m.file})\n${readFileSync(join(dir, m.file), "utf8").trim()}${m.problems.length ? `\n(The house could not use: ${m.problems.join("; ")})` : ""}`);
  return `# Your team\n\nThe members you can give work to, one file each in Team/ on your Desktop (Anoop's; a new file is a new member). An app member runs with hand_over (member: its name); Music and Narration are your make_music and narrate tools, made on the Mac. When a request needs more than one member, plan first with the plan tool and wait for his go (Me/how-to/team-work).\n\n${lines.join("\n\n")}\n`;
}

// The app's rows: each member with its runs from the wallet (how often it was used, when last).
export function teamRows(dir, wallet) {
  const runs = [];
  for (const f of ["specialist-runs.jsonl", "tool-runs.jsonl"]) {
    try {
      for (const line of readFileSync(join(wallet, f), "utf8").split("\n"))
        if (line.trim())
          try {
            runs.push(JSON.parse(line));
          } catch {}
    } catch {}
  }
  return readTeam(dir).map((m) => {
    const mine = runs.filter((r) => (r.member ? r.member.toLowerCase() === m.name.toLowerCase() : false));
    return { ...m, runs: mine.length, lastUsed: mine.map((r) => r.ended || r.at).sort().at(-1) || null };
  });
}
