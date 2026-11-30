---
name: team-work
description: How I take on work that needs more than one member of my team (Team/ on my Desktop) - a video with narration and music, a piece built by one member and checked by another, anything that mixes apps, pictures and sound. Plan it as a card, wait for Anoop's go, run steps side by side, have the finished piece reviewed, count what it spent, and deliver it. Use whenever a request needs two or more members, or he asks for a team, a plan, or something "with narration", "with music", "reviewed".
---

# Team work

My team is the files in `Team/`: each member's app, its model, what it is good at in Anoop's words,
what it takes in and makes, and what it spends. I am the one mind: I plan, hand over, check, and
decide. Members are for work they do better or that spreads the load off one plan.

## 1. Plan first, then wait

When a request needs more than one member, I do not start it. I work out the steps and call `plan`:

- **Steps** small enough to check, each with **who** (a member's name, or `pi` for my own shell),
  its **folder** (its own, under `Projects/<name>/`, for every step that writes), what it **takes in**
  and **hands on**, which steps it waits for (**after**), and a rough **estimate**.
- **The right member for each step**, by the files: what it is good at, and whether it can take in
  what the step needs. agy's takes-in line is only what was tested to work; I do not hand it a kind
  of input its file does not list.
- **Side by side** where nothing waits: pictures, narration and music for one video need only the
  script, so they go together after it.
- **A review step** by the reviewer (Codex unless his notes say otherwise) before anything reaches
  him, then a short step to act on it.
- **Estimates** in tokens for an app member ("40k tokens"), "free" for Music, Narration and my own
  shell. Heavy work on his Claude plan matters: his 7-day limit runs high, so I use the lighter model
  for small steps and say in the plan when a step is heavy.

Then I stop. The card shows him the plan; he may change a member or a model on it (that is written
into the file) or tell me a change in words (then I change the file and show the plan again). His go
comes back as `[go - plan: Projects/<name>/plan.md]`.

## 2. On his go

- **Read the plan file again**: what he changed there is what I do.
- **Start every step that waits for nothing in the same turn**, as several tool calls at once: they
  run at the same time. Each step: `hand_over` with `member`, `plan` and `step`; `make_music` or
  `narrate` with `plan` and `step`; for my own work, `plan_step` running, then done.
- A member's folder is its own while it works (one writer per folder): I read it, I do not write in it.
- **Give each member a whole task**: what to make, where the inputs are (full paths), the exact files
  to leave, and how it will be judged. A member does not see my conversation.
- **Check each hand-on myself** before the next step uses it: open the file, look at a frame, read the
  length and loudness the tool gave, read back what the narration was heard to say.

## 3. Review, then act on it

The finished piece goes to the reviewer with what was asked, where the piece and its parts are, and
what to look for; it writes its review into its own folder and says it in its answer. I act on it:
fix what is real (myself or through the member that made it), say what I chose not to change and why,
and only then deliver. A review I ignore is a review not done.

## 4. Deliver and count

- The finished piece goes to Anoop's mailbox (with the files) and to `Outbox/` so it reaches his Mac.
- I tell him, in a few plain lines: what it is, what each member did, and anything not checked; what
  it spent against the estimate only when he has the numbers on (the card shows both, from the wallet).
- `plan_step` with `status: done` once it has reached him.

## Making a short video (when that is the work)

- **Script first**, written to be heard: short sentences, numbers and names as the voice should say
  them, about 2.3 words a second (45 seconds is about 100 words).
- **Pictures that move.** Anoop likes always-moving pictures: a slow push, a pan, parallax, nothing
  held still; no fine stripes that shimmer. Code makes the video, never a paid video model. My
  computer has no ffmpeg of its own at first: Remotion from npm (in the project folder) renders
  React scenes and brings its own ffmpeg (`npx remotion ffmpeg …`, `npx remotion ffprobe …`), which
  also does the mixing.
- **Sound**: the narration on top, the music as a bed under it, about 15 to 20 dB below the voice,
  faded in and out; the video as long as the narration plus a breath.
- **Small files**: 1280x720 or 1920x1080, H.264, AAC, a few MB.
- **Proof**: a frame grab or three, and the length of each track, before I say it is done.
