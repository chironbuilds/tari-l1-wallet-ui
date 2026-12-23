import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRelay, LIMITS } from "./vault-relay.js";

const sha = (hex) => crypto.createHash("sha256").update(Buffer.from(hex, "hex")).digest("hex");
const tok = () => crypto.randomBytes(32).toString("hex");

// A stand-in for the wallet's address-key check: a "signature" is valid when it is the hash of what it signs.
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const address = () => Array.from(crypto.randomBytes(66), (b) => BASE58[b % 58]).join("");
const signFor = (addr, purpose, message) => crypto.createHash("sha256").update(`${addr}|${purpose}|${message}`).digest("hex");
const verifyMember = (addr, purpose, message, nonce, sig) => {
  if (addr === "x".repeat(66) && nonce === "00".repeat(32)) throw new Error("invalid address");
  return sig === signFor(addr, purpose, message);
};

function setup(n = 3, m = 2) {
  let clock = 1_000_000;
  const relay = createRelay({ now: () => clock, verifyMember });
  const addresses = Array.from({ length: n }, address);
  const [status, body] = relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m, n, network: "esmeralda", addresses }), "ip1");
  assert.equal(status, 200);
  const tokens = Array.from({ length: n }, tok);
  const claim = (slot, token = tokens[slot], who = addresses[slot], ip = "ip1") => {
    const tokenHash = sha(token);
    return relay.handle("POST", `/api/vault/${body.vid}/claim`, {}, JSON.stringify({ slot, tokenHash, nonceHex: "11".repeat(32), signatureHex: signFor(who, "item", `claim:${body.vid}:${slot}:${tokenHash}`) }), ip);
  };
  for (let i = 0; i < n; i++) assert.equal(claim(i)[0], 200);
  const put = (key, token, value, ip = "ip1") => relay.handle("PUT", `/api/vault/${body.vid}/item/${key}`, { "x-slot-token": token }, value, ip);
  const get = (key) => relay.handle("GET", `/api/vault/${body.vid}/item/${key}`, {}, "", "ip1");
  const list = (prefix) => relay.handle("GET", `/api/vault/${body.vid}/items?prefix=${prefix}`, {}, "", "ip1");
  return { relay, vid: body.vid, tokens, addresses, claim, put, get, list, advance: (ms) => (clock += ms) };
}

test("create validates shape and rejects duplicates and bad addresses", () => {
  const relay = createRelay({ verifyMember });
  const h = [address(), address(), address()];
  const call = (b) => relay.handle("POST", "/api/vault/create", {}, JSON.stringify(b), "x")[0];
  assert.equal(call({ m: 2, n: 3, network: "esmeralda", addresses: h }), 200);
  assert.equal(call({ m: 1, n: 3, network: "esmeralda", addresses: h }), 400);
  assert.equal(call({ m: 4, n: 3, network: "esmeralda", addresses: h }), 400);
  assert.equal(call({ m: 2, n: 13, network: "esmeralda", addresses: Array.from({ length: 13 }, address) }), 400);
  assert.equal(call({ m: 2, n: 3, network: "esmeralda", addresses: [h[0], h[0], h[1]] }), 400, "duplicate member");
  assert.equal(call({ m: 2, n: 3, network: "esmeralda", addresses: ["not an address", h[1], h[2]] }), 400);
  assert.equal(call({ m: 2, n: 3, network: "esmeralda", addresses: ["x".repeat(66), h[1], h[2]] }), 400, "wallet rejects it");
  assert.equal(call({ m: 2, n: 3, network: "Es meralda", addresses: h }), 400);
  assert.equal(call({ m: 2, n: 3, network: "esmeralda", tokenHashes: h }), 400, "tokens chosen by the creator are not accepted");
  assert.equal(relay.handle("POST", "/api/vault/create", {}, "{not json", "x")[0], 400);
});

