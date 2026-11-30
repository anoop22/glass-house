# Glass House

**A personal AI worker you can watch.** Glass House gives an agent its own Mac and puts that Mac's screen
next to the chat, on the desktop and on the iPhone. Whatever the agent does (browsing, running Claude Code or
Codex, writing a report, checking your mail) happens on a screen you can see as it works, not in a hidden
process.

It is built on [pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent), an open-source coding agent, which runs headless
inside a small Node server called **the house**. Around it are a web app (`page/`), a native macOS app
(`mac/`) and an iPhone app (`ios/`) that all show the same thing: the agent's screen and the conversation.

> The idea: a factory "built all of glass, so we can see from outside where everything is at". Start small on
> an ambitious target, let the harness grow one needed piece at a time, and keep the human for the human steps:
> money, logins, agreements, and anything sent in your name.

This is a personal project, built for one person's Mac Studio and iPhone and used every day. It is shared as a
working reference, not a packaged product: expect to read the code and adapt paths and settings to your machine.

## Standout features

- **Its own computer, in plain view.** The agent works on a real macOS desktop of its own: first a VM, now a
  dedicated Mac Studio. The web, Mac and iPhone apps show that screen live beside the chat. Claude Code, Codex
  and other CLIs run as visible Terminal windows on that screen, so you see them work.
- **A glass figure.** A small animated figure on the agent's desktop shows what it is doing: thinking, running a
  tool, typing, done.
- **Transparent runs.** The apps show live thinking that folds away when the answer starts. Each tool call
  folds to one step, with what went in and what came back. You also see the files touched, the tokens, a clock
  for each run, and the time each reply took. A message sent mid-run steers the run, and Stop takes the request
  back.
- **The phone in step.** The iPhone app (SwiftUI and two web views) pairs once with a six-digit code. After
  that it reaches the house over Tailscale through a token-guarded "door". It gets push notifications, and a
  share extension sends links into the agent's library.
- **A gate on everything that leaves the house.** Anything that would act as you (posting, sending, paying,
  signing in) becomes a card that waits for your tap. A separate judge model checks actions taken on your
  behalf. A wallet keeps a ledger of every run's cost, with a daily allowance for each provider.
- **Generative UI cards.** The agent can show interactive cards (A2UI v0.9), drawn natively in the page. Each
  card is validated before it is shown, and a tap on a card becomes your next message.
- **It speaks first.** Read-only watches (Gmail, X, Reddit), each a plain file with its own hours,
  send digests and only what matters. A decision model chooses when it is worth waking you.
- **Night shift.** While you sleep it works through a task list you write in plain words. Each report arrives
  as a PDF, and the phone buzz waits for the morning.
- **It keeps going.** After each reply, a small model judges whether the work is really finished. If the agent
  said "I'll continue…" and stopped, it is sent back to work, within limits.
- **Deep research.** Research runs on a clock. Each run has its own clean context and ends in a report.
- **A team for the task.** The agent can hand work to other agents (Claude Code, Codex, agy) and to the best
  model for each job. The team is a folder with one plain file per member.
- **Memory as files.** `Me/` holds the files it reads before every run: `soul.md`, what it knows about you,
  dated facts, the things it got wrong, and skills. It also keeps a diary, with day, week and month roll-ups
  written each night.
- **Voice.** Push-to-talk speech in and spoken replies out, through local speech models. The microphone is on
  only while the mic button is.
- **One models file.** `models.txt` says which model does which job (chat, screen, watches, nightly, chores).
  You edit it in plain text, and the edit takes effect at once.

## Local mode: running on a local model

Glass House runs on cloud models (through OpenRouter, ChatGPT, or Claude through Claude Code). It also runs
fully on a **local model** served from the same Mac Studio: Inkling 2 Mini on MLX, with a 256K context. A
local model reads slowly when its cache is lost, and it serves one request at a time. So for local models the
house works differently:

- **Every message starts nearly empty.** Instead of re-sending the whole conversation each turn, the house
  sends:
  - a short fixed prompt;
  - a note on why the agent wakes with no memory;
  - the last two exchanges, including its own thinking;
  - the house's 200-word running note on where things stand.

  The agent builds the rest of its context itself, with tools: `load_context`, `recall_words` (exact names,
  numbers and phrases) and `recall_meaning` (embedding search over every past conversation). Nothing is
  deleted: the full history stays on disk and in the apps. pi's own compaction is switched off, because the
  conversation is kept outside the model.
