// The key that signs Anoop's yes to an action held as him (house/actgate.mjs). It lives on his Mac
// only: the keeper signs with the private half when his answer passes through it from his page,
// and its computer checks with the public half, which vm/deploy.sh copies in. A yes written into a
// card's file from inside its computer has no signature, so it lets nothing through.
//   node vm/actkey.mjs     makes the key if there is none, and prints where the public half is
import { createPrivateKey, generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { vmConfig } from "./lume.mjs";

export function ensureKey(file) {
  if (!existsSync(file)) {
    mkdirSync(dirname(file), { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
    writeFileSync(file + ".pub", publicKey.export({ type: "spki", format: "pem" }));
  }
  return file + ".pub";
}

export function signYes(file, text) {
  ensureKey(file);
  return sign(null, Buffer.from(text), createPrivateKey(readFileSync(file))).toString("base64");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(ensureKey(vmConfig().actKey));