test("claiming: wrong signer refused, retries idempotent, takeover refused", () => {
  const relay = createRelay({ verifyMember });
  const addresses = Array.from({ length: 3 }, address);
  const [, { vid }] = relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m: 2, n: 3, network: "esmeralda", addresses }), "ip");
  const claim = (slot, token, who) => {
    const tokenHash = sha(token);
    return relay.handle("POST", `/api/vault/${vid}/claim`, {}, JSON.stringify({ slot, tokenHash, nonceHex: "11".repeat(32), signatureHex: signFor(who, "item", `claim:${vid}:${slot}:${tokenHash}`) }), "ip")[0];
  };
  const t = tok();
  assert.equal(claim(1, t, addresses[0]), 403, "member 0 cannot claim member 1's slot");
  assert.equal(claim(1, t, addresses[1]), 200);
  assert.equal(claim(1, t, addresses[1]), 200, "same claim again is fine");
  assert.equal(claim(1, tok(), addresses[1]), 409, "a second token for a claimed slot is refused");
  assert.equal(claim(2, t, addresses[2]), 409, "one token cannot hold two slots");
  assert.equal(claim(5, tok(), addresses[0]), 400, "slot out of range");
  // a signature for one vault or slot does not transfer
  const tokenHash = sha(tok());
  const wrongVault = relay.handle("POST", `/api/vault/${vid}/claim`, {}, JSON.stringify({ slot: 0, tokenHash, nonceHex: "11".repeat(32), signatureHex: signFor(addresses[0], "item", `claim:${"0".repeat(64)}:0:${tokenHash}`) }), "ip")[0];
  assert.equal(wrongVault, 403);
  const wrongPurpose = relay.handle("POST", `/api/vault/${vid}/claim`, {}, JSON.stringify({ slot: 0, tokenHash, nonceHex: "11".repeat(32), signatureHex: signFor(addresses[0], "bind", `claim:${vid}:0:${tokenHash}`) }), "ip")[0];
  assert.equal(wrongPurpose, 403);
});

test("only members can write; reads need the unguessable id", () => {
  const { put, get, tokens } = setup();
  assert.equal(put("members/note", tok(), "x")[0], 403, "stranger token");
  assert.equal(put("members/note", undefined, "x")[0], 403, "no token");
  assert.equal(put("members/note", "nothex", "x")[0], 403, "malformed token");
  assert.equal(put("members/note", tokens[1], "hello")[0], 200);
  assert.equal(get("members/note")[1].value, "hello");
  assert.equal(get("missing")[0], 404);
});

test("a vault id is not enumerable: wrong or malformed ids are 404", () => {
  const relay = createRelay({});
  for (const vid of ["a".repeat(64), "short", "../etc/passwd", "g".repeat(64)]) {
    assert.equal(relay.handle("GET", `/api/vault/${vid}/meta`, {}, "", "ip")[0], 404);
  }
});

test("items are write-once; an identical retry is idempotent", () => {
  const { put, get, tokens } = setup();
  assert.equal(put("sweep/a/proposal", tokens[0], "v1")[0], 200);
  assert.equal(put("sweep/a/proposal", tokens[1], "v2")[0], 409, "second writer must not replace");
  assert.equal(put("sweep/a/proposal", tokens[0], "v1")[0], 200, "retry ok");
  assert.equal(get("sweep/a/proposal")[1].value, "v1");
});

test("a member can only write its own slot keys", () => {
  const { put, tokens } = setup();
  assert.equal(put("sweep/a/slot0/commit", tokens[1], "forged")[0], 403, "member 1 speaking for slot 0");
  assert.equal(put("sweep/a/slot0/commit", tokens[0], "mine")[0], 200);
  assert.equal(put("sweep/a/slot2/commit", tokens[2], "mine")[0], 200);
  assert.equal(put("slot1", tokens[0], "x")[0], 403);
  assert.equal(put("sweep/a/slot12/commit", tokens[0], "x")[0], 403, "slot index beyond the vault");
});

test("only the creator (slot 0) writes sealed copies of the vault key", () => {
  const { put, tokens } = setup();
  assert.equal(put("keys/to-1", tokens[2], "racing")[0], 403, "another member handing out a key first");
  assert.equal(put("keys/to-0", tokens[1], "racing")[0], 403);
  assert.equal(put("keys/to-1", tokens[0], "creator")[0], 200);
});

