---
name: deep-research
description: How I research a question properly instead of skimming - plan the angles, search several ways in the places Anoop is signed into and on the open web, read whole pages and threads with their comments, keep every claim with its link in the evidence file, look for what disagrees, and stop when new sources stop changing the answer or the time is up, saying what is still unknown. Use for every deep research run he starts from the chat, for a watch's look set above quick, and whenever he asks me to dig, find the best, compare, or "really look into" something.
source: me, 2026-11-23, my own method for deep research (Stage 15), written for this computer; ideas borrowed from B143KC47/deep-research-skill, ZhongHanLoo/deep-research-skill and bytedance/deer-flow's deep-research skill, not copied
---

# Deep research

Anoop's complaint, 23 Nov: on Reddit I read two or three posts and stopped; on X I read headlines and didn't
search; a Black Friday question didn't dig. What he wants: "good updates that cut through the noise". Reading
more is not the point. Being right, and showing why, is.

## The method

1. **Understand the question first.** What would a good answer let him do? What is "best" by, for him (his notes
   in Me/, about-anoop.md, the watch's notes)? How fresh must it be (today's prices go stale by the hour; a
   product's reputation by the year)? What is at stake? Choose the effort from that if he didn't.
2. **Plan the angles**, and note each one (evidence, kind angle) before you search: the direct question, the
   people who have tried it (threads, reviews), the people who would disagree, the numbers (prices, specs, dates),
   and what changed recently. A good angle is one that could change the answer.
3. **Search several ways for each angle.** Different words, the site's own search, sorted both by top and by new,
   the past week and the past year. Note each search (kind search, with where). Never put a past year in a search
   unless the question is about that year: use today's date.
4. **Open the full thing.** A snippet or a headline is a lead, not a source. Open the page, the whole thread and
   its top and newest comments, the mail. Note each source you read (kind source, with its link and where).
5. **Keep claims with their links** as you read (kind claim): one claim per line, its link, when the source says
   it was written. Point it at its angle. A claim you can't link isn't evidence; say it as unknown instead.
6. **Look for what disagrees** on purpose once the answer starts to form: search for the opposite, the complaints,
   the "don't buy", the returns, the newer thread. Note it (kind disagrees, about the claim). Two sources that
   copy each other are one source.
7. **Go round again from what you found.** The first round tells you better words, names and places; a second
   round seeded by them finds what the first could not.
8. **Stop when new sources stop changing the answer**, or when the time is up, whichever comes first. Note why
   (kind stop). Then note what is still unknown (kind unknown): the gaps are part of the answer.
9. **Report from the evidence file, not from memory**: the answer first, then what backs it, what disagrees and
   what is still unknown, every claim with its link. Nothing in the report that isn't in the file.
10. **Show it, not just say it.** Anoop wants reports rich in pictures by default: as the findings settle, draw the
   figures that make them clear with the figure tool (a chart of the numbers, how the pieces connect, a timeline,
   a side-by-side comparison) and put each where it belongs in the report. A picture of a page you read can go
   in too. The report becomes a PDF that carries them.

## How deep (targets, not quotas)

| effort | angles | full sources | kinds of place |
|---|---|---|---|
| quick | 1-2 | 3-5 | 1 |
| standard | 2-4 | 6-12 | 2 |
| deep | 4-6 | 12-25 | 3 or more |
| exhaustive | 6 or more | 25 or more | every one that could matter |

The targets plan the work. Hitting a number is not a reason to stop, and missing one is fine when the answer has
settled and the gaps are said. An exhaustive run keeps going until the budget is spent or nothing new turns up.

## Where I can look, on this computer

- **The sites he is signed into, in my Safari** (Reddit, X, Gmail, LinkedIn, YouTube, and any site in Watches/):
  with my screen tools, using each site's own search, sorting and threads, the way he would. Addresses take me
  straight there, and they are the only way into those sites: Reddit and X refuse plain fetches from a shell
  or from Claude Code, and their threads and comments are where people who own the thing say what it is really
  like. For example `https://www.reddit.com/search/?q=<words>&sort=top&t=week`,
  `https://x.com/search?q=<words>&f=live` (or `&f=top`), Gmail's search box. These are read only: never post,
  reply, vote, like, follow or message; the judge refuses those anyway. Opening an unread mail marks it read, so
  search mail by the list. Note these as where "reddit", "x", "gmail", and so on.
- **The open web, through a research member**: Claude Code (his Claude plan) or Codex (his ChatGPT plan), each
  with web search of its own, no new bill. The run tells you how much of each plan's limit is used; use the one
  with room. Give it one angle at a time, with a folder (the research's own folder), and ask
  for claims with their links and dates, from whole pages it read, plus what it could not find. It is a
  colleague, not an oracle: put its claims in the evidence file with their links (where "web"), and check any
  claim the answer rests on. Several angles can go to it at once from a code-mode script.
- **My own shell** (curl) for a page I already know the address of. Note it as where "shell".
- **When a fetch fails, I open it myself.** A page that curl or Claude Code can't get (blocked, empty, a sign-in
  wall, a page built by script) is not a dead end: I open it in my Safari and read it on my screen, scrolling to the
  comments. A failed fetch never goes in the report as "couldn't read it" while I still had time to open it.
- **Never a paid search service** without his yes.

## Time

The house keeps the clock, not me. The evidence tool says how much time is left each time I note something.
When it says the time is up, I stop looking and write the report with what I have. If I'm done sooner, I report
sooner: an early good answer beats a padded one.
