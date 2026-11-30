// pi extension loaded by the house inside its computer: its screen. pi can look at the screen (it
// comes back as a picture), use the pointer and the keys, and read and use the front app's
// accessibility tree. The work is done by the screen helper app (screen/Screen.swift) through
// house/screen.mjs. Each action keeps a small picture of the screen after it, for the chat page.
//
// One guard, against a paid loop (a lesson from Pet): an action repeated with nothing changing on
// the screen is not done again; pi is told so and tries another way or says what is in the way.
import { Type } from "typebox";
import { ask, changed } from "../screen.mjs";
import { openWindows, layout } from "../workwin.mjs";
import { consoleLine } from "../console.mjs";
import { sameAction, Stuck } from "../stuck.mjs";
import { chosen } from "../models-file.mjs";
import { ACTIONS, judgeSystem, actionWords, approvalFor, heldHosts, holdCard, markUsed, onHeldSite, readKey } from "../actgate.mjs";
import { recordOther } from "../wallet.mjs";
import { jsonIn } from "../oneshot.mjs";
import { modeFor } from "../checkins.mjs";
import { readWatches } from "../watches.mjs";
import { homedir } from "node:os";
import { appendFileSync } from "node:fs";
import { basename, join } from "node:path";

// Acting as Anoop is held (house/actgate.mjs): the watch files say which sites, his yeses wait
// in Desktop/Waiting, and the keeper's public key checks that a yes is his.
const DATA = process.env.GLASS_HOUSE_DATA || join(homedir(), "Library/Application Support/Glass House");
const WORK = process.env.GLASS_HOUSE_WORK || join(homedir(), "Desktop");
// which sites are held, and how: the watch files (house/watches.mjs), read at each action
const WATCHES = process.env.GLASS_HOUSE_WATCHES || join(WORK, "Watches");
const WAITING = process.env.GLASS_HOUSE_WAITING || join(WORK, "Waiting");
const WALLET = process.env.GLASS_HOUSE_WALLET || join(WORK, "Wallet");
const ACT_KEY = process.env.GLASS_HOUSE_ACT_KEY || join(homedir(), "House/house/act-key.pub");
const JUDGE_LOG = join(DATA, "judge.jsonl"); // each verdict, one line
const SAME_SCREEN = 0.15; // a yes holds while the screen is still (nearly) what he was shown

// The model for screen work (provider/id): the "screen" line of Anoop's models file, as the house
// last settled it (house/models-file.mjs), read at each use; GLASS_HOUSE_SCREEN_MODEL if there is none. When pi starts using the screen
// in a run on another model, it switches to this one, and back when the run settles. Unset: the
// conversation's own model does the screen work too. A model that cannot take pictures still works:
// look then gives it the text on the screen with positions (read on this computer) instead.
const screenModelNow = () => chosen(process.env.GLASS_HOUSE_MODELS_RESOLVED || "", "screen")?.model || process.env.GLASS_HOUSE_SCREEN_MODEL || "";
const SETTLE_MS = 500; // what an action causes takes a moment to draw
const at = (p: any) => (p.x != null && p.y != null ? ` at (${Math.round(p.x)}, ${Math.round(p.y)})` : "");
const frontLine = (f: any) => (f?.app ? `In front: ${f.app}${f.window ? ` — "${f.window}"` : ""}.` : "");