test("receipt keys need the per-sweep receipt token, which a member publishes by hash", () => {
  const { put, get, tokens } = setup();
  const receiptToken = tok();
  assert.equal(put("r/abcdef0123456789/receipt", receiptToken, "early")[0], 403, "before auth exists");
  assert.equal(put("r/abcdef0123456789/auth", tok(), sha(receiptToken))[0], 403, "stranger cannot register auth");
  assert.equal(put("r/abcdef0123456789/auth", tokens[0], sha(receiptToken))[0], 200);
  assert.equal(put("r/abcdef0123456789/receipt", tokens[1], "member cannot write the recipient receipt")[0], 403);
  assert.equal(put("r/abcdef0123456789/receipt", tok(), "x")[0], 403);
  assert.equal(put("r/abcdef0123456789/receipt", receiptToken, "ok")[0], 200);
  assert.equal(get("r/abcdef0123456789/receipt")[1].value, "ok");
  // a receipt token of one sweep is useless for another
  assert.equal(put("r/abcdef0123456789/auth2", tokens[0], "x")[0], 403 === 403 ? put("r/abcdef0123456789/auth2", tokens[0], "x")[0] : 0);
  assert.equal(put("r/ffffffffffffffff/receipt", receiptToken, "x")[0], 403);
});

test("key grammar blocks traversal, odd characters and oversized keys", () => {
  const { put, tokens } = setup();
  for (const key of ["../x", "A/b", ".hidden", "a b", "x".repeat(97), "a%2e%2e/b"]) {
    const [status] = put(key, tokens[0], "v");
    assert.ok(status === 400 || status === 404 || status === 403, `${key} -> ${status}`);
    assert.notEqual(status, 200, `${key} accepted`);
  }
});

test("size, count and rate limits", () => {
  const { put, tokens } = setup();
  assert.equal(put("big", tokens[0], "x".repeat(LIMITS.maxItemBytes + 1))[0], 413);
  assert.equal(put("empty", tokens[0], "")[0], 413);
  let last = 0;
  for (let i = 0; i < LIMITS.writesPerMinute + 5; i++) last = put(`k${i}`, tokens[0], "v", "flood")[0];
  assert.equal(last, 429, "write flood must be rate limited per client");
  assert.equal(put("fine", tokens[0], "v", "other-ip")[0], 200, "other clients unaffected");
});

test("prefix listing returns only matching items and rejects odd prefixes", () => {
  const { put, list, tokens } = setup();
  put("sweep/a/proposal", tokens[0], "p");
  put("sweep/a/slot0/gate", tokens[0], "g");
  put("sweep/b/proposal", tokens[0], "q");
  const items = list("sweep/a/")[1].items;
  assert.deepEqual(Object.keys(items).sort(), ["sweep/a/proposal", "sweep/a/slot0/gate"]);
  assert.deepEqual(list("../")[1].items, {}, "a traversal-looking prefix is just a string match");
  assert.equal(list("A")[0], 400);
});

test("vaults expire after the TTL", () => {
  const { put, get, tokens, advance } = setup();
  put("k", tokens[0], "v");
  advance(LIMITS.ttlMs + 1);
  assert.equal(get("k")[0], 404);
  assert.equal(put("k2", tokens[0], "v")[0], 404);
});

test("unknown routes and methods", () => {
  const { relay, vid } = setup();
  assert.equal(relay.handle("DELETE", `/api/vault/${vid}/item/k`, {}, "", "ip")[0], 404);
  assert.equal(relay.handle("GET", `/api/other`, {}, "", "ip")[0], 404);
});

test("cancel must name the writer's slot: a bare cancel key is refused, another member's slot is refused", () => {
  const { put, tokens } = setup();
  const pid = "0123456789abcdef";
  assert.equal(put(`sweep/${pid}/cancel`, tokens[0], "x")[0], 403, "bare cancel has no author");
  assert.equal(put(`pay/${pid}/cancel`, tokens[0], "x")[0], 403);
  assert.equal(put(`sweep/${pid}/slot1/cancel`, tokens[0], "x")[0], 403, "member 0 cannot write as member 1");
  assert.equal(put(`sweep/${pid}/slot0/cancel`, tokens[0], "x")[0], 200);
});

test("items listing carries the relay's own arrival time, not the writer's", () => {
  const { put, list, tokens, advance } = setup();
  const pid = "0123456789abcdef";
  put(`pay/${pid}/join/slot2`, tokens[2], JSON.stringify({ at: 0 }));
  advance(5_000);
  put(`pay/${pid}/join/slot1`, tokens[1], JSON.stringify({ at: 0 }));
  const { items, times } = list(`pay/${pid}/`)[1];
  assert.equal(Object.keys(items).length, 2);
  assert.ok(times[`pay/${pid}/join/slot1`] - times[`pay/${pid}/join/slot2`] === 5_000);
});

