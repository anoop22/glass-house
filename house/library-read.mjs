// Reading his Library (Stage 20, SL-3): each link read once, on its screen. The page opens in its
// Safari (where it is signed in to X, Reddit and YouTube), the words on the screen are read through
// the screen helper's accessibility tree, and the whole post or transcript is fetched beside it
// (an X post's full text from fxtwitter's public API, a YouTube video's captions from its own
// player data, any other page's text). A small model then writes "What it is" in plain words, and
// the file is indexed for meaning-based search. A "Reading his Library" Terminal in the work column
// shows every step. Reading waits while pi or a watch is using the screen, and stops for a run.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { arrange, closeWindow, helper, openWindow, shq, visible, WORKWIN } from "./workwin.mjs";
import { consoleLine } from "./console.mjs";
import { oneShot, jsonIn } from "./oneshot.mjs";
import { chosen } from "./models-file.mjs";

const DEBUG = !!process.env.GLASS_HOUSE_DEBUG;
const debug = (...a) => DEBUG && console.log("[library-read]", ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUIET_MS = 12000;
const PAGE_MS = 7000; // the page stays up this long before its words are read, and can be seen
const time = () => new Date().toTimeString().slice(0, 8);

// ---------------------------------------------------------------- what a page says, beside the screen

export const statusId = (url) => /\/status(?:es)?\/(\d+)/.exec(url)?.[1] || null;
export const videoId = (url) => {
  try {
    const u = new URL(url);
    if (u.hostname.endsWith("youtube.com")) return u.searchParams.get("v") || (/\/(shorts|live|embed)\/([\w-]{6,})/.exec(u.pathname) || [])[2] || null;
    if (u.hostname === "youtu.be") return u.pathname.slice(1) || null;
  } catch {}
  return null;
};

// An X post as text: the post, its article's title and start, the quoted post, what its pictures
// and video are, and where its links go.
export function postText(t) {
  if (!t) return "";
  const out = [`${t.author?.name || ""} (@${t.author?.screen_name || ""}), ${t.created_at || ""}`, t.text || ""];
  if (t.article) out.push(`Article: ${t.article.title || ""}\n${t.article.preview_text || ""}${(t.article.content?.blocks || []).map((b) => b.text).filter(Boolean).join("\n").slice(0, 6000)}`);
  if (t.quote) out.push(`Quoting @${t.quote.author?.screen_name}: ${t.quote.text}`);
  const media = t.media?.all || [];
  if (media.length) out.push(`Media: ${media.map((m) => `${m.type}${m.altText ? ` (${m.altText})` : ""}${m.duration ? ` ${Math.round(m.duration)} s` : ""}`).join(", ")}`);
  const links = (t.raw_text?.facets || []).filter((f) => f.type === "url").map((f) => f.replacement);
  if (links.length) out.push(`Links: ${links.join(" ")}`);
  if (t.likes != null) out.push(`${t.likes} likes, ${t.reposts ?? 0} reposts, ${t.views ?? "?"} views`);
  return out.filter(Boolean).join("\n\n");
}

const fetchText = async (url, opts = {}) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "follow", ...opts });
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).hostname}`);
  return r.text();
};

export function htmlText(html) {
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1]?.trim() || "";
  const desc = /<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]+content=["']([^"']*)/i.exec(html)?.[1] || "";
  const body = html
    .replace(/<(script|style|noscript|svg|nav|footer|header)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
  return { title: decode(title), description: decode(desc), text: body.slice(0, 12000) };
}
const decode = (s) => String(s).replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");

// Captions as lines that each start with their time ("[12:34] ..."), a new line about every 30 s,
// so the description can point at the moment an idea is said and he can jump straight there.
export const clock = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}` : `${m}:${String(r).padStart(2, "0")}`;
};
export const seconds = (at) => String(at).split(":").reduce((a, x) => a * 60 + Number(x || 0), 0);
export function timedTranscript(events, everySec = 30) {
  const lines = [];
  let cur = null;
  for (const e of events) {
    if (!e.segs) continue;
    const t = (e.tStartMs || 0) / 1000;
    const text = e.segs.map((x) => x.utf8).join("").replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!cur || t - cur.t >= everySec) {
      cur = { t, words: [] };
      lines.push(cur);
    }
    cur.words.push(text);
  }
  return lines.map((l) => `[${clock(l.t)}] ${l.words.join(" ")}`).join("\n");
}

