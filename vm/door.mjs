// The door: how a phone reaches the house. The keeper's other two ports (screen 4871, chat 4872)
// answer only this Mac (127.0.0.1, Host checked). The door (127.0.0.1:4873) is what `tailscale
// serve` hands to the tailnet, so every request through it must carry the pairing token, checked
// here, whoever sends it: other people's phones may be on the same tailnet.
//
// The token is made once and kept in a file on the Mac (0600). It never appears on a screen or in
// a URL. A phone gets it by pairing: the Mac shows a six-digit code (Computer > Pair a Phone),
// good for one use and five minutes; the phone sends the code once and is given the token, which
// it keeps in its keychain and sends as a cookie (pages, event streams and the screen's websocket
// all carry it) or an Authorization header. Deleting the token file un-pairs every phone.
import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const COOKIE = "glasshouse";
const CODE_LIFE = 5 * 60 * 1000;
const CODE_TRIES = 5;

export function loadToken(file) {
  try {
    const t = readFileSync(file, "utf8").trim();
    if (t.length >= 32) return t;
  } catch {}
  const t = randomBytes(32).toString("base64url");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, t + "\n", { mode: 0o600 });
  chmodSync(file, 0o600);
  return t;
}

const same = (a, b) => {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && timingSafeEqual(x, y);
};

// What a request presents: "Authorization: Bearer <token>" or the cookie.
export function presented(headers) {
  const auth = /^Bearer\s+(\S+)$/i.exec(headers.authorization || "");
  if (auth) return auth[1];
  for (const part of String(headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return decodeURIComponent(v.join("="));
  }
  return null;
}

export class Door {
  // tokenFile: where the token lives; now: a clock, for tests
  constructor(tokenFile, now = Date.now) {
    this.tokenFile = tokenFile;
    this.now = now;
    this.code = null; // { code, until, tries }
  }

  // Read every time, so deleting the file (un-pairing) takes effect without a restart.
  token() {
    return existsSync(this.tokenFile) ? loadToken(this.tokenFile) : null;
  }

  allowed(headers) {
    const t = this.token();
    return !!t && same(presented(headers), t);
  }

  // A fresh one-time code; any earlier code stops working.
  newCode() {
    loadToken(this.tokenFile);
    this.code = { code: String(randomInt(0, 1e6)).padStart(6, "0"), until: this.now() + CODE_LIFE, tries: 0 };
    return { code: this.code.code, expires: new Date(this.code.until).toISOString() };
  }

  // The code for the token, once. Wrong guesses use up the code's tries, so guessing six digits
  // has at most five chances per code shown on the Mac.
  pair(code) {
    const c = this.code;
    if (!c || this.now() > c.until) return null;
    if (!same(String(code ?? "").trim(), c.code)) {
      if (++c.tries >= CODE_TRIES) this.code = null;
      return null;
    }
    this.code = null;
    return this.token();
  }
}