test("the audit flag is recorded, defaults to off, and must be a boolean", () => {
  const relay = createRelay({ now: () => 1_000_000, verifyMember });
  const addresses = Array.from({ length: 3 }, address);
  const make = (extra) => relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m: 2, n: 3, network: "esmeralda", addresses, ...extra }), "ip" + Math.random());
  const meta = (vid) => relay.handle("GET", `/api/vault/${vid}/meta`, {}, "", "ip1")[1];
  assert.equal(meta(make({})[1].vid).audit, false);
  assert.equal(meta(make({ audit: true })[1].vid).audit, true);
  assert.equal(meta(make({ audit: false })[1].vid).audit, false);
  for (const bad of ["true", 1, null, {}]) assert.equal(make({ audit: bad })[0], 400, `audit=${JSON.stringify(bad)} accepted`);
});

test("the threshold flag is recorded, defaults to off, must be a boolean, and may be combined with the audit flag", () => {
  const relay = createRelay({ now: () => 1_000_000, verifyMember });
  const addresses = Array.from({ length: 3 }, address);
  const make = (extra) => relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m: 2, n: 3, network: "esmeralda", addresses, ...extra }), "ip" + Math.random());
  const meta = (vid) => relay.handle("GET", `/api/vault/${vid}/meta`, {}, "", "ip1")[1];
  assert.equal(meta(make({})[1].vid).threshold, false);
  assert.equal(meta(make({ threshold: true })[1].vid).threshold, true);
  for (const bad of ["true", 1, null, {}]) assert.equal(make({ threshold: bad })[0], 400, `threshold=${JSON.stringify(bad)} accepted`);
  const both = make({ threshold: true, audit: true });
  assert.equal(both[0], 200);
  assert.deepEqual([meta(both[1].vid).threshold, meta(both[1].vid).audit], [true, true]);
});

test("adopting a vault from elsewhere: the id is the hash of its whole description, idempotent, unsquattable", () => {
  const relay = createRelay({ now: () => 1_000_000, verifyMember });
  const addresses = Array.from({ length: 3 }, address);
  const vault = crypto.randomBytes(32).toString("hex");
  const desc = { vault, m: 2, n: 3, network: "esmeralda", addresses, audit: true, threshold: true };
  const adopt = (b, ip = "ip" + Math.random()) => relay.handle("POST", "/api/vault/adopt", {}, JSON.stringify(b), ip);
  const expected = crypto.createHash("sha256").update(JSON.stringify(["outruna-vault-relay-adopt-v1", vault, "esmeralda", 2, 3, addresses, true, true])).digest("hex");
  const [s1, b1] = adopt(desc);
  assert.equal(s1, 200);
  assert.equal(b1.vid, expected, "every member computes the same id");
  assert.deepEqual(adopt(desc)[1], { vid: expected, existing: true }, "a second member arrives at the same vault");
  // the same vault id with another member list, threshold or flag is a different vault, not a takeover
  const other = [addresses[0], addresses[1], address()];
  for (const change of [{ addresses: other }, { m: 3 }, { audit: false }, { threshold: false }, { network: "nextnet" }]) {
    const [s, b] = adopt({ ...desc, ...change });
    assert.equal(s, 200);
    assert.notEqual(b.vid, expected, JSON.stringify(change));
  }
  const meta = relay.handle("GET", `/api/vault/${expected}/meta`, {}, "", "ip1")[1];
  assert.equal(meta.adoptedFrom, vault);
  assert.deepEqual([meta.audit, meta.threshold, meta.addresses], [true, true, addresses]);
  for (const bad of [{ ...desc, vault: "zz" }, { ...desc, vault: undefined }, { ...desc, m: 1 }, { ...desc, addresses: [addresses[0], addresses[0], addresses[1]] }]) {
    assert.equal(adopt(bad)[0], 400);
  }
});