// A YouTube video's captions (English first, made-up ones last), from the player data its own
// page uses. Returns { title, channel, seconds, transcript } or null.
export async function youtubeTranscript(id) {
  const r = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, hl: "en" } }, videoId: id }),
    signal: AbortSignal.timeout(15000),
  });
  const p = await r.json();
  const d = p.videoDetails || {};
  const tracks = p.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  const pick = tracks.find((t) => /^en/.test(t.languageCode) && t.kind !== "asr") || tracks.find((t) => /^en/.test(t.languageCode)) || tracks[0];
  let transcript = "";
  if (pick?.baseUrl) {
    const xml = await fetchText(pick.baseUrl.replace(/&fmt=[^&]+/, "") + "&fmt=json3").catch(() => "");
    try {
      transcript = timedTranscript(JSON.parse(xml).events || []);
    } catch {
      transcript = htmlText(xml).text;
    }
  }
  if (!d.title && !transcript) return null;
  return { title: d.title || "", channel: d.author || "", seconds: Number(d.lengthSeconds || 0), description: (d.shortDescription || "").slice(0, 3000), transcript: transcript.slice(0, 150000), captions: pick ? `${pick.languageCode}${pick.kind === "asr" ? " (made by YouTube)" : ""}` : null };
}

// A long transcript in a short space: its start, middle and end, so ideas from the whole video are
// seen, not only its opening.
export function spread(text, max) {
  if (text.length <= max) return text;
  const part = Math.floor(max / 3);
  const mid = Math.floor(text.length / 2 - part / 2);
  return `${text.slice(0, part)}\n…\n${text.slice(mid, mid + part)}\n…\n${text.slice(-part)}`;
}

// ---------------------------------------------------------------- the reader

export class LibraryReader {
  constructor({ cfg, library, embed = null, embedModel = "", busy = () => false, log = () => {} }) {
    Object.assign(this, { cfg, library, embed, embedModel, busy, log });
    this.going = false;
    this.wanted = false;
    this.done = 0;
    this.now = null;
    this.dir = join(WORKWIN, "library-read");
    this.file = join(this.dir, "log.txt");
  }

  state() {
    return { going: this.going, now: this.now, readThisRound: this.done, ...this.library.counts() };
  }

  line(text) {
    consoleLine(`library: ${text}`);
    if (!visible()) return;
    try {
      mkdirSync(this.dir, { recursive: true });
      appendFileSync(this.file, `\x1b[2m${time()}\x1b[0m ${String(text).replace(/[\r\n]+/g, " ").slice(0, 600)}\n`);
    } catch {}
  }

  // One window per round of reading, with its own id: a round that starts while the last one's
  // window is still closing must not take that window over (24 Nov: Terminal was left asking
  // whether to end the old window's tail).
  window() {
    if (!visible() || this.windowOpen) return;
    mkdirSync(this.dir, { recursive: true });
    if (!existsSync(this.file)) appendFileSync(this.file, "\x1b[1mReading his Library\x1b[0m: each link once, on this screen\n");
    this.windowId = `library-read-${Date.now().toString(36)}`;
    openWindow({ id: this.windowId, title: "Reading his Library", kind: "run", body: `tail -n 20 -F ${shq(this.file)}` });
    this.windowOpen = true;
  }

  // Start (or keep) reading what is not read yet. Returns at once.
  start() {
    this.wanted = true;
    if (!this.going) this.loop().catch((e) => this.log(`library reading stopped: ${e.message}`));
    return this.state();
  }

