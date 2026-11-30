// The left side of the window: its computer's screen, live, through noVNC. When the computer is
// off the pane is quiet with a power symbol; pressing it starts the computer. Each change of
// state is also passed to the Mac app, which shows the house's chat only while it is up.
import RFB from "/novnc/core/rfb.js";
import keysyms from "/novnc/core/input/keysymdef.js";

// Pixel order. noVNC asks the server for red-green-blue and decodes as if it got it, but the VM's
// VNC server (Apple's Virtualization, since the guest's 26.7.3 update) ignores that request and
// sends its own order, announced in ServerInit as blue-green-red: red showed as blue. So ask for
// the order the server announces (a server that obeys and one that ignores then send the same
// bytes) and turn decoded pixels round when that order is not noVNC's own.
let serverOrder = null; // { red, blue } shifts from the latest ServerInit
const negotiate = RFB.prototype._negotiateServerInit;
RFB.prototype._negotiateServerInit = function () {
  if (!this._sock.rQwait("server initialization", 24)) {
    const b = this._sock.rQpeekBytes(24);
    serverOrder = { red: b[14], blue: b[16] };
    this._swapRB = b[4] === 32 && b[14] === 16 && b[16] === 0;
  }
  return negotiate.call(this);
};
const pixelFormat = RFB.messages.pixelFormat;
RFB.messages.pixelFormat = function (sock, depth, trueColor) {
  if (!(depth === 24 && serverOrder?.red === 16 && serverOrder?.blue === 0)) return pixelFormat(sock, depth, trueColor);
  sock.sQpush8(0); sock.sQpush8(0); sock.sQpush8(0); sock.sQpush8(0);
  sock.sQpush8(32); sock.sQpush8(24); sock.sQpush8(0); sock.sQpush8(trueColor ? 1 : 0);
  sock.sQpush16(255); sock.sQpush16(255); sock.sQpush16(255);
  sock.sQpush8(16); sock.sQpush8(8); sock.sQpush8(0);
  sock.sQpush8(0); sock.sQpush8(0); sock.sQpush8(0);
  sock.flush();
};
// Pictures decoded from the server's own pixels (not JPEG or video, which carry their colours)
// reach the canvas through fillRect and blitImage.
function turnPixels(client) {
  const d = client._display;
  const fill = d.fillRect.bind(d);
  const blit = d.blitImage.bind(d);
  // the display replays queued pictures through these same two with fromQueue set: turned already
  d.fillRect = (x, y, w, h, c, fromQueue) =>
    fill(x, y, w, h, client._swapRB && !fromQueue ? [c[2], c[1], c[0]] : c, fromQueue);
  d.blitImage = (x, y, w, h, arr, offset, fromQueue) => {
    if (!client._swapRB || fromQueue) return blit(x, y, w, h, arr, offset, fromQueue);
    const out = arr.slice(offset, offset + w * h * 4);
    for (let i = 0; i < out.length; i += 4) { const r = out[i]; out[i] = out[i + 2]; out[i + 2] = r; }
    return blit(x, y, w, h, out, 0);
  };
}

const screen = document.getElementById("screen");
const power = document.getElementById("power");
let state = { state: "unknown" };
let rfb = null;
let password = null;
let retry = null;

// The app also hears the screen's size, so a phone can give the picture its own shape.
const tellApp = (s) =>
  window.webkit?.messageHandlers?.computer?.postMessage({ ...s, width: rfb?._fbWidth || screenInfo?.width || null, height: rfb?._fbHeight || screenInfo?.height || null });
// On a touch screen the computer is small and watched; a stray touch should not click inside it.
const watchOnly = matchMedia("(pointer: coarse)").matches;

function show() {
  const s = state.state;
  const live = !!rfb || !!glassFrame;
  const now = s === "stopped" ? "stopped"
    : !live && (s === "starting" || s === "going back") ? "waking"
    : s === "stopping" || s === "going back" ? "away" : "";
  // full size on a phone: watched (a pinch zooms) until the hand gives him control
  document.body.className = [now, watchOnly && touchOn && "watching", control && "control"].filter(Boolean).join(" ");
  power.disabled = s !== "stopped";
}