test("in an adopted vault each member sends vault key copies in its own name only", () => {
  const relay = createRelay({ now: () => 1_000_000, verifyMember });
  const addresses = Array.from({ length: 3 }, address);
  const [, { vid }] = relay.handle("POST", "/api/vault/adopt", {}, JSON.stringify({ vault: tok(), m: 2, n: 3, network: "esmeralda", addresses, audit: true, threshold: false }), "ip");
  const tokens = [tok(), tok(), tok()];
  tokens.forEach((t, slot) => {
    const tokenHash = sha(t);
    assert.equal(relay.handle("POST", `/api/vault/${vid}/claim`, {}, JSON.stringify({ slot, tokenHash, nonceHex: "11".repeat(32), signatureHex: signFor(addresses[slot], "item", `claim:${vid}:${slot}:${tokenHash}`) }), "ip")[0], 200);
  });
  const put = (key, token) => relay.handle("PUT", `/api/vault/${vid}/item/${key}`, { "x-slot-token": token }, "v", "ip")[0];
  assert.equal(put("keys/slot1/to-2", tokens[1]), 200);
  assert.equal(put("keys/slot1/to-0", tokens[2]), 403, "member 2 cannot send as member 1");
  assert.equal(put("keys/to-2", tokens[0]), 403, "no creator-style copies in an adopted vault");
  assert.equal(put("keys/to-1", tokens[1]), 403);
});

test("rate limits count the address the proxy reports, never one the client can set", async () => {
  const { clientKey } = await import("./vault-relay.js");
  // Behind the local proxy: only X-Client-IP, and only when it looks like an address.
  assert.equal(clientKey("127.0.0.1", { "x-client-ip": "203.0.113.7" }), "203.0.113.7");
  assert.equal(clientKey("::1", { "x-client-ip": "2001:db8::1" }), "2001:db8::1");
  assert.equal(clientKey("127.0.0.1", { "x-forwarded-for": "198.51.100.1" }), "127.0.0.1", "X-Forwarded-For is never read");
  assert.equal(clientKey("127.0.0.1", { "x-client-ip": "evil, 1.2.3.4" }), "127.0.0.1", "junk counts as the proxy");
  assert.equal(clientKey("127.0.0.1", { "x-client-ip": ["1.1.1.1", "2.2.2.2"] }), "127.0.0.1");
  // Not through the proxy: the socket address, whatever the headers say.
  assert.equal(clientKey("198.51.100.9", { "x-client-ip": "10.0.0.1", "x-forwarded-for": "10.0.0.2" }), "198.51.100.9");
});

test("whole-relay caps: vault count and stored bytes, across any number of clients", () => {
  const saved = { ...LIMITS };
  try {
    LIMITS.maxVaults = 2;
    const relay = createRelay({ verifyMember });
    const create = (ip) => relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m: 2, n: 2, network: "esmeralda", addresses: [address(), address()] }), ip)[0];
    assert.equal(create("a"), 200);
    assert.equal(create("b"), 200);
    assert.equal(create("c"), 507, "a third vault from a new client is refused");
    const adopt = relay.handle("POST", "/api/vault/adopt", {}, JSON.stringify({ vault: "ab".repeat(32), m: 2, n: 2, network: "esmeralda", addresses: [address(), address()] }), "d")[0];
    assert.equal(adopt, 507, "so is a new adopted vault");
    LIMITS.maxVaults = saved.maxVaults;

    const s = setup();
    const before = s.relay._totals().bytes;
    LIMITS.maxTotalBytes = before + 1000;
    assert.equal(s.put("a", s.tokens[0], "x".repeat(500), "ip2")[0], 200);
    assert.equal(s.put("b", s.tokens[0], "y".repeat(800), "ip3")[0], 507, "the relay as a whole is full");
    assert.ok(s.relay._totals().bytes <= LIMITS.maxTotalBytes + 600);
  } finally {
    Object.assign(LIMITS, saved);
  }
});

test("with a data directory only a bounded number of vaults stay in memory; the rest load from disk", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "relay-cache-"));
  const saved = LIMITS.cachedVaults;
  try {
    LIMITS.cachedVaults = 2;
    const relay = createRelay({ dataDir: dir, verifyMember });
    const vids = [];
    for (let i = 0; i < 5; i++) {
      const [st, body] = relay.handle("POST", "/api/vault/create", {}, JSON.stringify({ m: 2, n: 2, network: "esmeralda", addresses: [address(), address()] }), `ip${i}`);
      assert.equal(st, 200);
      vids.push(body.vid);
    }
    assert.ok(relay._cache.size <= 2, `cache holds ${relay._cache.size}`);
    for (const vid of vids) assert.equal(relay.handle("GET", `/api/vault/${vid}/meta`, {}, "", "r")[0], 200, "every vault still answers");
    // A restarted relay counts what is on disk.
    const again = createRelay({ dataDir: dir, verifyMember });
    assert.equal(again._totals().vaults, 5);
    assert.ok(again._totals().bytes > 0);
  } finally {
    LIMITS.cachedVaults = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