  async loop() {
    this.going = true;
    this.done = 0;
    try {
      for (;;) {
        const todo = this.library.unread();
        if (!todo.length || !this.wanted) break;
        if (this.busy()) {
          // a chat run or research has the house: read again once it is done
          await sleep(15000);
          continue;
        }
        if (visible()) {
          const idle = await helper({ cmd: "idle" });
          if (idle.ok && idle.idleMs < QUIET_MS) {
            await sleep(QUIET_MS - idle.idleMs + 500);
            continue;
          }
        }
        this.window();
        const l = todo[0];
        this.now = { title: l.title || l.site, address: l.address, left: todo.length };
        await this.readOne(l, todo.length).catch((e) => {
          this.line(`could not read ${l.address}: ${e.message}`);
          l.read = `failed ${new Date().toISOString().slice(0, 16).replace("T", " ")} (${e.message.slice(0, 80)})`;
          this.library.write(l);
        });
        this.done++;
      }
      if (this.embed) {
        const n = await this.library.index(this.embed, this.embedModel).catch((e) => (this.line(`index failed: ${e.message}`), 0));
        if (n) this.line(`search index brought up to date (${n} links)`);
      }
      const c = this.library.counts();
      this.line(`done: ${c.read} of ${c.links} links read`);
    } finally {
      this.going = false;
      this.now = null;
      if (this.windowOpen) {
        closeWindow(this.windowId, { afterMs: 8000 });
        this.windowOpen = false;
      }
    }
  }