// Its screen as video (Stage 23). On the Mac Studio the screen helper encodes the screen as H.264 and the
// keeper serves it at /stream; here the browser's own video decoder plays it into noVNC's canvas, and
// noVNC stops asking Screen Sharing for pictures. The pointer, the keys and the scaling stay noVNC's.
// If the video stops, pictures come through VNC again by themselves.
let videoOn = false; // frames are being drawn from the video
let video = null; // { ws, decoder }
let videoRetry = null;
let screenInfo = null;
const askFrames = RFB.messages.fbUpdateRequest;
RFB.messages.fbUpdateRequest = (...a) => {
  if (!videoOn) askFrames(...a);
};
const bytesOf = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
function startVideo() {
  if (video || !rfb || !screenInfo?.video || typeof VideoDecoder === "undefined") return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${proto}://${location.host}/stream`);
  ws.binaryType = "arraybuffer";
  const v = (video = { ws, decoder: null, needKey: true });
  const draw = (frame) => {
    const r = rfb;
    if (r && video === v && r._fbWidth) {
      r._display.drawImage(frame, 0, 0, frame.displayWidth, frame.displayHeight, 0, 0, r._fbWidth, r._fbHeight);
      r._display.flip();
      videoOn = true;
    }
    frame.close();
  };
  ws.onmessage = (e) => {
    const d = new DataView(e.data);
    const kind = d.getUint8(0);
    const body = new Uint8Array(e.data, 9);
    if (kind === 1) {
      const c = JSON.parse(new TextDecoder().decode(body));
      v.decoder?.close?.();
      v.decoder = new VideoDecoder({ output: draw, error: (err) => stopVideo(`decoder: ${err.message}`) });
      v.decoder.configure({ codec: c.codec, codedWidth: c.width, codedHeight: c.height, description: bytesOf(c.description), optimizeForLatency: true });
      v.needKey = true;
      return;
    }
    if (!v.decoder || v.decoder.state !== "configured") return;
    // behind (a slow link): drop to the next key frame rather than fall further back
    if (kind === 3 && (v.needKey || v.decoder.decodeQueueSize > 6)) {
      v.needKey = true;
      return;
    }
    if (kind === 2) v.needKey = false;
    v.decoder.decode(new EncodedVideoChunk({ type: kind === 2 ? "key" : "delta", timestamp: Number(d.getBigUint64(1)), data: body }));
  };
  ws.onclose = () => stopVideo("closed");
}
function stopVideo(why) {
  const v = video;
  if (!v) return;
  video = null;
  try {
    v.ws.close();
  } catch {}
  try {
    v.decoder?.close();
  } catch {}
  const was = videoOn;
  videoOn = false;
  // pictures through VNC again, starting with a whole screen
  if (was && rfb?._fbWidth) askFrames(rfb._sock, false, 0, 0, rfb._fbWidth, rfb._fbHeight);
  console.log("screen video stopped:", why);
  clearTimeout(videoRetry);
  if (rfb && !document.hidden) videoRetry = setTimeout(startVideo, 3000);
}

// Its screen through Glass (glassdesk.dev, Stage 23): on the Mac Studio a Glass host streams the screen
// as hardware H.264 over WebTransport and takes the pointer and keys back, about 20 ms behind, with no
// VNC at all. When the keeper names a Glass viewer, the pane shows it in a frame; Glass lets in devices
// on his tailnet by their Tailscale identity. This page still tells the app the computer's state.
let glassFrame = null;
function showGlass(url) {
  if (!glassFrame) {
    glassFrame = document.createElement("iframe");
    glassFrame.id = "glass";
    glassFrame.allow = "fullscreen; clipboard-read; clipboard-write; autoplay";
    glassFrame.src = url;
    document.getElementById("view").appendChild(glassFrame);
    // Keys go to the frame that has focus. In the app's web view a click into the frame moves the
    // pointer but left the keys with this page (26 Nov: mouse worked, keyboard did not), so the frame
    // is given focus when it loads and whenever this pane is focused or shown again.
    const focusGlass = () => (!watchOnly || control) && glassFrame?.contentWindow?.focus();
    glassFrame.addEventListener("load", focusGlass);
    window.addEventListener("focus", focusGlass);
    document.addEventListener("visibilitychange", () => !document.hidden && focusGlass());
    document.addEventListener("pointerdown", focusGlass, true);
  }
  screen.hidden = true;
  show();
  tellApp(state);
}

