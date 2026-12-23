// Vault relay: a dumb, untrusted mailbox for multi-signature vault sessions.
//
// Everything stored here is an opaque string the clients have already encrypted with a key that
// never leaves their URL fragment, so the relay learns nothing about amounts, recipients or keys,
// and it cannot forge anything: every client re-verifies every item cryptographically. The relay
// only provides (a) rendezvous, (b) write-once semantics so a late or hostile writer cannot
// overwrite a slot someone else already filled, and (c) per-member write tokens so strangers who
// find a vault id cannot fill its slots with junk.
//
// Members are identified by their wallet address, never by a secret the creator hands out. The
// creator lists the n member addresses; each member wallet derives its own write token from its
// seed and claims its slot by signing the claim with its address key, which the relay checks. The
// relay stores only the token's hash, so a lost browser is recovered from the seed, and neither the
// creator nor the relay can speak for a member.
//
//   POST /api/vault/create                  {m, n, network, addresses: [base58 x n]} -> {vid}
//   POST /api/vault/adopt                   {vault, m, n, network, addresses, audit, threshold} -> {vid}
//        A vault that already exists elsewhere (an Ootle board that can no longer be reached) gets a mailbox
//        here. Its relay id is the sha256 of its whole description, so every member who moves arrives at the
//        same place without a new link, and nobody can take that place with another member list.
//   POST /api/vault/:vid/claim              {slot, tokenHash, nonceHex, signatureHex} (write-once per slot)
//   GET  /api/vault/:vid/meta               -> {m, n, network, addresses, audit, threshold, claimed: [bool x n]}
//   PUT  /api/vault/:vid/item/:key          header x-slot-token, body = opaque string, write-once
//   GET  /api/vault/:vid/item/:key
//   GET  /api/vault/:vid/items?prefix=...   -> {items: {key: value}}
//
// Authorization of PUT, in order:
//   key  r/<sid>/auth      any member token (publishes the sha256 of that sweep's receipt token)
//   key  r/<sid>/...       the receipt token whose hash is stored at r/<sid>/auth
//   key  .../slot<i>/...   the token of member slot i (a member can only speak for itself)
//   key  sweep|pay/<id>/cancel   refused: cancel is written as sweep/<id>/slot<i>/cancel
//   key  keys/...          the creator's token (slot 0) only: sealed copies of the vault key. In an adopted
//                          vault, only keys/slot<i>/... and only by slot i (no member is the creator there).
//   any other key          any member token
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";

const KEY_RE = /^[a-z0-9][a-z0-9._/-]{0,95}$/;
const HEX64 = /^[0-9a-f]{64}$/;
// Cancel records must carry the writer's slot (sweep/<id>/slot<i>/cancel) so authorship is enforced.
const BARE_CANCEL = /^(?:sweep|pay)\/[0-9a-f]{8,64}\/cancel$/;
const SLOT_SEGMENT = /(?:^|\/)slot(\d{1,2})(?:\/|$)/;

export const LIMITS = {
  maxItemBytes: 64 * 1024,
  maxItemsPerVault: 600,
  maxBytesPerVault: 6 * 1024 * 1024,
  maxMembers: 12,
  ttlMs: 90 * 24 * 3600 * 1000,
  createPerHour: 20,
  writesPerMinute: 120,
  readsPerMinute: 900,
  // Whole-relay caps, so no number of clients (however many addresses they come from) can fill the disk.
  maxVaults: 10_000,
  maxTotalBytes: 2 * 1024 * 1024 * 1024,
  // Vaults kept in memory when they are also on disk (the disk copy is always current; this is only a cache).
  cachedVaults: 256,
};

const sha256Hex = (value) => crypto.createHash("sha256").update(value).digest("hex");