  async readOne(l, left) {
    const t0 = Date.now();
    this.line(`\x1b[1m${l.title || l.site}\x1b[0m (${left} to go) ${l.address}`);
    const got = { screen: "", fetched: "", transcript: "", how: [] };
    // 1. on its screen: the page in Safari, its words read from the screen
    if (visible()) {
      spawn("/usr/bin/open", ["-g", "-a", "Safari", l.address], { stdio: "ignore", detached: true }).unref();
      for (const ms of [800, 2000]) setTimeout(() => arrange({ show: false }).catch(() => {}), ms);
      await sleep(PAGE_MS);
      const tree = await helper({ cmd: "tree", app: "Safari", limit: 300 });
      const texts = (tree.texts || []).map((x) => x.text).filter((x) => !/^(To view keyboard shortcuts|Inbox \(|Promoted|Show more|Trending)/.test(x));
      got.screen = [...new Set(texts)].join("\n").slice(0, 8000);
      if (got.screen) got.how.push(`its screen (${got.screen.length} characters)`);
      this.line(`read from the screen: ${got.screen.length} characters`);
      await helper({ cmd: "closeTab", app: "com.apple.Safari", url: l.address });
    }
    // 2. the whole thing, beside the screen
    try {
      const sid = l.site === "x.com" ? statusId(l.address) : null;
      const vid = videoId(l.address);
      if (sid) {
        const j = JSON.parse(await fetchText(`https://api.fxtwitter.com/status/${sid}`));
        got.fetched = postText(j.tweet);
        if (!l.title && j.tweet) l.title = `${j.tweet.author?.name}: ${String(j.tweet.text).slice(0, 60)}`;
        got.how.push("the post's full text (fxtwitter)");
      } else if (vid) {
        const y = await youtubeTranscript(vid);
        if (y) {
          got.fetched = `${y.title}\nChannel: ${y.channel}\nLength: ${Math.round(y.seconds / 60)} min\n\n${y.description}`;
          got.transcript = y.transcript;
          if (!l.title) l.title = y.title;
          got.how.push(y.transcript ? `the video's transcript (${y.captions}, ${y.transcript.length} characters)` : "the video's details (no captions)");
        }
      } else {
        const h = htmlText(await fetchText(l.address, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15" } }));
        got.fetched = [h.title, h.description, h.text].filter(Boolean).join("\n\n");
        if (!l.title && h.title) l.title = h.title;
        got.how.push("the page's text");
      }
      this.line(`fetched beside it: ${got.how.slice(-1)[0] || "nothing"}`);
    } catch (e) {
      this.line(`fetching beside the screen failed: ${e.message}`);
    }
    if (!got.screen && !got.fetched && !got.transcript) throw new Error("nothing could be read");
    // 3. in plain words
    const model = chosen(this.cfg.modelsResolved, "watch")?.model || this.cfg.model;
    const prompt = [
      "Anoop saved this link. Describe it for his library, so he and his assistant can find it again by meaning.",
      `Address: ${l.address}`,
      l.title ? `Title: ${l.title}` : "",
      l.sections["His note"] ? `His note when saving: ${l.sections["His note"].slice(0, 800)}` : "",
      l.sections["Note in Sage"] ? `The note kept in Sage (often an AI description, not his words): ${l.sections["Note in Sage"].slice(0, 800)}` : "",
      got.screen ? `What its screen showed:\n${got.screen.slice(0, 5000)}` : "",
      got.fetched ? `The whole post or page:\n${got.fetched.slice(0, 7000)}` : "",
      got.transcript ? `The video's transcript, with times:\n${spread(got.transcript, 14000)}` : "",
      (got.transcript ? 'Answer with JSON only (with "moments": up to 8 important ideas in the video, each {"at": "m:ss" from the transcript\'s times, "idea": "one plain sentence"}, in order): ' : "Answer with JSON only: ") + '{"title": "a short plain title", "what": "two to four plain sentences: what it is, who made it, what is new or useful in it, and any tools, models, numbers or links it names", "topics": ["3-6 short topics"], "kind": "post|video|repo|paper|article|product|thread|page", "video_craft": true or false (true only if it teaches or shows how to make better videos: script, editing, motion, voice, music, thumbnails, YouTube growth, AI video tools used for making)}',
    ]
      .filter(Boolean)
      .join("\n\n");
    let d = null;
    try {
      const r = await oneShot({ prompt, model, what: "library: describing a link", wallet: this.cfg.wallet, piCli: this.cfg.piCli, piAgentDir: this.cfg.piAgentDir, node: this.cfg.node, timeoutMs: 90000 });
      d = jsonIn(r.text);
    } catch (e) {
      this.line(`describing failed: ${e.message.slice(0, 120)}`);
    }
    if (d?.title && (!l.title || l.title.length < 8)) l.title = d.title;
    if (d?.what) l.sections["What it is"] = d.what;
    if (d?.topics?.length) l.sections["Topics"] = d.topics.join(", ");
    if (d?.kind && l.kind === "page") l.kind = d.kind;
    if (d?.video_craft) l.sections["Video craft"] = "yes";
    // the ideas worth jumping to, each linked to its moment in the video
    const vid = videoId(l.address);
    if (vid && Array.isArray(d?.moments) && d.moments.length)
      l.sections["Key moments"] = d.moments
        .filter((m) => m?.at && m?.idea)
        .map((m) => `- [${m.at}](https://youtube.com/watch?v=${vid}&t=${seconds(m.at)}s) ${m.idea}`)
        .join("\n");
    const page = [got.fetched, got.screen && got.fetched ? "" : got.screen].filter(Boolean).join("\n\n");
    if (page) l.sections["The page"] = page.slice(0, 12000);
    if (got.transcript) l.sections["Transcript"] = got.transcript;
    else delete l.sections["Transcript"];
    l.read = `${new Date().toISOString().slice(0, 16).replace("T", " ")} from ${got.how.join(" and ")}`;
    this.library.write(l);
    this.library.retitle(l);
    if (this.embed) await this.library.index(this.embed, this.embedModel).catch(() => {});
    this.line(`→ ${d?.what ? d.what.slice(0, 260) : "(kept the page; no description)"} (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    debug("read", l.file);
  }

  stop() {
    this.wanted = false;
  }
}