async function connectScreen() {
  if (rfb || document.hidden || !["starting", "running"].includes(state.state)) return;
  screenInfo ??= await (await fetch("/api/screen")).json();
  if (screenInfo.glass) return showGlass(screenInfo.glass);
  password ??= screenInfo.password;
  const ws = location.protocol === "https:" ? "wss" : "ws";
  rfb = new RFB(screen, `${ws}://${location.host}/vnc`, { credentials: { password } });
  // The page holds a VNC password and nothing else. macOS Screen Sharing (the Mac Studio, Stage 23) lists
  // Apple's own sign-in (type 30, which wants a macOS user name and password) before the VNC password
  // (type 2), and noVNC takes the first type it knows, so it never got to use the password. Leaving
  // Apple's sign-in out makes it pick the VNC password; lume offers only that, so nothing changes there.
  // Set before the socket opens, so it holds for the negotiation.
  const knows = rfb._isSupportedSecurityType.bind(rfb);
  rfb._isSupportedSecurityType = (type) => type !== 30 && knows(type);
  window.rfb = rfb; // for checking from the browser console
  turnPixels(rfb);
  rfb.scaleViewport = true;
  rfb.resizeSession = false;
  rfb.focusOnClick = true;
  rfb.background = "transparent";
  rfb.viewOnly = watchOnly && !(touchOn && control);
  rfb.addEventListener("connect", () => {
    startVideo();
    show();
    tellApp(state);
  });
  rfb.addEventListener("credentialsrequired", () => rfb.sendCredentials({ password }));
  rfb.addEventListener("disconnect", () => {
    stopVideo("the screen disconnected");
    rfb = null;
    show();
    if (document.hidden) return; // put away: connect again when shown
    // early in a boot the VNC server may not answer yet; try again while it is meant to be up
    clearTimeout(retry);
    retry = setTimeout(connectScreen, 1500);
  });
}

let es = null;
function stream() {
  es?.close();
  es = new EventSource("/api/computer/stream");
  es.onmessage = (e) => {
    state = JSON.parse(e.data);
    tellApp(state);
    show();
    if (state.state === "stopped" && rfb) rfb.disconnect();
    connectScreen();
  };
}

power.addEventListener("click", () => {
  state = { ...state, state: "starting" };
  show();
  fetch("/api/computer/start", { method: "POST" });
});

// Back from being put away (a phone): a fresh state stream, and the screen again if it dropped.
let hiddenAt = 0;
// Put away, the screen lets go of its connection: a phone frozen by iOS would otherwise hold a
// stale one to the VM's VNC server (see the keeper's note on the crash this caused).
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    clearTimeout(retry);
    rfb?.disconnect();
  } else {
    if (es.readyState !== EventSource.OPEN || Date.now() - hiddenAt > 5000) stream();
    connectScreen();
  }
});

stream();
// the apps call this when the device wakes: a fresh state stream, and the screen again if it dropped
window.glassHouseResync = () => {
  stream();
  connectScreen();
};

// The phone's full-size screen (Stage 12, OL-5): the app makes it touchable while it is open full
// size (a tap is a click in its computer), and a keyboard button puts the phone's keyboard on it.
// A web page can bring up the phone's keyboard only from a tap inside itself, so the button is here.
const keyb = document.getElementById("keyb");
const keys = document.getElementById("keys");
let touchOn = false;
let control = false;
window.glassHouseScreen = {
  touch(on) {
    touchOn = !!on;
    // opened full size: watched, at its whole size; closed: control ends
    control = false;
    zoom.reset();
    held();
  },
};
// what control lets through: the computer's own pointer and keys, and the phone's keyboard button
function held() {
  if (rfb) rfb.viewOnly = watchOnly && !(touchOn && control);
  // the keyboard button types through VNC; Glass has its own in its toolbar
  keyb.hidden = !(watchOnly && touchOn && control && rfb);
  if (!control) keys.blur();
  hand.setAttribute("aria-pressed", String(control));
  hand.setAttribute("aria-label", control ? "Give back control" : "Take control");
  show();
}
const hand = document.getElementById("hand");
hand.addEventListener("click", () => {
  control = !control;
  held();
  if (control) glassFrame?.contentWindow?.focus();
});
// put away, it goes back to being watched: a phone in a pocket should not hold the computer
document.addEventListener("visibilitychange", () => {
  if (document.hidden && control) {
    control = false;
    held();
  }
});