- **A decision model on Auto.** A tiny local model reads each message and chooses the thinking level from the
  chosen model's own levels: off for "thanks", higher for research. It can also add a hint or load context. The
  decisions live in a plain file (`Me/decisions.md`) that you can extend, and each decision is shown under the
  reply.
- **Tools and skills on demand.** The fixed prompt can shrink to one line plus an index, about 5 KB instead of
  48 KB. Tools, files, the team and skills are then loaded only when needed.
- **The prompt never moves.** Anything that changes per message goes after the cached prefix, so the model
  never re-reads what it already has. The chat template's thinking-level line also moved to the end for this
  reason.
- **Chores on a second model.** Naming conversations, writing the note, watches and wake-ups run on a small
  local model (MiMo 9B). The main model's one slot stays free for you.
- **The cache survives restarts.** The prefix cache is also kept on the SSD.
- **It says when it runs out of room,** instead of failing silently.

On a long real conversation this took replies from minutes (a 100K-token re-read) to seconds. The
recall-based start answered 8 of 8 questions about an earlier chat correctly. Turning it off for a cloud
model is one switch (`Sessions/notes/fresh.json`).

## How it fits together

```
 iPhone app (ios/)        Mac app (mac/)        any browser
        \                     |                     /
         \__ Tailscale ____ the door (vm/door.mjs, token) ___/
                              |
                    the keeper (vm/keeper.mjs)    starts the computer, relays chat,
                              |                    serves its screen, Inbox/Outbox
                    the house (house/server.mjs)  pi 1.6 headless + extensions (house/pi-ext/)
                              |
           its computer's screen: figure/, live/, screen/ helpers, CLIs in Terminal
```

| Folder | What it is |
|---|---|
| `house/` | The house: Node server around pi, and pi extensions (`pi-ext/`) for memory, recall, gate, cards, watches, team, research, keep-going and night shift |
| `page/` | The web app: chat, settings, watches, team, live view, runs (plain JS, no framework) |
| `ios/` | iPhone app (SwiftUI shell, pairing, push, share extension), built with XcodeGen |
| `mac/` | macOS app and share extension |
| `vm/` | The keeper, the door, push, and the earlier VM setup (lume) with first-run seeds in `vm/guest/Me/` |
| `studio/` | Setup for a dedicated Mac as its computer: launch agents, backups, network lockdown, start/stop |
| `figure/`, `live/`, `screen/`, `pdf/` | Small native helpers on its screen: the figure, the live view, screen capture, PDF reports |
| `voice/` | Local speech server (Python) |
| `tools/` | Checks and live tests used while building |
| `test/` | `npm test`: no model, no network |

## Running it

You need macOS on Apple Silicon, Node 22.19 or newer, pi 1.6 signed in to a provider (OpenRouter is the
default), Tailscale for the phone, and Xcode with XcodeGen for the apps.

```bash
npm install
npm test
```

- **The house:** `node house/server.mjs`. Settings are environment variables: `GLASS_HOUSE_HOST`, `_PORT`,
  `_DATA`, `_WORK`, `_MODEL` and others (see `house/config.mjs`).
- **A dedicated Mac as its computer:** see `studio/setup.sh`. After that, `studio/glass-house.sh
  start|stop|status` runs everything.
- **The apps:** `mac/build.sh`, and `ios/build.sh phone|sim <udid>`. Set your own Apple Team ID (marked
  `YOUR_TEAM_ID`) and the door address (`your-mac.your-tailnet.ts.net`).

Some tests replay recorded runs that are not in this public copy, so they skip.

## How it was built

Glass House was built in about a week, in 23 stages. Each stage was built by its own Claude Code session,
woken by a coordinator session with a just-in-time brief. Each stage had requirements and recorded evidence,
and the human checked the result on real devices before the next one began.

## License

MIT, see `LICENSE`. Bundled A2UI is Apache 2.0 (`page/vendor/A2UI-LICENSE`).
