// Apple push to Anoop's iPhone (SF-7), sent by the keeper on his Mac. Nothing about push lives in
// its computer: the house only writes notices (house/wake.mjs); the keeper reads them and sends.
//
//   <data>/apns/AuthKey_<KEYID>.p8   the key he made on developer.apple.com (docs/push-key.md)
//   <data>/apns/team-id              his team (YOUR_TEAM_ID)
//   <data>/apns/devices.json         the phone app's push token, sent by the app through the door
//
// A token-based (JWT, ES256) request over HTTP/2, as Apple documents it. A Debug build of the app
// gets a sandbox token, so the sandbox server is used unless the device says "production".
import { connect } from "node:http2";
import { createPrivateKey, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const TOPIC = "com.anoop.glasshouse";
const b64url = (b) => Buffer.from(b).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");

export class Push {
  constructor(dir, log = console.log) {
    this.dir = dir;
    this.log = log;
    this.jwt = null;
    mkdirSync(dir, { recursive: true });
  }

  key() {
    const f = readdirSync(this.dir).find((n) => /^AuthKey_[A-Z0-9]+\.p8$/.test(n));
    if (!f) return null;
    const team = existsSync(join(this.dir, "team-id")) ? readFileSync(join(this.dir, "team-id"), "utf8").trim() : null;
    if (!team) return null;
    return { id: f.slice(8, -3), team, pem: readFileSync(join(this.dir, f), "utf8") };
  }
  ready() {
    return !!this.key() && this.devices().length > 0;
  }
  why() {
    if (!this.key()) return "no push key yet (docs/push-key.md)";
    if (!this.devices().length) return "the phone app has not registered for notices yet";
    return null;
  }

  devices() {
    try {
      return JSON.parse(readFileSync(join(this.dir, "devices.json"), "utf8"));
    } catch {
      return [];
    }
  }
  // The phone app sends its token when iOS gives it one (each launch); one entry per token.
  register({ token, env = "development", name = "" }) {
    if (!/^[0-9a-f]{32,200}$/i.test(String(token))) throw Object.assign(new Error("not a push token"), { status: 400 });
    const list = this.devices().filter((d) => d.token !== token);
    list.push({ token, env: env === "production" ? "production" : "development", name: String(name).slice(0, 80), at: new Date().toISOString() });
    writeFileSync(join(this.dir, "devices.json"), JSON.stringify(list.slice(-3), null, 2) + "\n", { mode: 0o600 });
    return { registered: true };
  }

  // Apple wants a fresh token at most hourly and at least every 20 minutes or so; 40 minutes it is.
  token(k) {
    if (this.jwt && this.jwt.kid === k.id && Date.now() - this.jwt.at < 40 * 60000) return this.jwt.value;
    const iat = Math.floor(Date.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "ES256", kid: k.id }));
    const body = b64url(JSON.stringify({ iss: k.team, iat }));
    const sig = sign("sha256", Buffer.from(`${head}.${body}`), { key: createPrivateKey(k.pem), dsaEncoding: "ieee-p1363" });
    this.jwt = { kid: k.id, at: Date.now(), value: `${head}.${body}.${b64url(sig)}` };
    return this.jwt.value;
  }

  // One notice to every registered phone. Returns what Apple said for each.
  async send({ title, body, session, mail, n }) {
    const k = this.key();
    if (!k) throw new Error(this.why());
    const out = [];
    for (const d of this.devices()) {
      const host = d.env === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com";
      const payload = JSON.stringify({ aps: { alert: { title, body }, sound: "default", "thread-id": "glass-house" }, mail: mail || null, session: session || null, n });
      out.push(await this.one(host, d.token, payload, this.token(k)));
    }
    return out;
  }

  one(host, deviceToken, payload, jwt) {
    return new Promise((resolve) => {
      const c = connect(host);
      c.on("error", (e) => resolve({ ok: false, error: e.message }));
      const req = c.request({
        ":method": "POST",
        ":path": `/3/device/${deviceToken}`,
        authorization: `bearer ${jwt}`,
        "apns-topic": TOPIC,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "content-type": "application/json",
      });
      let status = 0;
      let data = "";
      req.on("response", (h) => (status = h[":status"]));
      req.on("data", (d) => (data += d));
      req.on("end", () => {
        c.close();
        resolve({ ok: status === 200, status, reason: data ? JSON.parse(data).reason : undefined });
      });
      req.on("error", (e) => {
        c.close();
        resolve({ ok: false, error: e.message });
      });
      req.setTimeout(15000, () => req.close());
      req.end(payload);
    });
  }
}
