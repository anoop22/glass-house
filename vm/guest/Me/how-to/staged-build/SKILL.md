---
name: staged-build
description: How to take a big new project from idea to working build, the way Anoop and Claude built Glass House (your own house) in Nov 2026 - stop and dream first, mock it up with cheap images, write the founding docs in his words, agree the shape, write a staged build plan, break it into small checkable requirements on a dependency dashboard, then build it stage by stage, each stage started from a just-in-time brief and checked on disk. Use whenever Anoop starts an ambitious new project or app, says "let's dream first", "mock it up", "write the plan", "break it into requirements", "one stage at a time", "where are we at", or wants a long build run across many runs - even if he doesn't name this skill.
source: Anoop, 23 Nov 2026 - his staged-build method, adapted from his own Claude Code skill for this computer
---

# Staged build: idea to working system, one stage at a time

This is how Glass House, the house you live in, went from "let's stop everything and breathe" to working stages
in about a day. It was built from his Mac by Claude Code sessions; here you run the same method from your own
computer, with your own tools. The method does not change. Only who does each step does.

There are three phases, and the switch between them is always his call:
1. Dream: no code.
2. Plan: docs and requirements.
3. Build: one stage at a time.

Keep each project in its own folder, for example `~/Desktop/Projects/<name>/`, with a `docs/` folder and its own
git repo. Commit working states there. Never push anywhere without his yes.

## Phase 1. Dream (no code)

When he says stop, stop everything (including a specialist you handed work to) and just talk. Don't build "to
help".

- **Listen and write it down in his words.** He often speaks rather than types, so lightly clean the quotes and
  keep his phrasing. Each idea goes into a numbered section of `docs/DREAM.md`. Mark plainly what is his, what
  is your proposal, and what he has decided.
- **Mock it up as pictures, not code.** Antigravity (agy) has an image tool: `hand_over` to agy and ask for
  `generate_image` by name, on the cheap model his models file and its notes allow (cheap models only, never a
  "Pro" image model).
  - Make rounds of 3-5 images in `docs/mockups/roundN/`, each with a `.txt` holding the prompt beside it.
  - Pass the first approved picture as the reference image for later rounds, so the look stays the same.
  - Make them one after another, not all at once.
  - Show them to him: open them on your screen, or `show` a card naming each file.
- **Fill in the blanks.** When he names a standard to borrow from (another app, earlier research, another
  project), read the real source, map what to borrow in a table, and propose the gaps he missed. Label these as
  proposals.
- **Answer his questions with research, not memory:** the real repo, docs, measurements, past projects. Measure
  before you claim a size or a speed.
- **Correct the founding docs when he corrects you**, and remove overlaps he points out.
- **Ask one question at a time, only at real forks**, with your recommendation. A decision that can wait for him
  goes in front of him with `ask_anoop` (a card under "Waiting for you"), not as a question buried in the chat.
  Don't push setup when he only asked a question.

## Phase 2. Plan

Write these only when he says "write it" or "write the plan".

- **`PHILOSOPHY.md`:** why it exists, his principles, constraints known on day one.
- **`DREAM.md`:** the agreed picture, with "Questions still open" at the end.
- **`BUILD-PLAN.md`:**
  - the pieces, with an ASCII diagram;
  - stages 0..N, each ending in something he can use and shown with outside evidence;
  - "Not in this plan";
  - "Rules that hold throughout".
  - Stage 0 is always "know the foundation": notes on the library or tool plus small spike scripts on a cheap
    model. That way the build rests on facts.
- **`docs/requirements.json`:** split every stage into atomic requirements (Glass House had over 100). Each one
  is a line like this:
  `{ "id": "HS-2", "status": "todo", "stage": 1, "area": "house", "title": "...", "detail": "what to build",
  "check": "what counts as done, observable from outside", "deps": ["HS-1"], "source": "BUILD-PLAN Stage 1",
  "origin": "decided|proposed" }`.
  - The file is an object: top-level `title`, `written`, `from`, `statuses` (`["todo", "doing", "done",
    "dropped"]`), `stages` (a list of `{ "n", "name", "goal" }`), `rules` (a list of strings) and
    `requirements` (the list).
  - Keep one requirement per line, so the mark script can edit in place.
- **The dashboard:** copy this skill's `scripts/` (in `~/Desktop/Me/how-to/staged-build/scripts/`) into the
  project's `tools/`, unchanged:
  - `node tools/requirements-page.mjs` checks ids, dependencies and cycles, works out the build order and any
    later-stage prerequisites, and builds `docs/requirements.html`;
  - `node tools/mark.mjs <ID> todo|doing|done|dropped` sets a status and rebuilds the page.
  - The page is one self-contained file he can open anywhere. Show it to him: open it in the browser on your
    screen (he sees your screen live), and `show` a card with the summary and the file's path. Rebuild it after
    every mark, so the file is always current.
- **Show him the later-stage prerequisites the script flags** and let him decide the order (an `ask_anoop` card
  when it can wait).

### Breaking the plan into requirements and dependencies

He asked for this as "blow up the plan into atomic requirements that we will build step by step and show
dependencies, you know, software engineering stuff". Do it this way:

1. **Stages come from the plan.** Each stage ends in something he can use, in a sensible order. Stage 0 is
   learning the foundation. Each stage builds on the one before. Give every stage a number, a short name and a
   one-line goal.
