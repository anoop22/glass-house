// Going deep from the message box (Stage 15, DR-3). A tap on send sends as always. Holding it
// with words in the box opens a plain slider just above the box: 15, 30 and 60 minutes, and a
// dotted stretch past 60 that means exhaustive (Anoop, 23 Nov: a normal slider, not the arcs of
// mock-up 1). Sliding the finger while still holding moves it; letting go leaves it open, where it
// can be dragged or tapped like any slider. Send then starts the research; a tap anywhere else, or
// Escape, closes it. While it works the stop button is a ring that empties with the time left, and
// a page beside it asks for the report now.
const HOLD_MS = 420;
const STOPS = [
  { minutes: 15, effort: "deep", label: "15" },
  { minutes: 30, effort: "deep", label: "30" },
  { minutes: 60, effort: "deep", label: "60" },
  { minutes: 60, effort: "exhaustive", label: "" },
];

export function initDeep({ $, start, ask }) {
  const send = $("send");
  const box = $("composer");
  const panel = document.createElement("div");
  panel.id = "deeppanel";
  panel.hidden = true;
  panel.innerHTML = `<div class="dtrack"><i class="dfill"></i><i class="dfar"></i>${STOPS.map((s, i) => `<b class="dstop" data-i="${i}" style="left:${(i / (STOPS.length - 1)) * 100}%"><span>${s.label}</span></b>`).join("")}<i class="dthumb"></i></div>`;
  box.appendChild(panel);
  const track = panel.querySelector(".dtrack");

  let value = 0;
  let timer = null;
  let holding = false;
  let startX = 0;
  let moved = false;
  const words = () => $("input").value.trim();
  const isOpen = () => !panel.hidden;

  const set = (v) => {
    value = Math.max(0, Math.min(STOPS.length - 1, v));
    const pct = (value / (STOPS.length - 1)) * 100;
    panel.style.setProperty("--at", `${pct}%`);
    panel.classList.toggle("far", STOPS[value].effort === "exhaustive");
    for (const el of panel.querySelectorAll(".dstop")) el.classList.toggle("on", Number(el.dataset.i) === value);
  };
  const fromX = (x) => {
    const r = track.getBoundingClientRect();
    return Math.round(((x - r.left) / r.width) * (STOPS.length - 1));
  };
  const open = () => {
    panel.hidden = false;
    box.classList.add("deep");
    set(value);
    navigator.vibrate?.(8);
  };
  const close = () => {
    panel.hidden = true;
    box.classList.remove("deep");
  };

  send.addEventListener("pointerdown", (e) => {
    if (!words() || send.disabled || isOpen()) return;
    holding = false;
    moved = false;
    startX = e.clientX;
    send.setPointerCapture?.(e.pointerId);
    timer = setTimeout(() => {
      holding = true;
      set(0);
      open();
    }, HOLD_MS);
  });
  send.addEventListener("pointermove", (e) => {
    if (!holding) return;
    if (!moved && Math.abs(e.clientX - startX) < 10) return;
    moved = true;
    set(fromX(e.clientX));
  });
  send.addEventListener("pointerup", () => {
    clearTimeout(timer);
    if (!holding) return; // a tap: the click decides
    holding = false;
    send.dataset.held = "1"; // the click that follows a hold sends nothing
    setTimeout(() => delete send.dataset.held, 400);
  });
  send.addEventListener("pointercancel", () => {
    clearTimeout(timer);
    holding = false;
  });
  send.addEventListener("contextmenu", (e) => holding && e.preventDefault());

  // the slider itself, once open: drag or tap it like any slider
  let dragging = false;
  track.addEventListener("pointerdown", (e) => {
    dragging = true;
    track.setPointerCapture?.(e.pointerId);
    set(fromX(e.clientX));
  });
  track.addEventListener("pointermove", (e) => dragging && set(fromX(e.clientX)));
  track.addEventListener("pointerup", () => (dragging = false));
  // a tap anywhere outside the slider and send closes it
  document.addEventListener("pointerdown", (e) => {
    if (isOpen() && !panel.contains(e.target) && !send.contains(e.target)) close();
  });
  document.addEventListener("keydown", (e) => {
    if (!isOpen()) return;
    if (e.key === "Escape") close();
    if (e.key === "ArrowRight") set(value + 1);
    if (e.key === "ArrowLeft") set(value - 1);
  });

  $("reportnow").onclick = () => ask();

  // send, while the slider is open, starts the research with what it shows
  return {
    claim({ click = false } = {}) {
      // the click a browser sends at the end of a hold is not a send
      if (click && send.dataset.held) return true;
      if (!isOpen()) return false;
      const s = STOPS[value];
      close();
      if (words()) start(words(), { minutes: s.minutes, effort: s.effort });
      return true;
    },
  };
}
