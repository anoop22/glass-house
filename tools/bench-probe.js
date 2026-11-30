// Stage 17 (SP17-1): a measuring probe the Mac and phone apps put into their pages only when they
// are started with GLASS_HOUSE_BENCH set. It changes nothing in the page; it watches and reports.
//
// It reports, through the app's "bench" message handler (the app prints each line to its log):
//   - when the page answered and when it first showed something real (the chat's first message,
//     or the screen's first picture), in ms since the page was asked for;
//   - with GLASS_HOUSE_BENCH=drive, on the chat page: each view (Mail, Log, Watches, Team, Chat)
//     opened in turn, the time from the tap to the view showing content, and whether it showed old
//     content or nothing first; a step's fold opened and closed;
//   - every tap, key and typed letter: the time from the input to the next frame drawn;
//   - frames that took over 50 ms (the page stuck), and blank or offline spells (ghosts);
//   - with GLASS_HOUSE_BENCH=replay, on the chat page: a long run played into the page's own event
//     stream (only this page sees it; the house is not touched), with views switched and letters
//     typed while it streams, to time how the page keeps up during a long run.
// The apps put it in at document start, so it can see the page's event stream.
(() => {
  if (window.top !== window || window.__ghBench) return;
  window.__ghBench = true;
  const mode = window.glassHouseBench || "watch";
  const say = (kind, data) => {
    const line = { kind, at: Math.round(performance.now()), page: location.pathname, ...data };
    try {
      window.webkit?.messageHandlers?.bench?.postMessage(JSON.stringify(line));
    } catch {}
    (window.__benchLines ||= []).push(line);
  };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
  // the chat's event stream, kept so a replay can play events into it as if the house sent them
  const RealES = window.EventSource;
  let houseStream = null;
  window.EventSource = function (url, opts) {
    const es = new RealES(url, opts);
    if (String(url).includes("/api/stream")) houseStream = es;
    return es;
  };
  window.EventSource.prototype = RealES.prototype;
  Object.assign(window.EventSource, { CONNECTING: 0, OPEN: 1, CLOSED: 2 });
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", main);
  else main();
  function main() {
  const nav = () => {
    const n = performance.getEntriesByType("navigation")[0];
    return n ? { responseEnd: Math.round(n.responseEnd), domContentLoaded: Math.round(n.domContentLoadedEventEnd), size: n.transferSize || n.encodedBodySize || 0 } : {};
  };

  // the page stuck: frames longer than 50 ms, counted per 10 s
  let last = performance.now();
  let slow = [];
  let shownAt = 0;
  document.addEventListener("visibilitychange", () => (shownAt = performance.now()));
  (function frame(t) {
    const gap = t - last;
    // a page put away draws nothing: that pause is not the page stuck
    if (gap > 50 && !document.hidden && shownAt < last) slow.push(Math.round(gap));
    last = t;
    requestAnimationFrame(frame);
  })(last);
  setInterval(() => {
    if (!slow.length) return;
    say("slow-frames", { n: slow.length, max: Math.max(...slow), total: slow.reduce((a, b) => a + b, 0) });
    slow = [];
  }, 10000);

  // how fast input answers: from the event to the next frame after it was handled
  for (const type of ["pointerdown", "click", "keydown", "input"]) {
    addEventListener(
      type,
      (e) => {
        const t0 = e.timeStamp;
        const what = (e.target?.closest?.("[data-tab],summary,button,textarea,input")?.outerHTML || "").slice(0, 60);
        nextFrame().then(() => say("input", { type, ms: Math.round(performance.now() - t0), what }));
      },
      { capture: true, passive: true },
    );
  }

  // a view he reads drawn again under him (30 Nov: an open message in Mail stuttered on the phone):
  // its content replaced while it was scrolled, a scroll sent back to the top that he didn't make,
  // and, per scroll, how many frames the page drew and the longest gap between them
  for (const id of ["mailview", "logitems", "watchview", "teamview", "log"]) {
    const el = document.getElementById(id);
    if (!el) continue;
    let top = 0;
    let spell = null;
    el.addEventListener(
      "scroll",
      () => {
        if (top > 120 && el.scrollTop < 5) say("scroll-jump", { view: id, from: Math.round(top), to: Math.round(el.scrollTop) });
        top = el.scrollTop;
        const now = performance.now();
        if (!spell) spell = { from: now, last: now, events: 0, gap: 0 };
        spell.gap = Math.max(spell.gap, now - spell.last);
        spell.last = now;
        spell.events++;
        clearTimeout(spell.end);
        spell.end = setTimeout(() => {
          say("scrolled", { view: id, ms: Math.round(spell.last - spell.from), events: spell.events, longestGap: Math.round(spell.gap), top: Math.round(el.scrollTop), of: el.scrollHeight - el.clientHeight });
          spell = null;
        }, 400);
      },
      { passive: true },
    );
    new MutationObserver(() => say("redrawn", { view: id, scrolledTo: Math.round(top), open: !!el.querySelector(".open") })).observe(el, { childList: true });
  }

  // coming back (a phone put away, a window shown again): how long until the page is current again
  let hiddenAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return void (hiddenAt = performance.now());
    const back = performance.now();
    const away = Math.round(back - hiddenAt);
    const target = document.getElementById("hist") || document.getElementById("screen");
    let first = null;
    const mo = new MutationObserver(() => (first ??= Math.round(performance.now() - back)));
    mo.observe(target, { childList: true, subtree: true, characterData: true });
    setTimeout(() => {
      mo.disconnect();
      const pic = document.querySelector("#screen canvas");
      say("back", { away, firstChange: first, blankNow: target.id === "hist" ? !target.children.length : !(pic && pic.width > 10), offline: document.body.classList.contains("offline") });
    }, 6000);
    if (target.id === "screen") {
      const t = setInterval(() => {
        const c = document.querySelector("#screen canvas");
        if (c && c.width > 10 || performance.now() - back > 20000) {
          clearInterval(t);
          say("screen-back", { away, ms: Math.round(performance.now() - back) });
        }
      }, 25);
    }
  });

  // the screen page: its first picture
  if (document.getElementById("screen") && !document.getElementById("hist")) {
    const t = setInterval(() => {
      const c = document.querySelector("#screen canvas");
      if (c && c.width > 10) {
        clearInterval(t);
        say("screen-shown", { ms: Math.round(performance.now()), ...nav() });
      }
    }, 50);
    return;
  }
  const hist = document.getElementById("hist");
  if (!hist) return;

  // the chat page: its first real content
  const t0 = setInterval(() => {
    if (hist.children.length) {
      clearInterval(t0);
      say("chat-shown", { ms: Math.round(performance.now()), blocks: hist.children.length, ...nav() });
      if (mode === "drive") setTimeout(drive, 1500);
      if (mode === "replay") setTimeout(replay, 2000);
    }
  }, 20);

  // ghosts: the chat empty, the offline mark on, or a view empty while open, sampled every 500 ms
  let ghost = null;
  setInterval(() => {
    if (document.hidden) return;
    const tab = document.body.dataset.tab || "chat";
    const view = { chat: hist, mail: document.getElementById("mailview"), log: document.getElementById("logitems"), watches: document.getElementById("watchview"), team: document.getElementById("teamview") }[tab];
    const why = document.body.classList.contains("offline") ? "offline" : view && !view.children.length && performance.now() > 5000 ? `empty ${tab}` : null;
    if (why && !ghost) ghost = { why, from: performance.now() };
    if (!why && ghost) {
      say("ghost", { why: ghost.why, ms: Math.round(performance.now() - ghost.from) });
      ghost = null;
    }
  }, 500);

  const visible = (sel) => [...document.querySelectorAll(sel)].find((b) => b.offsetParent !== null);
  const content = (el) => (el ? el.innerHTML.length : 0);
  async function openTab(tab, viewId) {
    const b = visible(`#switch [data-tab="${tab}"]`) || visible(`#tabs [data-tab="${tab}"]`);
    if (!b) return say("tab", { tab, error: "no button" });
    const view = document.getElementById(viewId);
    const before = view.innerHTML;
    const start = performance.now();
    b.click();
    await nextFrame();
    const firstFrame = Math.round(performance.now() - start);
    const atFirstFrame = content(view) ? (view.innerHTML === before ? "old" : "new") : "nothing";
    // wait for the view to settle: content that stays the same for 300 ms, up to 15 s
    let seen = view.innerHTML;
    let changedAt = view.innerHTML !== before ? performance.now() : null;
    let stable = performance.now();
    while (performance.now() - start < 15000) {
      await new Promise((r) => setTimeout(r, 25));
      if (view.innerHTML !== seen) {
        seen = view.innerHTML;
        stable = performance.now();
        changedAt ??= performance.now();
      }
      if (content(view) && performance.now() - stable > 300) break;
    }
    say("tab", { tab, firstFrame, atFirstFrame, filled: changedAt ? Math.round(changedAt - start) : content(view) ? 0 : null, settled: Math.round(stable - start), size: content(view) });
  }
  async function drive() {
    for (const [tab, view] of [["mail", "mailview"], ["log", "logitems"], ["watches", "watchview"], ["team", "teamview"], ["chat", "hist"], ["mail", "mailview"], ["chat", "hist"]]) {
      await openTab(tab, view);
      await new Promise((r) => setTimeout(r, 400));
    }
    const s = [...document.querySelectorAll("#hist details.group > summary")].pop();
    if (s) {
      for (const n of [1, 2]) {
        const start = performance.now();
        s.click();
        await nextFrame();
        say("fold", { n, ms: Math.round(performance.now() - start) });
        await new Promise((r) => setTimeout(r, 300));
      }
    }
    say("drive-done", {});
  }

  // A long run played into the page: thinking, then a reply streamed at 40 events a second for
  // 25 s with a tool step every 3 s, as pi sends them. Midway, views are switched and letters typed.
  async function replay() {
    if (!houseStream?.onmessage) return say("replay", { error: "no stream" });
    const send = (msg) => houseStream.onmessage(new MessageEvent("message", { data: JSON.stringify(msg) }));
    const pi = (ev) => send({ kind: "pi", ev });
    const words = "The used market for this machine sits a little under what you were told, and the eight terabyte drive adds less than its new price. ".split(" ");
    const startAt = performance.now();
    slow = [];
    const frames = [];
    let lastF = performance.now();
    let on = true;
    (function f(t) {
      frames.push(t - lastF);
      lastF = t;
      if (on) requestAnimationFrame(f);
    })(lastF);
    pi({ type: "agent_start" });
    pi({ type: "message_start", message: { role: "assistant", content: [] } });
    pi({ type: "message_update", assistantMessageEvent: { type: "thinking_start", contentIndex: 0 } });
    let n = 0;
    let idx = 1;
    let tool = 0;
    const typing = [];
    const tabs = [];
    while (performance.now() - startAt < 25000) {
      n++;
      if (n < 40) pi({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: words[n % words.length] + " " } });
      else {
        if (n === 40) pi({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: idx } });
        pi({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: idx, delta: words[n % words.length] + (n % 60 === 0 ? "\n\n- " : " ") } });
      }
      if (n % 120 === 0) {
        tool++;
        const id = `bench-${tool}`;
        pi({ type: "tool_execution_start", toolCallId: id, toolName: "bash", args: { command: `echo step ${tool}` } });
        pi({ type: "tool_execution_end", toolCallId: id, toolName: "bash", result: { content: [{ type: "text", text: `step ${tool}\n`.repeat(20) }] }, durationMs: 40 });
      }
      const t = performance.now() - startAt;
      if (t > 8000 && tabs.length === 0) tabs.push(openTab("mail", "mailview").then(() => openTab("chat", "hist")));
      if (t > 12000 && t < 16000 && n % 8 === 0) {
        const box = document.getElementById("input");
        const t0 = performance.now();
        box.value += "a";
        box.dispatchEvent(new Event("input", { bubbles: true }));
        typing.push(nextFrame().then(() => performance.now() - t0));
      }
      await new Promise((r) => setTimeout(r, 25));
    }
    on = false;
    await Promise.all(tabs);
    const typed = await Promise.all(typing);
    document.getElementById("input").value = "";
    const sorted = frames.slice(1).sort((a, b) => a - b);
    const pct = (p) => Math.round(sorted[Math.floor(sorted.length * p)] || 0);
    say("replay", { events: n, seconds: 25, frames: frames.length, fps: Math.round(frames.length / 25), p50: pct(0.5), p95: pct(0.95), max: Math.round(sorted.at(-1) || 0), over50: sorted.filter((x) => x > 50).length, typedP50: Math.round(typed.sort((a, b) => a - b)[Math.floor(typed.length / 2)] || 0), typedMax: Math.round(Math.max(0, ...typed)) });
  }
  }
})();