2. **Split each stage into atomic requirements:** one buildable thing each, small enough to build and prove in
   one sitting, with one commit. If a "check" needs "and" to describe two different proofs, split it. Aim for
   3-15 per stage.
3. **Group them by area, and give each area a short prefix for its ids** (Glass House used PI, HS, CH, AP, VM,
   PH, FG, VO, LV, MM, GT, WL, CM, SP, SF). Ids stay fixed forever, so briefs, commits and evidence can name them.
4. **Write each requirement's fields:**
   - `detail`: what to build, with the facts the builder needs.
   - `check`: an outside observation that proves it, such as "lsof shows the port on 127.0.0.1 only" or "a
     screenshot of the page shows the list". Never "tests pass" on its own.
   - `source`: which doc or decision it came from, so nothing is invented.
   - `origin`: "decided" if he agreed to it, "proposed" if it is your idea, so he can see which is which.
5. **Dependencies are real prerequisites only:** something that cannot be built or checked until the other
   exists, not "nice to do first". They may cross stages. The script computes each requirement's depth, the build
   order, the longest chain, what can start today, and refuses cycles and unknown ids.
6. **A cross-stage dependency pointing forward is a decision for him:** build that part later, or bring the
   pieces forward.
7. **The cross-cutting rules go in `rules`.** They appear on the dashboard and are copied into every brief.
8. **Run `requirements-page.mjs`** until it reports no problems, then give him the summary: how many
   requirements across how many stages; the longest chain and what it runs through; what is ready today; the
   forward dependencies to decide.

**The dashboard** (`docs/requirements.html`) shows a summary band, a strip of stages with progress bars, a
dependency map (click one to light up what it needs and what it unlocks), a numbered build order with "ready"
marked, search and a "ready to start only" filter, a detail panel, and the forward dependencies and rules.
Statuses are todo, doing, done and dropped. A dropped requirement stays listed, crossed out, never deleted.

**When the plan grows mid-build:** add the stage and its requirements to `requirements.json` and
`BUILD-PLAN.md` with ids continuing the scheme, rebuild the page, check there are no cycles, and show him.
Replace a rule he rejects rather than deleting it if other text refers to it by number.

## Phase 3. Build: you coordinate, one stage at a time

You are the coordinator: you own `requirements.json` and the briefs. Each stage is built either by you in your
own runs, or by a specialist you hand it to (`hand_over` to Claude Code, Codex or agy, per what each is good at
and his models file), or both, piece by piece.

**One writer per change.** While a specialist builds in a folder, you don't write there (the house refuses it),
and you never give two specialists the same files at once. Run stages one at a time when they share anything (a
folder, a port, a running app).

**The loop, one stage at a time:**
1. **The stage before finishes.** Check it on disk yourself: the statuses in `requirements.json`, `git log`,
   `docs/evidence/stage-N/`, and the live state (processes, ports, `df -h /`). A specialist's "done" is not a
   finished stage until you have read its diff and run its check.
2. **Write the next brief just in time** as `docs/briefs/stage-N.md`, from the code as it now stands, and
   commit it. Never write briefs ahead, because each stage changes what the next builds on. A brief contains:
   - where (folder, repo, no push);
   - what to read first;
   - the build order;
   - what exists now;
   - what else may be working, and what not to touch;
   - how each piece must work;
   - what to do after each requirement passes;
   - the rules;
   - "done when" plus what the report must say.
   It must be enough on its own: a specialist starts with nothing else, and you may come back to it in a new
   conversation.
3. **Start the stage:** hand the brief to the specialist (its task names the brief's path and the folder), or
   start on it yourself.
4. **After each requirement passes its check:**
   - mark it with `mark.mjs`;
   - rebuild the dashboard;
   - commit with the requirement id in the message;
   - tell him in one line what proves it.

**Where to stop and ask him instead of moving on** (an `ask_anoop` card, then wait):
- the stage-order forks the dashboard flagged;
- where heavy things run;
- sign-ins (they are always his);
- macOS prompts;
- spending beyond the cheap models;
- big disk use;
- anything that sends, posts or pays as him (that goes through `send_to_anoop` and his yes).

Write these into `docs/briefs/README.md` up front.

**"Where are we at":** read the README status, `git log` and the dashboard, then answer with what works, what is
not verified, and what is next.

## Rules every brief carries

- **Evidence comes from outside the program:** files on disk, the process list, pictures of the screen, logs
  with times. Keep it in `docs/evidence/stage-N/`. Never accept an app's own success message, or a specialist's.
- **Models:** test runs use cheap models, as his models file (`~/Glass House/models.txt` on his Mac, given to you
  before every run) and its notes say. His examples are examples of a class, not an "only these" list. Don't add
  rules that block work unless they stop real harm. When an allowance runs out mid-build, say so; don't quietly
  switch models.
- **Secrets and sign-ins:** never print secrets or tokens. Sign-ins and security prompts are his.
- **Storage:** watch it with `df -h /`.
- **Git:** commit working states in the project's own repo only, never push without his yes.
- **Every stage report says:** what works, with proof; what was not verified; what was changed that wasn't asked
  for; roughly what the model runs cost (the wallet's ledger has it).
- **Workarounds go on the record.** When a bug can only be worked around, write it up with its evidence and say
  "worked around, not fixed".
