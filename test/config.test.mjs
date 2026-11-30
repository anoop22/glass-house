import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveHost } from "../house/config.mjs";

const nets = {
  lo0: [{ family: "IPv4", internal: true, address: "127.0.0.1" }],
  en1: [{ family: "IPv4", internal: false, address: "8.8.4.4" }],
  en0: [{ family: "IPv6", internal: false, address: "fe80::1" }, { family: "IPv4", internal: false, address: "192.168.64.7" }],
};

test("private picks the machine's own private IPv4 address, never a public one", () => {
  assert.equal(resolveHost("private", nets), "192.168.64.7");
  assert.equal(resolveHost("private", { en1: nets.en1, lo0: nets.lo0 }), null);
});

test("a literal address is used as given; the default stays loopback", () => {
  assert.equal(resolveHost("10.0.0.2", nets), "10.0.0.2");
  assert.equal(resolveHost(undefined, nets), "127.0.0.1");
});
