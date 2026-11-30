// Prints a one-time pairing code for the phone app (the same as Computer > Pair a Phone in the
// Mac app). The code is not the token: it works once, for five minutes.
// Run: node tools/pair.mjs
import { vmConfig } from "../vm/lume.mjs";
const r = await fetch(`http://127.0.0.1:${vmConfig().keeperPort}/api/pair`, { method: "POST" }).catch(() => null);
if (!r?.ok) {
  console.error("The keeper did not answer; is Glass House running?");
  process.exit(1);
}
const { code, expires } = await r.json();
console.log(`${code}  (once, until ${new Date(expires).toLocaleTimeString()})`);