function safeEqualHex(a, b) {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/**
 * `verifyMember(address, purpose, message, nonceHex, signatureHex)` checks a wallet signature made
 * with the wasm `signVaultMember`. It is injected so tests can run without the wasm package; the
 * server entry point loads the real one (see VAULT_WASM_PKG).
 */
export function createRelay({ dataDir, now = () => Date.now(), verifyMember } = {}) {
  if (dataDir) fs.mkdirSync(dataDir, { recursive: true });
  const cache = new Map();
  const buckets = new Map();
  // Stored size of every vault, for the whole-relay caps (counted from disk at start).
  const sizes = new Map();
  let totalBytes = 0;

  const fileFor = (vid) => path.join(dataDir, `${vid}.json`);

  if (dataDir) {
    for (const name of fs.readdirSync(dataDir)) {
      const vid = name.slice(0, -5);
      if (!name.endsWith(".json") || !HEX64.test(vid)) continue;
      try {
        const size = fs.statSync(path.join(dataDir, name)).size;
        sizes.set(vid, size);
        totalBytes += size;
      } catch { /* gone meanwhile */ }
    }
  }

  /** Keeps a vault in memory, dropping the least recently used ones when they are also on disk. */
  function remember(vid, vault) {
    cache.delete(vid);
    cache.set(vid, vault);
    if (dataDir) while (cache.size > LIMITS.cachedVaults) cache.delete(cache.keys().next().value);
  }

  function load(vid) {
    if (!HEX64.test(vid)) return null;
    if (cache.has(vid)) {
      const vault = cache.get(vid);
      remember(vid, vault);
      return vault;
    }
    if (!dataDir) return null;
    try {
      const vault = JSON.parse(fs.readFileSync(fileFor(vid), "utf8"));
      remember(vid, vault);
      return vault;
    } catch {
      return null;
    }
  }

  function save(vault) {
    const text = JSON.stringify(vault);
    const size = Buffer.byteLength(text);
    if (dataDir) {
      const tmp = `${fileFor(vault.vid)}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, text, { mode: 0o600 });
      fs.renameSync(tmp, fileFor(vault.vid));
    }
    totalBytes += size - (sizes.get(vault.vid) ?? 0);
    sizes.set(vault.vid, size);
    remember(vault.vid, vault);
  }

  function forget(vid) {
    cache.delete(vid);
    totalBytes -= sizes.get(vid) ?? 0;
    sizes.delete(vid);
    if (dataDir) fs.rmSync(fileFor(vid), { force: true });
  }

  const full = () => sizes.size >= LIMITS.maxVaults;

  function expired(vault) {
    return now() - vault.touchedAt > LIMITS.ttlMs;
  }

  function sweepExpired() {
    if (!dataDir) return;
    for (const name of fs.readdirSync(dataDir)) {
      if (!name.endsWith(".json")) continue;
      const vid = name.slice(0, -5);
      const vault = load(vid);
      if (vault && expired(vault)) forget(vid);
    }
  }

  function allow(client, kind, limit, windowMs) {
    const t = now();
    const key = `${kind}:${client}`;
    if (buckets.size > 20_000) for (const [k, b] of buckets) if (t >= b.resetAt) buckets.delete(k);
    const b = buckets.get(key);
    if (!b || t >= b.resetAt) {
      buckets.set(key, { count: 1, resetAt: t + windowMs });
      return true;
    }
    b.count += 1;
    return b.count <= limit;
  }

  /** Index of the member slot whose token hash matches, or -1. */
  function slotOf(vault, token) {
    if (typeof token !== "string" || !HEX64.test(token)) return -1;
    const hash = sha256Hex(Buffer.from(token, "hex"));
    return vault.tokenHashes.findIndex((h) => h !== null && safeEqualHex(h, hash));
  }

  function authorize(vault, key, token) {
    if (BARE_CANCEL.test(key)) return false;
    const receipt = /^r\/([0-9a-f]{8,64})\/(.+)$/.exec(key);
    if (receipt && receipt[2] !== "auth") {
      const stored = vault.items[`r/${receipt[1]}/auth`];
      if (!stored || typeof token !== "string" || !HEX64.test(token)) return false;
      const want = String(stored.value).trim();
      return HEX64.test(want) && safeEqualHex(want, sha256Hex(Buffer.from(token, "hex")));
    }
    const slot = slotOf(vault, token);
    if (slot < 0) return false;
    const named = SLOT_SEGMENT.exec(key);
    // Sealed copies of the vault key are the creator's (slot 0) to publish; nobody else may get there first.
    // An adopted vault has no creator here: each copy names the member who sent it.
    if (key.startsWith("keys/") && (vault.adopted ? !named : slot !== 0)) return false;
    return !named || Number(named[1]) === slot;
  }

  /** The id an adopted vault has here: a hash of its whole description (the client computes the same). */
  function adoptedId(d) {
    return sha256Hex(JSON.stringify(["outruna-vault-relay-adopt-v1", d.vault, d.network, d.m, d.n, d.addresses, d.audit, d.threshold]));
  }

  function adopt(body, client) {
    if (!allow(client, "create", LIMITS.createPerHour, 3600_000)) return [429, { error: "rate limited" }];
    if (typeof body?.vault !== "string" || !HEX64.test(body.vault)) return [400, { error: "invalid vault" }];
    const checked = validVault(body);
    if (Array.isArray(checked)) return checked;
    const vid = adoptedId({ vault: body.vault, ...checked });
    const existing = load(vid);
    if (existing && !expired(existing)) return [200, { vid, existing: true }];
    if (!existing && full()) return [507, { error: "the relay is full" }];
    save({ vid, adopted: true, vault: body.vault, ...checked, tokenHashes: Array(checked.n).fill(null), createdAt: now(), touchedAt: now(), items: {}, bytes: 0 });
    return [200, { vid }];
  }

  function create(body, client) {
    if (!allow(client, "create", LIMITS.createPerHour, 3600_000)) return [429, { error: "rate limited" }];
    const checked = validVault(body);
    if (Array.isArray(checked)) return checked;
    if (full()) return [507, { error: "the relay is full" }];
    const vid = crypto.randomBytes(32).toString("hex");
    save({ vid, ...checked, tokenHashes: Array(checked.n).fill(null), createdAt: now(), touchedAt: now(), items: {}, bytes: 0 });
    return [200, { vid }];
  }

  /** The description shared by create and adopt, checked; or an error response (an array). */
  function validVault(body) {
    const { m, n, network, addresses } = body ?? {};
    // Optional: the vault carries an audit key (docs section 15.2). The relay only records the flag so
    // members know to derive the key; it holds no key and the flag grants nothing.
    if (body?.audit !== undefined && typeof body.audit !== "boolean") return [400, { error: "invalid vault" }];
    const audit = body?.audit === true;
    // Optional: a threshold vault (docs section 18), keyed by a distributed key generation. Also only a flag.
    if (body?.threshold !== undefined && typeof body.threshold !== "boolean") return [400, { error: "invalid vault" }];
    const threshold = body?.threshold === true;
    if (
      !Number.isInteger(m) || !Number.isInteger(n) ||
      m < 2 || m > n || n > LIMITS.maxMembers ||
      typeof network !== "string" || !/^[a-z0-9]{3,16}$/.test(network) ||
      !Array.isArray(addresses) || addresses.length !== n ||
      !addresses.every((a) => typeof a === "string" && /^[1-9A-HJ-NP-Za-km-z]{40,200}$/.test(a)) ||
      new Set(addresses).size !== n
    ) {
      return [400, { error: "invalid vault" }];
    }
    if (typeof verifyMember !== "function") return [500, { error: "member verification unavailable" }];
    // Reject anything that is not a real address on this network now, rather than at first claim.
    for (const address of addresses) {
      try { verifyMember(address, "item", "check", "00".repeat(32), "00".repeat(32)); } catch { return [400, { error: "invalid member address" }]; }
    }
    return { m, n, network, addresses, audit, threshold };
  }

  function claim(vid, body, client) {
    if (!allow(client, "write", LIMITS.writesPerMinute, 60_000)) return [429, { error: "rate limited" }];
    const vault = load(vid);
    if (!vault || expired(vault)) return [404, { error: "unknown vault" }];
    const { slot, tokenHash, nonceHex, signatureHex } = body ?? {};
    if (
      !Number.isInteger(slot) || slot < 0 || slot >= vault.n ||
      typeof tokenHash !== "string" || !HEX64.test(tokenHash) ||
      typeof nonceHex !== "string" || !HEX64.test(nonceHex) ||
      typeof signatureHex !== "string" || !HEX64.test(signatureHex)
    ) {
      return [400, { error: "invalid claim" }];
    }
    let genuine = false;
    try {
      genuine = verifyMember(vault.addresses[slot], "item", `claim:${vid}:${slot}:${tokenHash}`, nonceHex, signatureHex) === true;
    } catch { /* treated as not genuine */ }
    if (!genuine) return [403, { error: "claim not signed by that member's address" }];
    if (vault.tokenHashes.some((h, i) => h === tokenHash && i !== slot)) return [409, { error: "token already used" }];
    const current = vault.tokenHashes[slot];
    if (current !== null) return current === tokenHash ? [200, { ok: true, existing: true }] : [409, { error: "slot already claimed" }];
    vault.tokenHashes[slot] = tokenHash;
    vault.touchedAt = now();
    save(vault);
    return [200, { ok: true }];
  }

  function put(vid, key, token, value, client) {
    if (!allow(client, "write", LIMITS.writesPerMinute, 60_000)) return [429, { error: "rate limited" }];
    const vault = load(vid);
    if (!vault || expired(vault)) return [404, { error: "unknown vault" }];
    if (!KEY_RE.test(key) || key.includes("//") || key.endsWith("/")) return [400, { error: "invalid key" }];
    if (typeof value !== "string" || value.length === 0 || Buffer.byteLength(value) > LIMITS.maxItemBytes) {
      return [413, { error: "invalid or oversized item" }];
    }
    if (!authorize(vault, key, token)) return [403, { error: "not authorised for this key" }];
    const existing = vault.items[key];
    if (existing) {
      // Idempotent retry of the same write is fine; anything else is refused (write-once).
      return existing.value === value ? [200, { ok: true, existing: true }] : [409, { error: "already written" }];
    }
    const count = Object.keys(vault.items).length;
    const size = Buffer.byteLength(value);
    if (count >= LIMITS.maxItemsPerVault || vault.bytes + size > LIMITS.maxBytesPerVault) {
      return [507, { error: "vault is full" }];
    }
    if (totalBytes + size > LIMITS.maxTotalBytes) return [507, { error: "the relay is full" }];
    vault.items[key] = { value, at: now() };
    vault.bytes += size;
    vault.touchedAt = now();
    save(vault);
    return [200, { ok: true }];
  }

  function read(vid, client, fn) {
    if (!allow(client, "read", LIMITS.readsPerMinute, 60_000)) return [429, { error: "rate limited" }];
    const vault = load(vid);
    if (!vault || expired(vault)) return [404, { error: "unknown vault" }];
    return fn(vault);
  }

  function handle(method, url, headers, bodyText, client) {
    const u = new URL(url, "http://relay");
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] !== "api" || parts[1] !== "vault") return [404, { error: "not found" }];
    if (method === "POST" && parts.length === 3 && parts[2] === "create") {
      let body;
      try { body = JSON.parse(bodyText); } catch { return [400, { error: "invalid json" }]; }
      return create(body, client);
    }
    if (method === "POST" && parts.length === 3 && parts[2] === "adopt") {
      let body;
      try { body = JSON.parse(bodyText); } catch { return [400, { error: "invalid json" }]; }
      return adopt(body, client);
    }
    const vid = parts[2];
    if (method === "POST" && parts[3] === "claim" && parts.length === 4) {
      let body;
      try { body = JSON.parse(bodyText); } catch { return [400, { error: "invalid json" }]; }
      return claim(vid, body, client);
    }
    if (method === "GET" && parts[3] === "meta" && parts.length === 4) {
      return read(vid, client, (v) => [
        200,
        { m: v.m, n: v.n, network: v.network, addresses: v.addresses, audit: v.audit === true, threshold: v.threshold === true, claimed: v.tokenHashes.map((h) => h !== null), createdAt: v.createdAt, ...(v.adopted ? { adoptedFrom: v.vault } : {}) },
      ]);
    }
    if (parts[3] === "item" && parts.length >= 5) {
      const key = parts.slice(4).join("/");
      if (method === "PUT") return put(vid, key, headers["x-slot-token"], bodyText, client);
      if (method === "GET") {
        return read(vid, client, (v) => {
          const item = v.items[key];
          return item ? [200, { key, value: item.value, at: item.at }] : [404, { error: "not found" }];
        });
      }
    }
    if (method === "GET" && parts[3] === "items" && parts.length === 4) {
      const prefix = u.searchParams.get("prefix") ?? "";
      if (prefix.length > 96 || !/^[a-z0-9._/-]*$/.test(prefix)) return [400, { error: "invalid prefix" }];
      return read(vid, client, (v) => {
        // `times` is the relay's own arrival time per item. Clients use it, not a writer-supplied
        // timestamp, to order events such as who joined a payment first.
        const items = {};
        const times = {};
        for (const [k, item] of Object.entries(v.items)) if (k.startsWith(prefix)) { items[k] = item.value; times[k] = item.at; }
        return [200, { items, times }];
      });
    }
    return [404, { error: "not found" }];
  }

  return { handle, sweepExpired, _cache: cache, _totals: () => ({ vaults: sizes.size, bytes: totalBytes }) };
}

// ---------------------------------------------------------------------------------------------
// HTTP wrapper (only runs when this file is the entry point).

/**
 * Who a request counts against for the rate limits. Behind the local proxy, only X-Client-IP, which the
 * proxy must always set itself (overwriting anything the client sent: see VAULT-RELAY.md); never
 * X-Forwarded-For or any other header a client can write. Anything that does not look like an address
 * counts as the proxy itself, so a broken proxy setup only makes the limits stricter.
 */
export function clientKey(socketAddress, headers) {
  const socket = socketAddress || "unknown";
  const proxied = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(socket);
  const given = headers["x-client-ip"];
  return proxied && typeof given === "string" && /^[0-9a-fA-F.:]{2,45}$/.test(given) ? given : socket;
}

export function startServer({ port, bind, dataDir, corsOrigins, verifyMember }) {
  const relay = createRelay({ dataDir, verifyMember });
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin;
    const headers = {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };
    if (origin && corsOrigins.has(origin)) {
      headers["access-control-allow-origin"] = origin;
      headers["access-control-allow-headers"] = "content-type, x-slot-token";
      headers["access-control-allow-methods"] = "GET, PUT, POST, OPTIONS";
      headers.vary = "origin";
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204, headers).end();
      return;
    }
    const chunks = [];
    let size = 0;
    let aborted = false;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > LIMITS.maxItemBytes + 2048) {
        aborted = true;
        res.writeHead(413, headers).end(JSON.stringify({ error: "too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (aborted) return;
      let status = 500;
      let payload = { error: "server error" };
      try {
        [status, payload] = relay.handle(req.method, req.url, req.headers, Buffer.concat(chunks).toString("utf8"), clientKey(req.socket.remoteAddress, req.headers));
      } catch (error) {
        console.error("vault-relay error", error);
      }
      res.writeHead(status, headers).end(JSON.stringify(payload));
    });
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.listen(port, bind, () => console.log(`vault-relay listening on ${bind}:${port} (data: ${dataDir})`));
  const timer = setInterval(() => relay.sweepExpired(), 6 * 3600_000);
  timer.unref();
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const arg = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  // Membership checks use the wallet's own wasm (nodejs build): VAULT_WASM_PKG=/path/to/pkg-node
  const pkg = process.env.VAULT_WASM_PKG;
  if (!pkg) { console.error("set VAULT_WASM_PKG to the tari-l1-wasm nodejs package directory"); process.exit(1); }
  const wasm = (await import("node:module")).createRequire(import.meta.url)(path.resolve(pkg, "tari_l1_wasm.js"));
  startServer({
    verifyMember: (address, purpose, message, nonce, signature) => wasm.verifyVaultMember(address, purpose, message, nonce, signature),
    port: Number(arg("port") || process.env.VAULT_RELAY_PORT || 8091),
    bind: arg("bind") || process.env.VAULT_RELAY_BIND || "127.0.0.1",
    dataDir: arg("data") || process.env.VAULT_RELAY_DATA || "./vault-relay-data",
    corsOrigins: new Set((process.env.CORS_ORIGINS ?? "http://localhost:5173").split(",").map((s) => s.trim()).filter(Boolean)),
  });
}