// Zoom (29 Nov, his ask: "the way we zoom in a picture using thumb and index finger"). Full size on a
// phone the screen is about a quarter of its size; while it is watched, two fingers zoom it about the
// point between them, one finger moves it once zoomed, and a double tap zooms in there or back out. The
// zoom stays when he takes control, so a tap lands where he sees it (the browser maps a touch through
// the zoom into the screen's own frame). While the fingers move it is a quick magnification; when they
// lift the frame is made that much bigger, so Glass sends a sharper picture (it sizes the video to the
// viewer: 640x360 for the 430-point frame, 1280x720 for one 2.5 times that, measured 29 Nov).
const zoom = (() => {
  const lens = document.getElementById("lens");
  const MAX = 6;
  let s = 1;
  let tx = 0;
  let ty = 0;
  const target = () => glassFrame || screen;
  const view = document.getElementById("view");
  const clamp = () => {
    s = Math.min(MAX, Math.max(1, s));
    const w = view.clientWidth;
    const h = view.clientHeight;
    tx = Math.min(0, Math.max(w - w * s, tx));
    ty = Math.min(0, Math.max(h - h * s, ty));
  };
  let sized = 1; // the zoom the frame is laid out at
  let settle = null;
  const apply = (smooth = false) => {
    clamp();
    const t = target();
    clearTimeout(settle);
    t.style.transition = smooth ? "transform .22s ease" : "";
    t.style.transform = s === 1 && sized === 1 ? "" : `translate(${tx}px, ${ty}px) scale(${s / sized})`;
  };
  // the frame laid out at the zoom it shows (no magnification left)
  const commit = () => {
    const t = target();
    sized = s;
    t.style.transition = "";
    t.style.width = s === 1 ? "" : `${view.clientWidth * s}px`;
    t.style.height = s === 1 ? "" : `${view.clientHeight * s}px`;
    t.style.transform = s === 1 ? "" : `translate(${tx}px, ${ty}px)`;
  };
  const touches = new Map();
  let start = null; // the gesture's start: the zoom then and its fingers
  let lastTap = null;
  const begin = () => {
    const ps = [...touches.values()];
    const mid = ps.length > 1 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0];
    const dist = ps.length > 1 ? Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) : 0;
    start = { s, tx, ty, mid, dist, n: Math.max(ps.length, start?.n || 0), moved: start?.moved || false, at: start?.at ?? performance.now() };
  };
  lens.addEventListener("pointerdown", (e) => {
    lens.setPointerCapture(e.pointerId);
    if (!touches.size) start = null; // a new gesture
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    begin();
  });
  lens.addEventListener("pointermove", (e) => {
    if (!touches.has(e.pointerId) || !start) return;
    touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const ps = [...touches.values()];
    const mid = ps.length > 1 ? { x: (ps[0].x + ps[1].x) / 2, y: (ps[0].y + ps[1].y) / 2 } : ps[0];
    if (Math.hypot(mid.x - start.mid.x, mid.y - start.mid.y) > 6) start.moved = true;
    // the point of the screen under the fingers at the start stays under them
    const cx = (start.mid.x - start.tx) / start.s;
    const cy = (start.mid.y - start.ty) / start.s;
    if (ps.length > 1 && start.dist > 0) {
      s = start.s * (Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y) / start.dist);
      start.moved = true;
    }
    s = Math.min(MAX, Math.max(1, s));
    tx = mid.x - cx * s;
    ty = mid.y - cy * s;
    apply();
  });
  const end = (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.delete(e.pointerId);
    const was = start;
    if (touches.size) return begin(); // a finger lifted mid-pinch: carry on with the one left
    start = null;
    if (was?.moved) commit();
    if (!was || was.moved || was.n > 1 || performance.now() - was.at > 300) return (lastTap = null);
    // a tap: two in a row zoom in about that point, or back out to the whole screen
    const now = { x: e.clientX, y: e.clientY, at: performance.now() };
    if (lastTap && now.at - lastTap.at < 320 && Math.hypot(now.x - lastTap.x, now.y - lastTap.y) < 30) {
      lastTap = null;
      if (s > 1.05) {
        s = 1;
        tx = 0;
        ty = 0;
      } else {
        const to = 2.5;
        tx = now.x - ((now.x - tx) / s) * to;
        ty = now.y - ((now.y - ty) / s) * to;
        s = to;
      }
      apply(true);
      settle = setTimeout(commit, 240);
    } else lastTap = now;
  };
  lens.addEventListener("pointerup", end);
  lens.addEventListener("pointercancel", end);
  addEventListener("resize", () => (apply(), commit()));
  // the web view's own page zoom stays out of it while the screen is watched
  document.addEventListener("gesturestart", (e) => document.body.classList.contains("watching") && e.preventDefault());
  return {
    reset() {
      s = 1;
      tx = 0;
      ty = 0;
      touches.clear();
      start = null;
      apply();
      commit();
    },
    get scale() {
      return s;
    },
  };
})();
const press = (sym) => {
  rfb?.sendKey(sym, null, true);
  rfb?.sendKey(sym, null, false);
};
keyb.addEventListener("click", () => keys.focus());
keys.addEventListener("beforeinput", (e) => {
  e.preventDefault();
  if (!rfb || !touchOn) return;
  if (e.inputType === "insertText" || e.inputType === "insertReplacementText") for (const ch of e.data || "") press(keysyms.lookup(ch.codePointAt(0)));
  else if (e.inputType === "deleteContentBackward") press(0xff08);
  else if (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph") press(0xff0d);
});