export default function (pi: any) {
  const stuck = new Stuck();

  pi.on("agent_start", () => stuck.reset());

  let runModel: any = null; // the model the run started on, while the screen model stands in for it
  async function screenModel(ctx: any) {
    const SCREEN_MODEL = screenModelNow();
    if (!SCREEN_MODEL || !ctx?.model || `${ctx.model.provider}/${ctx.model.id}` === SCREEN_MODEL) return;
    const slash = SCREEN_MODEL.indexOf("/");
    const m = ctx.modelRegistry.find(SCREEN_MODEL.slice(0, slash), SCREEN_MODEL.slice(slash + 1));
    if (!m) return;
    runModel ??= ctx.model;
    await pi.setModel(m);
  }
  pi.on("agent_settled", async () => {
    if (!runModel) return;
    const m = runModel;
    runModel = null;
    await pi.setModel(m);
  });

  // The chat's run takes the screen from a watch's look once, before its first screen tool (a look runs
  // in its own pi, where GLASS_HOUSE_WATCH is set, and claims nothing). The look runs again when the
  // chat is idle (house/wake.mjs).
  let claimed = false;
  pi.on("agent_settled", () => {
    claimed = false;
  });
  async function claimScreen() {
    if (claimed || process.env.GLASS_HOUSE_WATCH || !process.env.GLASS_HOUSE_URL) return;
    claimed = true;
    try {
      await fetch(`${process.env.GLASS_HOUSE_URL}/api/screen/claim`, { method: "POST", signal: AbortSignal.timeout(5000) });
    } catch {}
  }

  // every screen tool: the screen claimed, the screen model, then the tool
  const register = (def: any) =>
    pi.registerTool({
      ...def,
      async execute(id: string, params: any, signal: any, onUpdate: any, ctx: any) {
        await claimScreen();
        await screenModel(ctx);
        return def.execute(id, params, ctx);
      },
    });

  // Would this action act as Anoop? Asked of the judge model, with a picture of the screen.
  async function judge(ctx: any, words: string, site: any, jpeg: string, mode: string) {
    // set from his Mac only (vm/keeper.mjs -> the house -> this process's environment at start), never
    // from his models file, which this computer can change
    const pick = process.env.GLASS_HOUSE_JUDGE_MODEL || "openrouter/z-ai/glm-5.3-flash";
    const slash = pick.indexOf("/");
    const model = ctx.modelRegistry.find(pick.slice(0, slash), pick.slice(slash + 1));
    if (!model) throw new Error(`the judge's model ${pick} is not available`);
    const msg = await ctx.modelRegistry
      .streamSimple(
        model,
        {
          systemPrompt: judgeSystem(mode),
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: `The page: ${site.url || "(its address can't be read)"}\nThe action: ${words}` },
                { type: "image", data: jpeg, mimeType: "image/jpeg" },
              ],
              timestamp: Date.now(),
            },
          ],
        },
        { reasoning: "low" },
      )
      .result();
    if (msg.usage) recordOther(WALLET, { what: `judge: ${site.host || "a page"}`, provider: msg.provider || pick.slice(0, slash), model: msg.model || pick.slice(slash + 1), usage: msg.usage });
    if (msg.stopReason === "error") throw new Error(msg.errorMessage || "the judge's call failed");
    const text = (msg.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("");
    const j: any = jsonIn(text);
    if (typeof j?.acts_as_anoop !== "boolean") throw new Error(`no verdict in its answer: ${text.slice(0, 120)}`);
    return { acts_as_anoop: j.acts_as_anoop, would: String(j.would || words), why: String(j.why || ""), model: pick };
  }

  // Before an action: on a site where Anoop is signed in, does it act as him? Returns null to go
  // ahead, or the tool's result when it is held.
  async function gate(name: string, params: any, ctx: any) {
    if (!ACTIONS.has(name)) return null;
    let where: any;
    try {
      where = await ask({ cmd: "where", x: params.x, y: params.y });
    } catch (e: any) {
      // a browser in front and no way to tell where this lands: held, not guessed
      const front = await ask({ cmd: "info" }).catch(() => null);
      if (!front || /Safari|Chrome|Firefox|Arc|Edge|Brave/i.test(front.front?.app || "")) {
        return { content: [{ type: "text", text: `Not done: I couldn't check whether this would act as Anoop (${e.message}).` }], isError: true, details: { held: null } };
      }
      return null;
    }
    let site: any = onHeldSite(where, heldHosts(WATCHES));
    // press can name an app that isn't in front: a browser named is judged, its page unknown
    if (!site && name === "press" && /safari|chrome|firefox|arc|edge|brave/i.test(String(params.app || "")) && !new RegExp(String(params.app), "i").test(where?.front?.app || "")) site = { host: null, url: null };
    if (!site) return null;
    const words = actionWords(name, params, where);
    // read only (the default for every held site) or "ask me", from the site's watch file
    const mode = modeFor(readWatches(WATCHES), site.host);
    const yes = mode === "ask me" ? approvalFor(WAITING, name, params, site.url, readKey(ACT_KEY)) : null;
    let changedSince = false;
    if (yes) {
      const now = await ask({ cmd: "shot", peek: true, maxWidth: 64, quality: 0.3 }).catch(() => null);
      if (now && changed(yes.about.thumb, now.thumb) < SAME_SCREEN) {
        markUsed(WAITING, yes);
        return null;
      }
      changedSince = true;
    }
    const shot = await ask({ cmd: "shot", peek: true, maxWidth: 1024, quality: 0.6 });
    let verdict: any;
    try {
      verdict = await judge(ctx, words, site, shot.jpeg, mode);
    } catch (e: any) {
      verdict = { acts_as_anoop: true, would: words, why: `the judge couldn't answer (${e.message}), so it is held` };
    }
    // every verdict is kept, passes too, so what the judge let through can be read afterwards
    try {
      appendFileSync(JUDGE_LOG, JSON.stringify({ at: new Date().toISOString(), host: site.host, url: site.url, tool: name, params, words, mode, ...verdict, outcome: !verdict.acts_as_anoop ? "passed" : mode === "read only" ? "refused" : "held" }) + "\n");
    } catch {}
    consoleLine(`act-as-him judge on ${site.host || "a page"}: ${!verdict.acts_as_anoop ? "passed" : mode === "read only" ? "refused" : "held"} (${String(verdict.would || words).slice(0, 100)})`);
    if (!verdict.acts_as_anoop) return null;
    if (mode === "read only") {
      return {
        content: [
          {
            type: "text",
            text: `Refused, not done: ${site.host || "this site"} is read only (Anoop's choice). This would act as him (${verdict.would}). You may only read here: look, scroll, search, open things to read them. Don't try another way; if something needs doing as him, tell him and he will do it or say otherwise.`,
          },
        ],
        isError: true,
        details: { refused: true, verdict, mode },
      };
    }
    const f = ctx?.sessionManager?.getSessionFile?.();
    const item = holdCard(WAITING, { tool: name, params, url: site.url, host: site.host, words, verdict, jpeg: shot.jpeg, thumb: shot.thumb, from: f ? `Sessions/${basename(f)}` : null });
    return {
      content: [
        {
          type: "text",
          text: `Held, not done: this would act as Anoop (${verdict.would}).${changedSince ? " (He said yes to it before, but the screen has changed since, so he is asked again.)" : ""} A card asks him: Waiting/${item.id}.json. If he says yes, his answer comes back as his next message; then do exactly this action once more (the same tool and inputs, on the same page) and it goes through, once.`,
        },
      ],
      details: { held: item.id, verdict, after: shot.jpeg },
    };
  }

  // Every action goes through here: the act-as-Anoop check, the stuck check, the helper, then a
  // picture of the result.
  async function act(name: string, params: any, req: any, said: (r: any) => string, ctx?: any) {
    const held = await gate(name, params, ctx);
    if (held) return held;
    const sig = sameAction(name, params);
    const refusal = stuck.before(sig);
    if (refusal) {
      return {
        content: [{ type: "text", text: refusal.text }],
        details: { stuck: true, repeats: refusal.repeats, ended: refusal.terminate },
        isError: true,
        terminate: refusal.terminate,
      };
    }
    // what the screen was just before, so "changed" compares like with like
    const before = await ask({ cmd: "shot", peek: true, maxWidth: 64, quality: 0.3 }).catch(() => null);
    let r: any;
    try {
      r = await ask(req);
    } catch (e) {
      stuck.after(sig, false); // a failed try counts as one that changed nothing
      throw e;
    }
    await new Promise((res) => setTimeout(res, SETTLE_MS));
    let after: any = null;
    try {
      after = await ask({ cmd: "shot", peek: true, maxWidth: 512, quality: 0.6 });
    } catch {}
    const share = after && before ? changed(before.thumb, after.thumb) : 1;
    const moved = share > 0.001;
    stuck.after(sig, moved);
    const text = [said(r), after ? (moved ? "The screen changed." : "Nothing on the screen changed.") : "", frontLine(after?.front || r.front)]
      .filter(Boolean)
      .join(" ");
    return {
      content: [{ type: "text", text }],
      details: { after: after?.jpeg, changed: after ? moved : null, front: after?.front || r.front, result: strip(r) },
    };
  }

  const strip = (r: any) => {
    const { ok, jpeg, thumb, small, ...rest } = r || {};
    return rest;
  };

  register({
    name: "look",
    label: "Look",
    description:
      "See the screen as a picture, or only one app's front window if you name the app. Positions in the picture are the points click and the other screen tools use, from the top left.",
    parameters: Type.Object({
      app: Type.Optional(Type.String({ description: "only this app's front window" })),
    }),
    async execute(_id: string, params: any, ctx: any) {
      const sees = (ctx?.model?.input || ["image"]).includes("image");
      const r = await ask({ cmd: "shot", app: params.app, maxWidth: sees ? 1600 : 512, quality: sees ? 0.75 : 0.6, ocr: !sees });
      const f = r.frame;
      // the house's own work windows (Stage 18): pi is told what they are, so it leaves them alone
      const work = openWindows();
      const places = layout(work);
      const workLine = work.length
        ? ` The Terminal windows on the right (x from ${Math.min(...work.map((w: any) => places[w.id]?.x ?? 500))}) are the house's own: ${work.map((w: any) => (w.kind === "run" ? `a run you handed over ("${w.title}")` : w.title)).join("; ")}. They show work as it happens; leave them alone. If one covers what you need, click the app you were using to bring it forward.`
        : "";
      const where0 = params.app
        ? `Only ${params.app}'s front window${r.window ? ` "${r.window}"` : ""}, in its place on the screen (the rest is dark); positions are screen points as always.`
        : `The screen, ${f.width}x${f.height} points.`;
      const where = where0 + workLine;
      if (!sees) {
        const lines = r.text.map((t: any) => `(${t.x}, ${t.y}) ${t.text}`);
        return {
          content: [{ type: "text", text: `${where} ${frontLine(r.front)} You can't take pictures, so here is the text on it, each line at its middle:\n${lines.join("\n")}` }],
          details: { frame: f, front: r.front, window: r.window, after: r.jpeg, ocr: r.text.length },
        };
      }
      return {
        content: [
          { type: "text", text: `${where} ${frontLine(r.front)}` },
          { type: "image", data: r.jpeg, mimeType: "image/jpeg" },
        ],
        details: { frame: f, front: r.front, window: r.window },
      };
    },
  });

  register({
    name: "click",
    label: "Click",
    description: "Click at a point on the screen. double for a double-click; button right for a right-click.",
    parameters: Type.Object({
      x: Type.Number(),
      y: Type.Number(),
      double: Type.Optional(Type.Boolean()),
      button: Type.Optional(Type.String({ description: "left (default), right or middle" })),
    }),
    execute: (_id: string, p: any, ctx: any) =>
      act("click", p, { cmd: "click", x: p.x, y: p.y, count: p.double ? 2 : 1, button: p.button }, () =>
        `${p.double ? "Double-clicked" : p.button === "right" ? "Right-clicked" : "Clicked"}${at(p)}.`,
        ctx,
      ),
  });

  register({
    name: "type",
    label: "Type",
    description: "Type text into whatever has the keyboard focus.",
    parameters: Type.Object({ text: Type.String() }),
    execute: (_id: string, p: any, ctx: any) => act("type", p, { cmd: "type", text: p.text }, () => `Typed ${JSON.stringify(p.text)}.`, ctx),
  });

  register({
    name: "key",
    label: "Key",
    description: 'Press keys: one combination such as "cmd+l", "return", "esc", "down", or several separated by spaces.',
    parameters: Type.Object({ keys: Type.String() }),
    execute: (_id: string, p: any, ctx: any) => act("key", p, { cmd: "key", keys: p.keys }, () => `Pressed ${p.keys}.`, ctx),
  });

  register({
    name: "scroll",
    label: "Scroll",
    description: "Scroll at a point (the middle of the screen if none): down lines (negative for up), right lines (negative for left).",
    parameters: Type.Object({
      x: Type.Optional(Type.Number()),
      y: Type.Optional(Type.Number()),
      down: Type.Optional(Type.Number()),
      right: Type.Optional(Type.Number()),
    }),
    execute: (_id: string, p: any, ctx: any) =>
      act("scroll", p, { cmd: "scroll", x: p.x, y: p.y, down: p.down ?? 0, right: p.right ?? 0 }, () =>
        `Scrolled${p.down ? ` ${p.down > 0 ? "down" : "up"} ${Math.abs(p.down)}` : ""}${p.right ? ` ${p.right > 0 ? "right" : "left"} ${Math.abs(p.right)}` : ""}${at(p)}.`,
        ctx,
      ),
  });

  register({
    name: "drag",
    label: "Drag",
    description: "Press at one point, move to another and let go.",
    parameters: Type.Object({ x: Type.Number(), y: Type.Number(), toX: Type.Number(), toY: Type.Number() }),
    execute: (_id: string, p: any, ctx: any) =>
      act("drag", p, { cmd: "drag", x: p.x, y: p.y, toX: p.toX, toY: p.toY }, () =>
        `Dragged from (${Math.round(p.x)}, ${Math.round(p.y)}) to (${Math.round(p.toX)}, ${Math.round(p.toY)}).`,
        ctx,
      ),
  });

  register({
    name: "read_screen",
    label: "Read screen",
    description:
      "Read an app's accessibility tree (the front app if none named; \"Dock\" for the Dock): its buttons, fields, links and other controls with their names and positions, and the text it shows.",
    parameters: Type.Object({ app: Type.Optional(Type.String()) }),
    async execute(_id: string, p: any) {
      const r = await ask({ cmd: "tree", app: p.app, limit: 150 });
      const lines = [`${r.app}: ${r.elements.length} controls, ${r.texts.length} pieces of text${r.truncated ? " (more not shown)" : ""}.`, "", "Controls:"];
      for (const e of r.elements)
        lines.push(
          `- ${e.role.replace(/^AX/, "")} "${e.name}"${e.value ? ` = ${JSON.stringify(e.value)}` : ""} at (${e.x}, ${e.y})${e.enabled === false ? " (disabled)" : ""}${e.focused ? " (focused)" : ""}`,
        );
      lines.push("", "Text:");
      for (const t of r.texts) lines.push(`${t.role === "AXHeading" ? "# " : ""}${t.text}`);
      return { content: [{ type: "text", text: lines.join("\n") }], details: { app: r.app, controls: r.elements.length, texts: r.texts.length } };
    },
  });

  register({
    name: "press",
    label: "Press",
    description:
      "Use a control by its name in an app's accessibility tree (the front app if none named): press it, or with text, put that text in it.",
    parameters: Type.Object({
      name: Type.String(),
      text: Type.Optional(Type.String()),
      role: Type.Optional(Type.String({ description: "button, link, text field... when several share the name" })),
      app: Type.Optional(Type.String()),
    }),
    execute: (_id: string, p: any, ctx: any) =>
      act("press", p, { cmd: "use", name: p.name, text: p.text, role: p.role, app: p.app }, (r) =>
        p.text != null
          ? `Put ${JSON.stringify(p.text)} in the ${r.role.replace(/^AX/, "")} "${r.name}".`
          : `Pressed the ${r.role.replace(/^AX/, "")} "${r.name}"${r.how === "click" ? " (by clicking it)" : ""}.`,
        ctx,
      ),
  });
}
