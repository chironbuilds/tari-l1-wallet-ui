// Headless end-to-end test of the vault client + relay + wasm.
//   WASM_NODE_PKG=<nodejs-target wasm pkg dir> node scripts/vault-e2e.mjs
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { randomBytes } from "node:crypto";
import assert from "node:assert/strict";
import { startServer, LIMITS } from "../server/vault-relay.js";
// All simulated members share one IP here, so lift the per-IP limits (production values are unchanged).
LIMITS.writesPerMinute = 1e9; LIMITS.readsPerMinute = 1e9; LIMITS.createPerHour = 1e9; LIMITS.maxItemsPerVault = 600;

const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-e2e-"));
await build({
  entryPoints: { flow: path.join(here, "../src/lib/vault/flow.ts"), relay: path.join(here, "../src/lib/vault/relay.ts"), crypto: path.join(here, "../src/lib/vault/crypto.ts"), membership: path.join(here, "../src/lib/vault/membership.ts"), audit: path.join(here, "../src/lib/vault/audit.ts"), backup: path.join(here, "../src/lib/vault/backup.ts"), dkg: path.join(here, "../src/lib/vault/dkg.ts"), ootleBoard: path.join(here, "../src/lib/vault/ootleBoard.ts"), ootleChain: path.join(here, "../src/lib/vault/ootleChain.ts"), definition: path.join(here, "../src/lib/vault/definition.ts"), move: path.join(here, "../src/lib/vault/move.ts"), kit: path.join(here, "../src/lib/vault/kit.ts"), shares: path.join(here, "../src/lib/vault/shares.ts"), links: path.join(here, "../src/lib/vault/links.ts") },
  outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error", external: ["@chironbuilder/tari-l1-wasm", "@chironbuilder/ootle-sdk"],
});
const imp = (n) => import(pathToFileURL(path.join(out, `${n}.js`)).href);
const flow = await imp("flow");
const { VaultRelay, createRelayVault } = await imp("relay");
const C = await imp("crypto");
const M = await imp("membership");
const A = await imp("audit");
const B = await imp("backup");
const D = await imp("dkg");
const OB = await imp("ootleBoard");
const DEF = await imp("definition");
// Each simulated browser has its own storage; swap it in before acting as that member.
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
globalThis.localStorage = memoryStorage();
const MV = await imp("move"), KIT = await imp("kit"), SH = await imp("shares");
const LK = await imp("links");

// An in-memory stand-in for the VaultBoard contract (contracts/vault-board), with its rules: a binding needs the
// member's L1 "bind" signature for this board, slot and generation; only bound keys write; a key that names a slot
// only from that slot; entries numbered from 1. `lie` lets a test make it report things the real contract never
// would, as a dishonest indexer could.
function fakeBoard() {
  const entries = [];
  const used = { bytes: 0 };
  const board = C.randomHex(32);
  const lie = { state: null, entry: null };
  let cfg = null;
  const bindings = [];
  const slotOf = (k) => bindings.findIndex((b) => b && b.key === k);
  const setup = (vaultId, addresses) => {
    cfg = { vaultId, addresses, members: addresses.map((x) => M.spendKeyOf(wasm, x)) };
    bindings.length = 0;
    for (const _ of addresses) bindings.push(null);
  };
  const state = () => {
    const st = { board, vaultId: cfg.vaultId, meta: "{}", network: 38, members: [...cfg.members], bindings: bindings.map((x) => (x ? { ...x } : null)), count: entries.length };
    return lie.state ? lie.state(st) : st;
  };
  const handle = (writer, { failAfterPut = false } = {}) => ({
    writer,
    async state() { return state(); },
    async entry(seq) {
      const e = entries[seq - 1];
      if (!e) throw new Error("no such entry");
      return lie.entry ? lie.entry({ ...e }) : { ...e };
    },
    async bind(slot, generation, nonceHex, signatureHex) {
      if (slot >= bindings.length) throw new Error("no such slot");
      const next = bindings[slot] ? bindings[slot].generation + 1 : 0;
      if (generation !== next) throw new Error("wrong generation");
      if (slotOf(writer) >= 0) throw new Error("this key is already bound");
      if (!wasm.verifyVaultMember(cfg.addresses[slot], "bind", OB.ootleBindMessage(board, slot, generation, writer), nonceHex, signatureHex)) throw new Error("invalid binding signature");
      bindings[slot] = { key: writer, generation, nonceHex, signatureHex };
    },
    async put(key, value) {
      const slot = slotOf(writer);
      if (slot < 0) throw new Error("not a bound member");
      if (!/^[a-z0-9._/-]{1,96}$/.test(key) || key.includes("//") || key.startsWith("/") || key.endsWith("/")) throw new Error("invalid key");
      const named = OB.namedSlot(key);
      if (named === null) throw new Error("invalid key");
      if (named !== undefined && named !== slot) throw new Error("that is another member's slot");
      if (!value || value.length > 64 * 1024) throw new Error("value size");
      entries.push({ seq: entries.length + 1, key, slot, value });
      used.bytes += key.length + value.length;
      if (failAfterPut) throw new Error("timed out (but the write landed)");
    },
  });
  const api = { entries, used, board, lie, setup, bindings, down: false };
  // `down`: Ootle cannot be reached; every call through any handle fails.
  api.handle = (writer, opts) => {
    const h = handle(writer, opts);
    const guard = (f) => async (...a) => { if (api.down) throw new Error("Ootle cannot be reached"); return f(...a); };
    return { writer: h.writer, state: guard(h.state), entry: guard(h.entry), bind: guard(h.bind), put: guard(h.put) };
  };
  return api;
}
// The real contract on Ootle Esmeralda (LIVE_BOARD=<publisher.json>): the publisher creates the board and funds one
// fresh Ootle account per member. Their seeds are written next to publisher.json so leftover tTARI can be swept back.
async function liveBoard(publisherPath) {
  const sdk = await import("@chironbuilder/ootle-sdk");
  const { TARI_RESOURCE_ADDRESS } = await import("@tari-project/ootle");
  const CH = await imp("ootleChain");
  sdk.configureOotleStorage(sdk.inMemoryAdapter());
  const NET = "esmeralda";
  const indexer = sdk.indexerUrlFor(sdk.toOotleNetwork(NET));
  const template = CH.VAULT_BOARD_TEMPLATE[NET];
  const payer = sdk.OotleAccount.fromSeed(sdk.fromHex(JSON.parse(fs.readFileSync(publisherPath, "utf8")).entropy), 0, NET);
  const seedsFile = path.join(path.dirname(publisherPath), `live-member-seeds-${Date.now()}.json`);
  const seeds = [];
  const lb = { live: true, board: null, payer, indexer, template, CH, seedsFile, writes: 0 };
  lb.setup = async (vid, addresses) => {
    const members = addresses.map((a) => M.spendKeyOf(wasm, a));
    const meta = JSON.stringify({ kind: "outruna-vault-board-v1", m: 0, n: addresses.length, network: NET, addresses, audit: true, threshold: true });
    lb.board = await CH.createBoard(payer, indexer, template, { vaultId: vid, meta, network: CH.L1_NETWORK_BYTE[NET], members });
    console.log("    live board", lb.board);
  };
  lb.handle = async () => {
    const entropy = C.randomHex(16);
    seeds.push(entropy);
    fs.writeFileSync(seedsFile, JSON.stringify({ network: NET, seeds }, null, 1));
    const acct = sdk.OotleAccount.fromSeed(sdk.fromHex(entropy), 0, NET);
    await payer.send(await acct.getWalletAddress(), TARI_RESOURCE_ADDRESS, 1_000_000n);
    const chain = await CH.ootleBoardChain(acct, indexer, lb.board, template);
    const put = chain.put.bind(chain);
    chain.put = async (k, v) => { lb.writes++; return put(k, v); };
    return chain;
  };
  return lb;
}

const boardCfg = (board, vid, addresses, slot, wallet, meta) => [vid, null, {
  meta, memberKeys: addresses.map((x) => M.spendKeyOf(wasm, x)), network: 38, slot,
  verify: (a, p, msg, nonce, sig) => wasm.verifyVaultMember(a, p, msg, nonce, sig),
  sign: wallet ? (message) => M.sign(wallet, "bind", message) : null,
}];
const wasm = createRequire(import.meta.url)(path.resolve(process.env.WASM_NODE_PKG));

const PORT = 18091 + Math.floor(Math.random() * 500);
const base = `http://127.0.0.1:${PORT}/api/vault`;
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "vault-data-"));
const server = startServer({
  port: PORT, bind: "127.0.0.1", dataDir, corsOrigins: new Set(),
  verifyMember: (address, purpose, message, nonce, sig) => wasm.verifyVaultMember(address, purpose, message, nonce, sig),
});
await new Promise((r) => setTimeout(r, 200));

let failures = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`); if (!ok) failures++; };
const expectThrow = async (name, fn) => { try { await fn(); check(name, false, "did not throw"); } catch (e) { check(name, true, String(e.message ?? e).slice(0, 60)); } };

const addressOf = (w) => { const a = w.getAddress(); const t = a.toBase58(); a.free(); return t; };
{
  // Invite links say where the vault's messages go: its board, or its place on the relay after a move.
  const vid = "ab".repeat(32), board = "component_" + "cd".repeat(32), relay = "ef".repeat(32);
  const round = (v) => LK.parseLink(LK.linkUrl("https://x", LK.inviteFor(v)));
  {
    // The browser loads vendor/tari-l1-wasm/tari_l1_wasm.js, not the Node build these tests use: every
    // function and class the types declare must be exported there too, or it is undefined in the wallet.
    const vdir = path.join(here, "../vendor/tari-l1-wasm");
    const declared = [...fs.readFileSync(path.join(vdir, "tari_l1_wasm.d.ts"), "utf8").matchAll(/^export (?:function|class) (\w+)/gm)].map((x) => x[1]);
    const entry = fs.readFileSync(path.join(vdir, "tari_l1_wasm.js"), "utf8");
    const exported = new Set((/export \{([^}]*)\}/.exec(entry)?.[1] ?? "").split(",").map((x) => x.trim()).filter(Boolean));
    const missing = declared.filter((x) => !exported.has(x));
    check("vendored wasm: the browser entry exports everything its types declare", declared.length > 20 && missing.length === 0, missing.join(",") || `${declared.length} names`);
  }
  check("links: a board vault's invite carries its board", round({ vid, backend: "ootle", board })?.board === board);
  check("links: a moved vault's invite carries its relay place", round({ vid, relayId: relay, movedFrom: board })?.relay === relay);
  check("links: a relay vault's invite carries neither", (() => { const l = round({ vid }); return l && !l.board && !l.relay; })());
  const bad = (o) => LK.parseLink("https://x/#vault=" + Buffer.from(JSON.stringify({ t: "invite", vid, ...o })).toString("base64url"));
  check("links: a board and a relay place together, or malformed ones, are refused", bad({ board, relay }) === null && bad({ relay: "zz" }) === null && bad({ board: "component_x" }) === null);
  check("links: an invite matches the stored vault where it lives (or moved from), and a plain older link always does",
    LK.inviteMatches({ backend: "ootle", board }, { board }) && LK.inviteMatches({ backend: "ootle", board }, {}) &&
    !LK.inviteMatches({ backend: "ootle", board }, { board: "component_" + "11".repeat(32) }) && !LK.inviteMatches({ backend: "ootle", board }, { relay }) &&
    LK.inviteMatches({ relayId: relay, movedFrom: board }, { relay }) && LK.inviteMatches({ relayId: relay, movedFrom: board }, { board }) &&
    !LK.inviteMatches({ relayId: relay }, { relay: "00".repeat(32) }) && LK.inviteMatches({}, {}) && !LK.inviteMatches({}, { board }) && !LK.inviteMatches({}, { relay }));
}

{
  // A member's round 2 write to one member fails once: it is retried on its own, and setup still finishes.
  // (Before, a member whose first package landed never retried the rest, and that member waited forever.)
  let failed = 0;
  const g = await formThresholdGroup(2, 3, { failPut: (slot, key) => (slot === 0 && key === "dkg/slot0/to2" && failed++ === 0 ? "throw" : null) });
  check("dkg: a round 2 write that fails once is retried, and setup finishes", failed >= 2 && !!g.setup.record);
}
{
  // A package lost for good while its sender finished: the sender's kept state resends it.
  let lose = true;
  const g = await formThresholdGroup(2, 3, { failPut: (slot, key) => (lose && slot === 0 && key === "dkg/slot0/to2" ? "drop" : null), incomplete: true });
  const stuck = g.last[2];
  lose = false;
  const sender = g.members[0];
  await D.resendRound2({ wasm, relay: sender.relay, token: sender.token, vid: g.vid, n: 3, slot: 0, addresses: g.addresses }, wasm.WasmDkg.fromState(sender.saved));
  let after = [];
  for (let r = 0; r < 6 && !after.every((x) => x.stage === "done"); r++) {
    after = [];
    for (const mem of g.members) after.push(mem.shareSigner.current ? await D.stepProof(mem.params, mem.shareSigner.current) : await D.stepDkg(mem.params, mem.dkg, mem.shareSigner));
  }
  check("dkg: a member left waiting on a lost package gets it resent and setup finishes",
    stuck?.stage === "round2" && stuck.have === 1 && after.every((x) => x.stage === "done"));
}

// Members are wallets. Nobody hands out a secret: tokens, signing keys and the sealing key all
// come from each wallet (the sealing key is delivered encrypted to each member's address).
async function formGroup(m, n, labels, audit = false) {
  const wallets = Array.from({ length: n }, () => new wasm.WasmWallet("esmeralda"));
  const addresses = wallets.map(addressOf);
  const vid = await createRelayVault(base, { m, n, network: "esmeralda", addresses, ...(audit ? { audit: true } : {}) });
  const members = [];
  for (let slot = 0; slot < n; slot++) {
    const token = await M.claimMySlot(base, vid, slot, wallets[slot]);
    members.push({ slot, wallet: wallets[slot], token, signer: wasm.WasmVaultSigner.fromWallet(wallets[slot], vid), relay: new VaultRelay(base, vid, null) });
  }
  const vaultKey = C.newSecretKey();
  await M.publishVaultKey(wasm, members[0].relay, members[0].token, addresses, vaultKey);
  for (const mem of members) {
    const got = await M.fetchVaultKey(mem.wallet, mem.relay, mem.slot);
    assert.equal(got, vaultKey, "each member opens the sealing key with their own wallet");
    mem.relay.setKey(await C.importSecretKey(got));
  }
  const key = await C.importSecretKey(vaultKey);
  const auditKeys = audit ? flow.deriveAudit(wasm, "esmeralda", vid, vaultKey) : undefined;
  for (const mem of members) {
    const bind = M.sign(mem.wallet, "bind", M.bindMessage(vid, mem.slot, mem.signer.publicKeyHex));
    await flow.postMyPub(mem.relay, mem.token, mem.slot, mem.signer, labels?.[mem.slot] ?? `member${mem.slot}`, bind);
  }
  const preview = await flow.readSetup(wasm, members[0].relay, m, n, "esmeralda", addresses, auditKeys?.publicHex);
  assert.equal(preview.joined, n);
  for (const mem of members) await flow.postMyProof(mem.relay, mem.token, mem.slot, mem.signer, preview, m, auditKeys?.publicHex);
  const setup = await flow.readSetup(wasm, members[0].relay, m, n, "esmeralda", addresses, auditKeys?.publicHex);
  assert.ok(setup.record, "policy record complete");
  for (const mem of members) {
    mem.setup = setup;
    mem.myIndex = flow.bindSigner(mem.signer, setup, auditKeys?.secretHex);
  }
  return { vid, key, members, setup, vaultKey, addresses, wallets, audit: auditKeys };
}

// A threshold vault: the key comes from the distributed key generation, nobody holds the group secret.
async function formThresholdGroup(m, n, { tamper, audit = false, reload = false, board = null, seeded = false, failPut = null, incomplete = false } = {}) {
  const wallets = Array.from({ length: n }, () => new wasm.WasmWallet("esmeralda"));
  const addresses = wallets.map(addressOf);
  const verify = (a, p, msg, nonce, sig) => wasm.verifyVaultMember(a, p, msg, nonce, sig);
  const vid = board ? C.randomHex(32) : await createRelayVault(base, { m, n, network: "esmeralda", addresses, threshold: true, ...(audit ? { audit: true } : {}) });
  const members = [];
  if (board) await board.setup(vid, addresses);
  for (let slot = 0; slot < n; slot++) {
    if (board) {
      const writer = C.randomHex(32);
      const relay = new OB.OotleVaultRelay(await board.handle(writer), ...boardCfg(board, vid, addresses, slot, wallets[slot], { m, n, network: "esmeralda", addresses, threshold: true, audit, seedShares: seeded, claimed: [] }));
      await relay.bindSlot((message) => M.sign(wallets[slot], "bind", message));
      members.push({ slot, wallet: wallets[slot], token: "", relay, shareSigner: { current: null } });
    } else {
      const token = await M.claimMySlot(base, vid, slot, wallets[slot]);
      members.push({ slot, wallet: wallets[slot], token, relay: new VaultRelay(base, vid, null), shareSigner: { current: null } });
    }
  }
  const vaultKey = C.newSecretKey();
  await M.publishVaultKey(wasm, members[0].relay, members[0].token, addresses, vaultKey);
  for (const mem of members) mem.relay.setKey(await C.importSecretKey(await M.fetchVaultKey(mem.wallet, mem.relay, mem.slot)));
  const auditKeys = audit ? flow.deriveAudit(wasm, "esmeralda", vid, vaultKey) : undefined;
  const definition = seeded ? await DEF.definitionHash({ vid, network: "esmeralda", m, n, addresses, audit, threshold: true, seedShares: true }) : null;
  // A write that does not land: failPut(slot, key) returns "throw" (the write fails) or "drop" (lost quietly).
  if (failPut) for (const mem of members) {
    const put = mem.relay.put.bind(mem.relay);
    mem.relay.put = async (key, ...rest) => {
      const how = failPut(mem.slot, key);
      if (how === "throw") throw new Error("write did not land");
      if (how === "drop") return true;
      return put(key, ...rest);
    };
  }
  for (const mem of members) {
    mem.dkg = seeded ? wasm.WasmDkg.fromSeed(mem.wallet, mem.slot + 1, n, m, definition) : new wasm.WasmDkg("esmeralda", mem.slot + 1, n, m);
    mem.params = { wasm, wallet: mem.wallet, relay: mem.relay, token: mem.token, vid, network: "esmeralda", m, n, slot: mem.slot, addresses, label: `member${mem.slot}`, auditPublicHex: auditKeys?.publicHex, seeded };
  }
  let last = [];
  for (let round = 0; round < 12; round++) {
    last = [];
    for (const mem of members) {
      // A page reload: the key generation is rebuilt from its saved state, as the wallet does from its sealed copy.
      if (reload && !mem.shareSigner.current) mem.dkg = wasm.WasmDkg.fromState(mem.dkg.exportState());
      try {
        last.push(await D.stepDkg(mem.params, mem.dkg, mem.shareSigner, async () => { if (!mem.shareSigner.current) mem.saved = mem.dkg.exportState(); }));
      } catch (e) {
        if (!failPut || e instanceof D.DkgError) throw e;
        last.push({ stage: "error" }); // retried on the next poll, as the wallet does
      }
    }
    if (tamper && round === tamper.afterRound) await tamper.run({ vid, members });
    if (last.every((x) => x.stage === "done")) break;
  }
  if (incomplete) return { vid, members, last, addresses };
  const setup = await D.readThresholdSetup({ wasm, relay: members[0].relay, vid, network: "esmeralda", m, n, addresses, auditPublicHex: auditKeys?.publicHex });
  assert.ok(setup.record, "threshold policy record complete: " + JSON.stringify(last));
  for (const mem of members) {
    mem.signer = mem.shareSigner.current;
    mem.setup = setup;
    mem.myIndex = flow.bindSigner(mem.signer, setup, auditKeys?.secretHex);
  }
  return { vid, members, setup, vaultKey, addresses, wallets, audit: auditKeys, definition };
}

function ctxFor(group, mem, m, n) {
  return {
    wasm, relay: mem.relay, vid: group.vid, network: "esmeralda", m, n, slot: mem.slot, token: mem.token,
    signer: mem.signer, setup: group.setup, myIndex: mem.myIndex, audit: group.audit,
    tipHeight: async () => 10, submit: async () => ({ accepted: true, result: "ACCEPTED" }),
  };
}

async function runSweep(m, n, quorumIdx, label, threshold = false) {
  const g = threshold ? await formThresholdGroup(m, n) : await formGroup(m, n);
  const funder = new wasm.WasmWallet("esmeralda");
  const dep = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
  const deposit = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: dep.outputJson, inputMaskHex: dep.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  const recipient = new wasm.WasmWallet("esmeralda");
  const recipientAddr = recipient.getAddress().toBase58();
  const bySlotOfIndex = (idx) => g.members.find((x) => x.myIndex === idx);
  const proposerCtx = ctxFor(g, g.members[0], m, n);
  const { sid, link } = await flow.createSweep(proposerCtx, { deposit, recipient: recipientAddr, amountMicro: 4_999_000n, feeMicro: 1000n, quorum: quorumIdx });
  const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, m, n)]));
  const relayR = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey())); // recipient has no vault key
  let confirmed = false;
  let view;
  for (let round = 0; round < 40; round++) {
    for (const idx of quorumIdx) {
      view = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true, publish: idx === quorumIdx[0] });
    }
    if (!confirmed) {
      const { request } = await flow.readPaymentRequest(relayR, link);
      if (request) {
        await flow.confirmPayment(relayR, link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d));
        confirmed = true;
      }
    }
    if (view.phase === "published") break;
  }
  check(`${label}: sweep published`, view?.phase === "published", view?.phase);
  if (view?.finalTx) {
    wasm.WasmVaultAssembler.validateFinal(g.setup.record, view.finalTx, 10n);
    check(`${label}: final tx passes consensus validation`, true);
    const tx = JSON.parse(view.finalTx);
    check(`${label}: single input, single output`, tx.body.inputs.length === 1 && tx.body.outputs.length === 1);
  }
  return { g, sid, link, view, deposit, ctxs, recipient, relayR };
}

// Asynchronous signing: approvers never online together. Each visit is a fresh page (a new signer, nothing in
// memory); only the member's saved round store carries over, as localStorage does in the wallet.
async function asyncPayment(threshold) {
  const g = threshold ? await formThresholdGroup(2, 3, { audit: true }) : await formGroup(2, 3, undefined, true);
  const funder = new wasm.WasmWallet("esmeralda");
  const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
  const dep = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  const stores = new Map();
  const signs = new Map();
  const submitted = [];
  const storeOf = (slot) => {
    if (!stores.has(slot)) {
      const m = new Map();
      // `slow`: loading takes a while, so two tabs both read the saved round before either saves.
      stores.set(slot, { slow: false, load: async (sid) => { const out = m.has(sid) ? JSON.parse(m.get(sid)) : null; if (stores.get(slot).slow) await new Promise((r) => setTimeout(r, 40)); return out; }, save: async (sid, r) => void m.set(sid, JSON.stringify(r)), remove: async (sid) => void m.delete(sid), m });
    }
    return stores.get(slot);
  };
  // A new page for this member: a fresh signer from its key, bound again; no round in memory.
  const visit = (mem) => {
    const signer = threshold
      ? wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", mem.signer.exportSecretKeyHex())
      : wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", mem.signer.exportSecretKeyHex());
    flow.bindSigner(signer, g.setup, g.audit?.secretHex);
    const sign = signer.sign.bind(signer);
    signer.sign = (x) => { signs.set(mem.slot, (signs.get(mem.slot) ?? 0) + 1); return sign(x); };
    return { ...ctxFor(g, mem, 2, 3), signer, rounds: storeOf(mem.slot), submit: async (tx) => { submitted.push(tx); return { accepted: true, result: "ACCEPTED" }; } };
  };
  const [a, b] = [g.members[0], g.members[2]];
  const rcp = new wasm.WasmWallet("esmeralda");
  const { pid } = await flow.createPaymentRequest(visit(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n });
  await flow.joinPayment(visit(a), pid); // A approves and closes the page
  await new Promise((r) => setTimeout(r, 5));
  await flow.joinPayment(visit(b), pid); // later, B approves and closes the page
  let view = null, visits = 0;
  for (let r = 0; r < 12 && view?.phase !== "published"; r++) {
    for (const mem of [b, a]) {
      // one visit at a time, never two members at once
      ({ view } = await flow.continuePayment(visit(mem), pid));
      visits++;
      if (view?.phase === "published") break;
    }
  }
  const label = threshold ? "threshold" : "multisig";
  check(`async (${label}): approvers who are never online together finish a payment, one visit at a time`, view?.phase === "published", `${view?.phase} after ${visits} visits`);
  console.log(`    async ${label}: published after ${visits} visits in turn`);
  if (view?.finalTx) wasm.WasmVaultAssembler.validateFinal(g.setup.record, view.finalTx, 10n);
  check(`async (${label}): each approver signed exactly once across all its visits`, signs.get(a.slot) === 1 && signs.get(b.slot) === 1, JSON.stringify([...signs]));
  check(`async (${label}): the sent transaction is the final one, and saved rounds are gone after sending`,
    submitted.length >= 1 && submitted.every((t) => t === view.finalTx) && (await (async () => { await flow.continuePayment(visit(a), pid); await flow.continuePayment(visit(b), pid); return !storeOf(a.slot).m.size && !storeOf(b.slot).m.size; })()));

  // Two tabs of the same member at once, on a new payment: one signature, one partial.
  const d2 = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
  const dep2 = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: d2.outputJson, inputMaskHex: d2.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  signs.clear();
  storeOf(a.slot).slow = true;
  const { pid: pid2 } = await flow.createPaymentRequest(visit(a), { deposit: dep2, recipient: rcp.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
  await flow.joinPayment(visit(a), pid2);
  await new Promise((r) => setTimeout(r, 5));
  await flow.joinPayment(visit(b), pid2);
  let v2 = null;
  for (let r = 0; r < 12 && v2?.phase !== "published"; r++) {
    const out = await Promise.all([flow.continuePayment(visit(a), pid2), flow.continuePayment(visit(a), pid2), flow.continuePayment(visit(b), pid2)]);
    v2 = out[2].view;
  }
  check(`async (${label}): two tabs of one member at once still sign once`, v2?.phase === "published" && signs.get(a.slot) === 1, `${v2?.phase} ${JSON.stringify([...signs])}`);
}

// Money sent to a vault is never without its record: it is saved before the send and posted once mined, whatever the
// network answered.
async function fundingRecords() {
  const g = await formGroup(2, 3);
  const a = g.members[0];
  const chain = new Set();
  const base = ctxFor(g, a, 2, 3);
  const ctx = { ...base, onChain: async (h) => chain.has(h) };
  const mine = (d) => chain.add(wasm.vaultOutputHash(ctx.network, d.outputJson));
  const kept = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    const w = new wasm.WasmWallet("esmeralda"), store = () => SH.fundingStore(w, g.vid);
    const funder = new wasm.WasmWallet("esmeralda");
    const build = (v) => { const d = JSON.parse(funder.createVaultInput(g.setup.record, BigInt(v))); return { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: String(v), fundedAt: Date.now() }; };
    const has = async (d) => (await flow.listDeposits(ctx)).filter((x) => x.outputJson === d.outputJson).length;
    const ok = build(1_000_000);
    let savedFirst = 0;
    const r1 = await flow.fundVault(ctx, store(), ok, async () => { savedFirst = (await store().list()).length; return { accepted: true, result: "ACCEPTED" }; });
    check("funding: the record is saved before the money is sent, posted on acceptance, then forgotten", savedFirst === 1 && r1.status === "recorded" && (await has(ok)) === 1 && (await store().list()).length === 0, `${savedFirst} ${JSON.stringify(r1)}`);
    const lost = build(2_000_000);
    const r2 = await flow.fundVault(ctx, store(), lost, async () => { throw new Error("timeout"); });
    check("funding: a lost answer keeps the record and shows no deposit yet", r2.status === "unknown" && (await has(lost)) === 0 && (await store().list()).length === 1);
    check("funding: nothing is posted while the chain has not seen it", (await flow.settleFundings(ctx, store())) === 0 && (await has(lost)) === 0);
    const other = new wasm.WasmWallet("esmeralda");
    check("funding: another wallet in this browser cannot read the saved record", (await SH.fundingStore(other, g.vid).list()).length === 0 && !Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i))).some((x) => x.includes(lost.inputMaskHex)));
    mine(lost);
    check("funding: once mined it is posted (page reopened), once", (await flow.settleFundings(ctx, store())) === 1 && (await has(lost)) === 1 && (await flow.settleFundings(ctx, store())) === 0 && (await store().list()).length === 0);
    const refused = build(3_000_000);
    const r3 = await flow.fundVault(ctx, store(), refused, async () => ({ accepted: false, result: "AlreadyInMempool" }));
    mine(refused);
    check("funding: a refusal after the money did move still ends with a record", r3.status === "refused" && (await flow.settleFundings(ctx, store())) === 1 && (await has(refused)) === 1);
    const down = build(4_000_000);
    const broken = { ...ctx, relay: { put: async () => { throw new Error("relay down"); } } };
    const r4 = await flow.fundVault(broken, store(), down, async () => ({ accepted: true, result: "ACCEPTED" }));
    mine(down);
    const whileDown = await flow.settleFundings(broken, store());
    check("funding: the mailbox being down keeps the record until it is back", r4.status === "unrecorded" && whileDown === 0 && (await flow.settleFundings(ctx, store())) === 1 && (await has(down)) === 1);
    const never = { ...build(5_000_000), fundedAt: Date.now() - 31 * 24 * 3600_000 };
    await flow.fundVault(ctx, store(), never, async () => { throw new Error("timeout"); });
    const noNode = { ...ctx, onChain: async () => { throw new Error("no node"); } };
    await flow.settleFundings(noNode, store());
    const afterNoNode = (await store().list()).length;
    await flow.settleFundings(ctx, store());
    check("funding: an old record is dropped only when the node says it was never mined", afterNoNode === 1 && (await store().list()).length === 0);
    let sent = false;
    await expectThrow("funding: a wrongly built deposit is refused before anything is sent", () => flow.fundVault(ctx, store(), { ...build(6_000_000), inputMaskHex: "11".repeat(32) }, async () => { sent = true; return { accepted: true, result: "" }; }));
    const full = { ...store(), save: async () => { throw new Error("storage full"); } };
    await expectThrow("funding: if the record cannot be saved, nothing is sent", () => flow.fundVault(ctx, full, build(6_000_000), async () => { sent = true; return { accepted: true, result: "" }; }));
    check("funding: neither of those sent anything", sent === false);
  } finally { globalThis.localStorage = kept; }
}

// A refused send, explained from the chain: this payment already mined, the deposit spent by something
// else, the deposit never mined, or no answer. Only this browser's own finding stops counting a deposit.
// Deposit records are written by members, so a wallet counts only records this vault can spend (audit W2).
async function forgedDeposits() {
  const g = await formGroup(2, 3, null, true);
  const [honest, evil, other] = g.members;
  const ctx = ctxFor(g, other, 2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
  const real = await flow.postDeposit(honest.relay, honest.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  const d2 = JSON.parse(funder.createVaultInput(g.setup.record, 1_000_000n));
  // 1: a record under another key claiming the real deposit's id, newer, bigger, with a garbage mask.
  await evil.relay.put(`dep/${"ee".repeat(4)}`, evil.token, { id: real.id, outputJson: real.outputJson, inputMaskHex: "11".repeat(32), valueMicro: "999000000", fundedAt: Date.now() + 1000 });
  // 2: a made-up deposit under its own key (a real vault output, wrong mask). 3: a real output, wrong value.
  await evil.relay.put(`dep/${"ff".repeat(4)}`, evil.token, { id: "ff".repeat(4), outputJson: real.outputJson, inputMaskHex: "22".repeat(32), valueMicro: "5000000000", fundedAt: Date.now() });
  await evil.relay.put(`dep/${"dd".repeat(4)}`, evil.token, { id: "dd".repeat(4), outputJson: d2.outputJson, inputMaskHex: d2.inputMaskHex, valueMicro: "9000000", fundedAt: Date.now() });
  // 4: another vault's output with its own correct mask and value.
  const g2 = await formGroup(2, 3, null, true);
  const x = JSON.parse(funder.createVaultInput(g2.setup.record, 2_000_000n));
  await evil.relay.put(`dep/${"cc".repeat(4)}`, evil.token, { id: "cc".repeat(4), outputJson: x.outputJson, inputMaskHex: x.inputMaskHex, valueMicro: "2000000", fundedAt: Date.now() });
  // and one genuine second deposit, written by the same member: honest records from anyone still count
  const genuine = await flow.postDeposit(evil.relay, evil.token, { outputJson: d2.outputJson, inputMaskHex: d2.inputMaskHex, valueMicro: "1000000", fundedAt: Date.now() });
  // 5: a fully valid record (another real vault output, its true mask and value) under another key, claiming the real
  // deposit's id and newer: valid on its own, so only the key check keeps it from shadowing the 5 tTARI deposit
  await evil.relay.put(`dep/${"ab".repeat(4)}`, evil.token, { id: real.id, outputJson: d2.outputJson, inputMaskHex: d2.inputMaskHex, valueMicro: "1000000", fundedAt: Date.now() + 2000 });
  // 6: a valid copy of the real deposit under a new id of its own: same output, so it must not count twice
  await evil.relay.put(`dep/${"ba".repeat(4)}`, evil.token, { ...real, id: "ba".repeat(4), fundedAt: real.fundedAt - 1000 });
  const book = await flow.readBook(ctx);
  const total = flow.unusedDeposits(book, () => true).reduce((a, y) => a + BigInt(y.valueMicro), 0n);
  const shown = book.deposits.filter((y) => y.outputJson === real.outputJson);
  check("deposits: a record reusing a real deposit's id under another key does not replace it", shown.length === 1 && shown[0].inputMaskHex === real.inputMaskHex && shown[0].valueMicro === "5000000", JSON.stringify(shown.map((y) => y.id)));
  check("deposits: made-up, wrong-value and other-vault records are not counted; genuine ones are", total === 6_000_000n && book.deposits.length === 2 && book.deposits.some((y) => y.id === genuine.id), `${total} from ${book.deposits.map((y) => y.id).join(",")}`);
  check("deposits: a forged record cannot be resolved for a payment", (await flow.resolveDeposit(ctx, "ff".repeat(4))) === null && (await flow.resolveDeposit(ctx, "dd".repeat(4))) === null && (await flow.resolveDeposit(ctx, real.id))?.inputMaskHex === real.inputMaskHex);
  // A kit holding a forged record under the real id, merged ahead of a backup holding the real record: the real one survives.
  const forgedSameId = { ...real, inputMaskHex: "11".repeat(32), valueMicro: "999000000" };
  const merged = MV.mergeSpendable(wasm, g.setup.record, [], [forgedSameId], [real]);
  check("deposits: a forged record earlier in a merge does not push out the real record with its id", merged.length === 1 && merged[0].inputMaskHex === real.inputMaskHex && merged[0].valueMicro === "5000000", JSON.stringify(merged.map((y) => [y.id, y.valueMicro])));
  // A payment from the real record: neither it nor the copy of the same output is still available.
  const rcpt = new wasm.WasmWallet("esmeralda");
  await flow.createPaymentRequest(ctx, { deposit: real, recipient: rcpt.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
  const book2 = await flow.readBook(ctx);
  const free2 = flow.unusedDeposits(book2, (p) => p.phase !== "cancelled");
  check("deposits: once a payment uses a deposit, a copy of it under another id is not available either", !free2.some((y) => y.outputJson === real.outputJson) && free2.length === 1, free2.map((y) => y.id).join(","));
  check("deposits: the recovery kit list holds only the real records", KIT.mergeDeposits(flow.unusedDeposits(book, () => true)).every((y) => flow.depositValid(wasm, g.setup.record, y)));
}

// Any member can write a send record. One saying the network accepted a payment must not make it "published"
// on its own: not before the transaction exists, not without this browser seeing it on chain or sending it.
// Any member can write a payment's session item (write-once). For a payment request it must keep the request's
// receipt terms: not drop a receipt the request asked for, and not take the receipt from another key.
async function forgedSessions() {
  const g = await formGroup(2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const rcp = new wasm.WasmWallet("esmeralda");
  const [a, evil, b] = g.members;
  const ctx = (mem) => ctxFor(g, mem, 2, 3);
  async function request(requireReceipt) {
    const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep = await flow.postDeposit(a.relay, a.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const { pid, link } = await flow.createPaymentRequest(ctx(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, requireReceipt });
    await flow.joinPayment(ctx(a), pid);
    await new Promise((r) => setTimeout(r, 5));
    await flow.joinPayment(ctx(b), pid);
    return { dep, pid, link };
  }
  // The session the member writes first, before any honest wallet creates it.
  async function forge(p, { waive, receiptKey }) {
    const quorum = [a.myIndex, b.myIndex].sort((x, y) => x - y);
    const asm = wasm.WasmVaultAssembler.withChange(g.setup.record, JSON.stringify(quorum), randomBytes(32).toString("hex"), p.dep.outputJson, rcp.getAddress().toBase58(), 2_000_000n, 1000n, 5_000_000n - 2_000_000n - 1000n);
    if (waive) asm.waiveReceipt();
    const meta = { sid: p.pid, depositId: p.dep.id, session: asm.sessionJson(), nonces: asm.exportNonces(), receiptKey, createdBy: evil.slot, createdAt: Date.now() };
    asm.free();
    return evil.relay.put(`sweep/${p.pid}/meta`, evil.token, meta);
  }
  const p1 = await request(true);
  check("sessions: the forged session was written first", await forge(p1, { waive: true, receiptKey: p1.link.receiptKey }));
  check("sessions: a session that drops the receipt the request asked for is refused", (await flow.readSweep(ctx(a), p1.pid)) === null && (await flow.readPayment(ctx(b), p1.pid))?.sweep == null);
  const p2 = await request(false);
  await forge(p2, { waive: true, receiptKey: p1.link.receiptKey });
  check("sessions: a session that takes the receipt from another key is refused", (await flow.readSweep(ctx(a), p2.pid)) === null);
  const p3 = await request(false);
  await forge(p3, { waive: false, receiptKey: p3.link.receiptKey });
  check("sessions: a session that asks for a receipt the request did not is refused too", (await flow.readSweep(ctx(a), p3.pid)) === null);
  const p4 = await request(true);
  await forge(p4, { waive: false, receiptKey: p4.link.receiptKey });
  check("sessions: a session any member wrote that keeps the request's terms is accepted", (await flow.readSweep(ctx(a), p4.pid))?.terms.receiptWaived === false);
}

async function forgedSendReports() {
  const g = await formGroup(2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const rcp = new wasm.WasmWallet("esmeralda");
  const [a, evil, b] = g.members;
  const H = (json) => wasm.vaultOutputHash("esmeralda", json);
  const realNow = Date.now;
  const at = async (ms, f) => { Date.now = () => realNow() + ms; try { return await f(); } finally { Date.now = realNow; } };
  const forge = (sid, extra = {}) => evil.relay.put(`sweep/${sid}/pub-${Math.random().toString(16).slice(2, 10)}`, evil.token, { accepted: true, result: "ACCEPTED", at: Date.now(), ...extra });
  const set = () => { const s = new Set(); return { has: (x) => s.has(x), add: (x) => void s.add(x), s }; };

  async function setup({ amount = 2_000_000n } = {}) {
    const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep = await flow.postDeposit(a.relay, a.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const st = { node: "NOT_SENT", sends: 0, chain: new Set(), asked: 0, confirmed: new Map(), rounds: new Map() };
    const ctx = (mem) => {
      if (!st.confirmed.has(mem.slot)) {
        st.confirmed.set(mem.slot, set());
        const m = new Map();
        st.rounds.set(mem.slot, { load: async (sid) => (m.has(sid) ? JSON.parse(m.get(sid)) : null), save: async (sid, r) => void m.set(sid, JSON.stringify(r)), remove: async (sid) => void m.delete(sid) });
      }
      return {
        ...ctxFor(g, mem, 2, 3), spent: set(), confirmed: st.confirmed.get(mem.slot), rounds: st.rounds.get(mem.slot),
        submit: async () => { st.sends++; return { accepted: st.node === "ACCEPTED", result: st.node }; },
        onChain: async (h) => { st.asked++; return st.chain.has(h); },
      };
    };
    const { pid } = await flow.createPaymentRequest(ctx(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: amount, feeMicro: 1000n });
    await flow.joinPayment(ctx(a), pid);
    await new Promise((r) => setTimeout(r, 5));
    await flow.joinPayment(ctx(b), pid);
    return { dep, pid, st, ctx };
  }
  const round = async (p, opts) => { let v; for (const mem of [b, a]) ({ view: v } = await flow.continuePayment(p.ctx(mem), p.pid, opts)); return v; };

  // 1. A report written while the payment is still being signed.
  {
    const p = await setup();
    await round(p);
    const sid = (await flow.readPayment(p.ctx(a), p.pid)).sweep.sid;
    await forge(sid, { at: Date.now() + 1e12 });
    const early = await flow.readSweep(p.ctx(b), sid);
    check("sent reports: a report before the transaction exists does not mark the payment sent", early.phase !== "published" && early.published === null, early.phase);
    p.st.node = "ACCEPTED";
    for (let r = 0; r < 12 && p.st.sends === 0; r++) await round(p);
    const [vb, va] = [await flow.readSweep(p.ctx(b), sid), await flow.readSweep(p.ctx(a), sid)];
    check("sent reports: signing continues past an early report and the payment is sent automatically", p.st.sends === 1 && vb.phase === "published", `${vb.phase} sends=${p.st.sends}`);
    check("sent reports: the member who did not send sees it as reported, not sent, until the chain shows it", va.phase === "ready" && va.published?.accepted === true, va.phase);
  }

  // 2. A report written once the transaction exists, when the network has not taken it.
  {
    const p = await setup();
    p.st.node = "NETWORK_DOWN";
    let v;
    for (let r = 0; r < 12 && !v?.finalTx; r++) v = await round(p);
    const sid = v.sid;
    const s0 = p.st.sends;
    await forge(sid, { at: Date.now() + 1e12 });
    const seen = await flow.readSweep(p.ctx(evil), sid);
    check("sent reports: an unconfirmed report leaves the payment ready, with the report shown", seen.phase === "ready" && seen.published?.accepted === true, seen.phase);
    check("sent reports: a report's time in the future is read as now", seen.published.at <= Date.now() && seen.lastSendAt <= Date.now());
    const book = await flow.readBook(p.ctx(evil));
    check("sent reports: no change deposit appears from an unconfirmed report", !book.deposits.some((d) => d.id === `chg-${sid}`));
    check("sent reports: the deposit is still counted as unused", flow.unusedDeposits(book, (x) => x.phase === "published").some((d) => d.id === p.dep.id));
    await at(2 * 60_000, () => round(p));
    check("sent reports: automatic sending waits while the report is recent", p.st.sends === s0, `${p.st.sends - s0} sends`);
    p.st.node = "ACCEPTED";
    await at(11 * 60_000, () => round(p));
    const after = await flow.readSweep(p.ctx(b), sid);
    check("sent reports: after the pause this wallet sends again by itself and then knows it was sent", p.st.sends === s0 + 1 && after.phase === "published", `${p.st.sends - s0} ${after.phase}`);
  }

  // 3. The member's own click sends at once despite a report.
  {
    const p = await setup();
    p.st.node = "NETWORK_DOWN";
    let v;
    for (let r = 0; r < 12 && !v?.finalTx; r++) v = await round(p);
    await forge(v.sid);
    const s0 = p.st.sends;
    p.st.node = "ACCEPTED";
    const { view } = await flow.continuePayment(p.ctx(a), p.pid, { publish: true });
    check("sent reports: the member's own click sends despite a recent report", p.st.sends === s0 + 1 && view.phase === "published", `${p.st.sends - s0} ${view.phase}`);
  }

  // 4. A genuine send by one member: the others see it as sent once an output of it is on chain, asking the node
  //    at most every 20 seconds; the change then appears.
  {
    const p = await setup();
    p.st.node = "NETWORK_DOWN";
    let v;
    for (let r = 0; r < 12 && !v?.finalTx; r++) v = await round(p);
    const sid = v.sid;
    p.st.node = "ACCEPTED";
    await flow.continuePayment(p.ctx(a), p.pid, { publish: true });
    const r1 = await flow.readSweep(p.ctx(evil), sid);
    const asked1 = p.st.asked;
    const r2 = await flow.readSweep(p.ctx(evil), sid);
    check("sent reports: another member does not trust the sender's record before the chain shows it", r1.phase === "ready" && r2.phase === "ready");
    check("sent reports: the chain is asked at most every 20 seconds per payment", p.st.asked === asked1, `${p.st.asked - asked1} more`);
    for (const o of JSON.parse(v.finalTx).body.outputs) p.st.chain.add(H(JSON.stringify(o)));
    const r3 = await at(21_000, () => flow.readSweep(p.ctx(evil), sid));
    const r4 = await flow.readSweep(p.ctx(evil), sid);
    check("sent reports: once an output is on chain another member sees it sent, and remembers it", r3.phase === "published" && r4.phase === "published" && p.st.confirmed.get(evil.slot).has(sid), `${r3.phase} ${r4.phase}`);
    const book = await flow.readBook(p.ctx(evil));
    check("sent reports: the change of a confirmed payment appears", book.deposits.some((d) => d.id === `chg-${sid}`));
  }

  // 5. A refusal after a report: the deposit is not concluded spent while the report may be a pending payment.
  {
    const p = await setup();
    p.st.node = "NETWORK_DOWN";
    let v;
    for (let r = 0; r < 12 && !v?.finalTx; r++) v = await round(p);
    await forge(v.sid);
    p.st.chain.add(H(p.dep.outputJson));
    p.st.node = "DOUBLE_SPEND";
    const cx = p.ctx(a);
    const { view: rv } = await flow.continuePayment(cx, p.pid, { publish: true });
    check("sent reports: a refusal while a report is pending does not mark the deposit spent", !cx.spent.has(p.dep.id));
    check("sent reports: the member's refused send is still shown next to the report", rv.published?.accepted === true && rv.refused?.result === "DOUBLE_SPEND" && rv.refused.at >= rv.published.at, JSON.stringify([rv.published, rv.refused]));
  }
}

// A member signs over the gates saved in its round record, never over others (one-time nonces).
async function gatePin() {
  const g = await formGroup(2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const rcp = new wasm.WasmWallet("esmeralda");
  const [a, , b] = g.members;
  async function run(tamper) {
    const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep = await flow.postDeposit(a.relay, a.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const stores = new Map();
    const storeOf = (slot) => {
      if (!stores.has(slot)) { const m = new Map(); stores.set(slot, { m, load: async (sid) => (m.has(sid) ? JSON.parse(m.get(sid)) : null), save: async (sid, r) => void m.set(sid, JSON.stringify(r)), remove: async (sid) => void m.delete(sid) }); }
      return stores.get(slot);
    };
    // Member a's signer "crashes" the first time it is asked to sign: after the gates were saved, before signing.
    let crashes = 1;
    const aSigner = Object.create(a.signer);
    aSigner.sign = function (gatesJson) { if (crashes-- > 0) throw new Error("page closed"); return a.signer.sign(gatesJson); };
    const ctx = (mem) => ({ ...ctxFor(g, mem, 2, 3), ...(mem === a ? { signer: aSigner } : {}), rounds: storeOf(mem.slot), submit: async () => ({ accepted: true, result: "ACCEPTED" }) });
    const { pid } = await flow.createPaymentRequest(ctx(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
    await flow.joinPayment(ctx(a), pid);
    await new Promise((r) => setTimeout(r, 5));
    await flow.joinPayment(ctx(b), pid);
    let crashed = false;
    for (let r = 0; r < 12 && !crashed; r++) {
      for (const mem of [b, a]) {
        try { await flow.continuePayment(ctx(mem), pid); } catch (e) { if (/page closed/.test(e.message)) crashed = true; else throw e; }
        if (crashed) break;
      }
    }
    const sid = (await flow.readPayment(ctx(a), pid)).sweep.sid;
    const rec = await storeOf(a.slot).load(sid);
    if (tamper) await storeOf(a.slot).save(sid, { ...rec, gates: rec.gates.replace(/[0-9a-f]{8}"/, '00000000"') });
    let err = null, v = null;
    for (let r = 0; r < 6 && v?.phase !== "published"; r++) {
      for (const mem of [a, b]) {
        try { ({ view: v } = await flow.continuePayment(ctx(mem), pid)); } catch (e) { if (mem === a) err = e; else throw e; }
      }
    }
    return { crashed, rec, err, v, partialPosted: (await flow.readSweep(ctx(b), sid)).partials[(await flow.readSweep(ctx(b), sid)).terms.quorum.indexOf(a.myIndex)] !== null };
  }
  const ok = await run(false);
  check("gates: the gates are saved before signing", ok.crashed && typeof ok.rec?.gates === "string" && !ok.rec.partial);
  check("gates: after a crash before signing, the same gates are signed and the payment completes", ok.err === null && ok.v?.phase === "published", `${ok.err?.message} ${ok.v?.phase}`);
  const bad = await run(true);
  check("gates: a round saved over other gates refuses to sign and posts nothing", /will not sign it again/.test(bad.err?.message ?? "") && !bad.partialPosted && bad.v?.phase !== "published", `${bad.err?.message} ${bad.partialPosted}`);
}

// Deposits whose records were lost, rebuilt from the chain with the audit key, and spendable again.
async function recoveredDeposits() {
  const g = await formGroup(2, 3, undefined, true);
  const funder = new wasm.WasmWallet("esmeralda");
  const rcp = new wasm.WasmWallet("esmeralda");
  const [a, evil, b] = g.members;
  const H = (json) => wasm.vaultOutputHash("esmeralda", json);
  const rounds = new Map();
  const ctx = (mem) => {
    if (!rounds.has(mem.slot)) { const m = new Map(); rounds.set(mem.slot, { load: async (sid) => (m.has(sid) ? JSON.parse(m.get(sid)) : null), save: async (sid, r) => void m.set(sid, JSON.stringify(r)), remove: async (sid) => void m.delete(sid) }); }
    return { ...ctxFor(g, mem, 2, 3), rounds: rounds.get(mem.slot) };
  };
  // The "chain": outputs by hash. Deposit 1 never got a record; deposit 2 has one; one output belongs to another vault.
  const chain = new Map();
  const lost = JSON.parse(funder.createVaultInput(g.setup.record, 4_000_000n));
  const kept = JSON.parse(funder.createVaultInput(g.setup.record, 1_000_000n));
  const lost2 = JSON.parse(funder.createVaultInput(g.setup.record, 2_000_000n));
  const g2 = await formGroup(2, 3, undefined, true);
  const foreign = JSON.parse(funder.createVaultInput(g2.setup.record, 7_000_000n));
  for (const x of [lost, kept, lost2, foreign]) chain.set(H(x.outputJson), x.outputJson);
  await flow.postDeposit(a.relay, a.token, { outputJson: kept.outputJson, inputMaskHex: kept.inputMaskHex, valueMicro: "1000000", fundedAt: Date.now() });
  // Another member took the id the second lost output would get, with junk.
  await evil.relay.put(`dep/${H(lost2.outputJson).slice(0, 16)}`, evil.token, { junk: true });
  const fetchOutput = async (h) => chain.get(h) ?? null;
  const hashes = [...chain.keys()];
  const added = await flow.recoverFromChain(ctx(b), hashes, fetchOutput);
  const book = await flow.readBook(ctx(a));
  const total = flow.unusedDeposits(book, () => true).reduce((x, y) => x + BigInt(y.valueMicro), 0n);
  check("recover: the outputs missing from the records are added, nothing else", added.length === 2 && total === 7_000_000n && book.deposits.length === 3, `${added.length} added, ${total}`);
  check("recover: a recovered record carries the right mask and value", added.every((d) => flow.depositValid(wasm, g.setup.record, d)) && added.some((d) => d.inputMaskHex === lost.inputMaskHex && d.valueMicro === "4000000"));
  check("recover: an id another member took is not a dead end", added.some((d) => d.outputJson === lost2.outputJson && d.id === H(lost2.outputJson).slice(16, 32)));
  check("recover: running it again adds nothing", (await flow.recoverFromChain(ctx(a), hashes, fetchOutput)).length === 0);
  const swapped = await flow.recoverFromChain(ctx(a), [H(foreign.outputJson)], async () => lost.outputJson);
  check("recover: an output whose JSON does not hash to what was asked is skipped, as is another vault's", swapped.length === 0 && (await flow.recoverFromChain(ctx(a), [H(foreign.outputJson)], fetchOutput)).length === 0);
  const plain = await formGroup(2, 3);
  await expectThrow("recover: a vault without an audit key cannot read its deposits from the chain", () => flow.recoverFromChain(ctxFor(plain, plain.members[0], 2, 3), hashes, fetchOutput));
  // A real output as the node returns it (scripts/fixtures): it parses in the functions recovery uses, has the
  // same shape as the wasm's own output JSON, and, not being the vault's, is not added.
  const fixture = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "esmeralda-output-node.json"), "utf8"));
  const nodeJson = JSON.stringify(fixture.output);
  const shape = (o) => JSON.stringify(Object.keys(o).sort()) + typeof o.commitment + typeof o.script;
  check("recover: the node's output JSON hashes to the hash the chain knows it by", H(nodeJson) === fixture.hash);
  check("recover: the node's output JSON has the same shape as the wasm's", shape(fixture.output) === shape(JSON.parse(lost.outputJson)), `${shape(fixture.output)} vs ${shape(JSON.parse(lost.outputJson))}`);
  check("recover: the node's output JSON opens with the audit key (as not this vault's) without a parse error", wasm.vaultAuditOpen(g.setup.record, g.audit.secretHex, nodeJson) === "null");
  check("recover: a node output that is not the vault's is not added", (await flow.recoverFromChain(ctx(a), [fixture.hash], async () => nodeJson)).length === 0);
  // The recovered deposit pays like any other.
  const dep = added.find((d) => d.outputJson === lost.outputJson);
  const { pid } = await flow.createPaymentRequest(ctx(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 1_500_000n, feeMicro: 1000n });
  await flow.joinPayment(ctx(a), pid);
  await new Promise((r) => setTimeout(r, 5));
  await flow.joinPayment(ctx(b), pid);
  let v;
  for (let r = 0; r < 12 && v?.phase !== "published"; r++) for (const mem of [b, a]) ({ view: v } = await flow.continuePayment(ctx(mem), pid));
  check("recover: a recovered deposit is spent by a payment like any other", v?.phase === "published" && !!v.finalTx, v?.phase);
  if (v?.finalTx) wasm.WasmVaultAssembler.validateFinal(g.setup.record, v.finalTx, 10n);
}

// A chain scan tells this browser which deposit records name outputs already spent (an old backup's, say).
async function spentFromChain() {
  const g = await formGroup(2, 3, undefined, true);
  const funder = new wasm.WasmWallet("esmeralda");
  const [a, evil] = g.members;
  const H = (json) => wasm.vaultOutputHash("esmeralda", json);
  const spentSet = () => { const s = new Set(); return { has: (x) => s.has(x), add: (x) => void s.add(x) }; };
  const ctx = { ...ctxFor(g, a, 2, 3), spent: spentSet() };
  const mk = async (v) => { const d = JSON.parse(funder.createVaultInput(g.setup.record, v)); return flow.postDeposit(a.relay, a.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: String(v), fundedAt: Date.now() }); };
  const old = await mk(3_000_000n), live = await mk(2_000_000n);
  await evil.relay.put(`dep/${"cd".repeat(8)}`, evil.token, { ...old, id: "cd".repeat(8) });
  const byOutput = await flow.depositsByOutput(ctx);
  check("spent scan: every counted deposit is watched by its output hash", byOutput.size === 2 && byOutput.has(H(old.outputJson)) && byOutput.has(H(live.outputJson)));
  // The scan starts after both deposits were mined; one block spends the old one (and some unrelated output).
  const blocks = [{ height: 500, outputs: [], inputHashes: ["ff".repeat(32), H(old.outputJson)] }];
  const deps = { probe: () => null, scriptHex: "", watch: new Set(byOutput.keys()) };
  const ledger = A.summarize(await A.buildLedger(blocks, deps));
  check("spent scan: the scan reports the watched output it saw spent, and only that", ledger.spentWatched.length === 1 && ledger.spentWatched[0] === H(old.outputJson));
  const n = flow.markSpentFromChain(ctx, byOutput, ledger.spentWatched);
  const book = await flow.readBook(ctx);
  check("spent scan: the spent deposit, and any copy of its record, is no longer counted", n === 1 && book.deposits.length === 1 && book.deposits[0].id === live.id, book.deposits.map((d) => d.id).join(","));
  const other = await flow.readBook({ ...ctxFor(g, evil, 2, 3), spent: spentSet() });
  check("spent scan: it is this browser's finding only; another browser still counts it until its own scan", other.deposits.length === 2);
  // A deposit a payment uses is not counted, so the scan does not watch it: the vault's own payment spending
  // it must not be reported as a counted deposit already spent.
  const rcpt = new wasm.WasmWallet("esmeralda");
  await flow.createPaymentRequest(ctx, { deposit: book.deposits[0], recipient: rcpt.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
  const byOutput2 = await flow.depositsByOutput(ctx);
  check("spent scan: a deposit a payment uses is not watched", !byOutput2.has(H(live.outputJson)) && byOutput2.size === 0, [...byOutput2.keys()].join(","));
  check("spent scan: so its payment being mined marks nothing", flow.markSpentFromChain(ctx, byOutput2, [H(live.outputJson)]) === 0);
  const rec = await flow.recordedOutputs(ctx);
  check("spent scan: the recorded outputs still name it, so the scan does not call it missing", rec.has(H(live.outputJson)) && !rec.has(H(old.outputJson)) && rec.size === 1);
}

async function refusedSends() {
  const g = await formGroup(2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const rcp = new wasm.WasmWallet("esmeralda");
  const [a, b] = [g.members[0], g.members[2]];
  const H = (json) => wasm.vaultOutputHash("esmeralda", json);
  const spentOf = () => { const set = new Set(); return { has: (id) => set.has(id), add: (id) => void set.add(id), set }; };
  const stores = new Map();
  const storeOf = (slot) => {
    if (!stores.has(slot)) { const m = new Map(); stores.set(slot, { load: async (sid) => (m.has(sid) ? JSON.parse(m.get(sid)) : null), save: async (sid, r) => void m.set(sid, JSON.stringify(r)), remove: async (sid) => void m.delete(sid) }); }
    return stores.get(slot);
  };
  // One payment to the point of sending; `send` decides the node's answer, `onChain` the chain's.
  async function pay({ result, onChain, spent = spentOf() }) {
    const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep = await flow.postDeposit(a.relay, a.token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const asked = [];
    let sends = 0;
    let pid = null;
    // The hashes of the outputs of this payment's final transaction, read back from the board.
    const finalOuts = async () => {
      const fin = (await flow.readPayment(ctxFor(g, a, 2, 3), pid))?.sweep?.finalTx;
      return new Set(fin ? JSON.parse(fin).body.outputs.map((o) => H(JSON.stringify(o))) : []);
    };
    const ctx = (mem) => ({
      ...ctxFor(g, mem, 2, 3), rounds: storeOf(mem.slot), spent,
      submit: async () => { sends++; return { accepted: result === "ACCEPTED", result }; },
      ...(onChain === undefined ? {} : { onChain: async (h) => { asked.push(h); return onChain(h, dep, await finalOuts()); } }),
    });
    ({ pid } = await flow.createPaymentRequest(ctx(a), { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n }));
    await flow.joinPayment(ctx(a), pid);
    await new Promise((r) => setTimeout(r, 5));
    await flow.joinPayment(ctx(b), pid);
    let view = null;
    // Members visit without clicking send; the first automatic send happens once the payment is signed.
    for (let r = 0; r < 12 && !view?.published; r++) for (const mem of [b, a]) ({ view } = await flow.continuePayment(ctx(mem), pid));
    return { dep, pid, view, asked, sends: () => sends, ctx, spent };
  }

  const already = await pay({ result: "ALREADY_MINED", onChain: () => true });
  check("refused: a payment already in a block (sent by a member whose record was lost) counts as sent", already.view?.phase === "published" && already.view.published.result === "ALREADY_MINED", `${already.view?.phase} ${already.view?.published?.result}`);
  const outs = already.view?.finalTx ? JSON.parse(already.view.finalTx).body.outputs.map((o) => H(JSON.stringify(o))) : [];
  check("refused: the output looked up is one of the final transaction's own outputs", already.asked.length === 1 && outs.includes(already.asked[0]), `${already.asked.length} asked`);
  // Only the outputs a block holding this transaction would have: with those on chain, the payment is in.
  const exact = await pay({ result: "ALREADY_MINED", onChain: (h, dep, outs) => h === H(dep.outputJson) || outs.has(h) });
  check("refused: the final transaction has a change output too, and either one is enough", (await (async () => { const v = exact.view; return v?.finalTx && JSON.parse(v.finalTx).body.outputs.length === 2; })()));
  for (const i of [0, 1]) {
    const one = await pay({ result: "ALREADY_MINED", onChain: (h, dep, outs) => h === H(dep.outputJson) || [...outs][i] === h });
    check(`refused: output ${i + 1} of 2 alone on chain shows the payment went through`, one.view?.phase === "published", one.view?.phase);
  }
  const otherOuts = await pay({ result: "ALREADY_MINED", onChain: (h, dep) => h === H(dep.outputJson) || outs.includes(h) });
  check("refused: another payment's outputs on chain do not count as this one", otherOuts.view?.published?.depositSpent === true && otherOuts.view.phase === "ready");
  check("refused: with exactly the final transaction's outputs on chain, it counts as sent", exact.view?.phase === "published", `${exact.view?.phase} ${JSON.stringify(exact.view?.published)}`);

  const spent = await pay({ result: "ALREADY_MINED", onChain: (h, dep) => h === H(dep.outputJson) });
  check("refused: a deposit spent by something else is named, and this browser stops counting it",
    spent.view?.published?.depositSpent === true && spent.view.phase === "ready" && spent.spent.has(spent.dep.id), JSON.stringify(spent.view?.published));
  const book = await flow.readBook(spent.ctx(a));
  check("refused: the spent deposit is gone from this browser's book", !book.deposits.some((x) => x.id === spent.dep.id));
  const before = spent.sends();
  // Two minutes later, past the wait between automatic sends.
  const realNow = Date.now;
  Date.now = () => realNow() + 120_000;
  try {
    for (let i = 0; i < 3; i++) await flow.continuePayment(spent.ctx(a), spent.pid);
  } finally {
    Date.now = realNow;
  }
  check("refused: open pages do not keep resending a payment whose deposit is spent, even after the wait", spent.sends() === before, `${spent.sends() - before} more sends`);

  await flow.continuePayment(spent.ctx(a), spent.pid, { publish: true });
  check("refused: the member's own click still sends again", spent.sends() === before + 1);
  const otherBook = await flow.readBook({ ...spent.ctx(b), spent: spentOf() });
  check("refused: another member's record that a deposit is spent does not hide it from a browser that has not seen it", otherBook.deposits.some((x) => x.id === spent.dep.id));
  // Another member's (possibly forged) record that the deposit is spent does not stop this wallet's own
  // automatic send: after the wait it sends once more and checks the chain itself, then stops.
  const otherSpent = spentOf();
  const bCtx = () => ({ ...spent.ctx(b), spent: otherSpent });
  const o0 = spent.sends();
  Date.now = () => realNow() + 240_000;
  try {
    await flow.continuePayment(bCtx(), spent.pid);
    await flow.continuePayment(bCtx(), spent.pid);
  } finally {
    Date.now = realNow;
  }
  check("refused: another member's record that a deposit is spent is checked again by this wallet, once, not trusted", spent.sends() === o0 + 1 && otherSpent.has(spent.dep.id), `${spent.sends() - o0} sends`);

  const doubleSpend = await pay({ result: "DOUBLE_SPEND", onChain: (h, dep) => h === H(dep.outputJson) });
  check("refused: a double spend is read the same way", doubleSpend.view?.published?.depositSpent === true);

  const notMined = await pay({ result: "ORPHAN", onChain: () => false });
  check("refused: a deposit the chain has never seen is named as not mined, and is still counted",
    notMined.view?.published?.depositNotMined === true && !notMined.view.published.depositSpent && !notMined.spent.has(notMined.dep.id), JSON.stringify(notMined.view?.published));
  // Later the deposit is mined: an open page sends again by itself after the wait, not before.
  let minedLater = false;
  const late = await pay({ result: "ORPHAN", onChain: (h, dep) => minedLater && h === H(dep.outputJson) });
  const l0 = late.sends();
  const later = async () => { Date.now = () => realNow() + 120_000; try { await flow.continuePayment(late.ctx(a), late.pid); } finally { Date.now = realNow; } };
  await later();
  const l1 = late.sends();
  minedLater = true;
  await flow.continuePayment(late.ctx(a), late.pid);
  const l2 = late.sends();
  await later();
  check("refused: a deposit not mined is not resent until it is mined, then is resent automatically after the wait",
    late.view?.published?.depositNotMined === true && l1 === l0 && l2 === l0 && late.sends() === l0 + 1, `${l1 - l0} ${l2 - l0} ${late.sends() - l0}`);
  const orphanSpent = await pay({ result: "ORPHAN", onChain: (h, dep) => h === H(dep.outputJson) });
  check("refused: an unknown input whose deposit is mined means it was spent", orphanSpent.view?.published?.depositSpent === true);
  const noAnswer = await pay({ result: "ALREADY_MINED", onChain: () => { throw new Error("node down"); } });
  check("refused: when the node cannot answer, nothing is concluded",
    noAnswer.view?.published && !noAnswer.view.published.accepted && !noAnswer.view.published.depositSpent && !noAnswer.view.published.depositNotMined && !noAnswer.spent.has(noAnswer.dep.id), JSON.stringify(noAnswer.view?.published));
  const noAnswerOrphan = await pay({ result: "ORPHAN", onChain: () => { throw new Error("node down"); } });
  const nao = noAnswerOrphan.view?.published;
  check("refused: an unknown input with the node down concludes nothing either", nao && !nao.accepted && !nao.depositSpent && !nao.depositNotMined && nao.result === "ORPHAN", JSON.stringify(nao));
  let calls = 0;
  const halfway = await pay({ result: "ORPHAN", onChain: () => { if (++calls > 2) throw new Error("node went down"); return false; } });
  const hw = halfway.view?.published;
  check("refused: the node failing partway through concludes nothing", hw && !hw.accepted && !hw.depositSpent && !hw.depositNotMined, `${JSON.stringify(hw)} after ${calls} calls`);
  const noCheck = await pay({ result: "ALREADY_MINED" });
  check("refused: without a chain check the refusal is shown as it came", noCheck.view?.published?.result === "ALREADY_MINED" && !noCheck.view.published.accepted && !noCheck.view.published.depositSpent);
  const n0 = noCheck.sends();
  await flow.continuePayment(noCheck.ctx(a), noCheck.pid);
  const n1 = noCheck.sends();
  Date.now = () => realNow() + 120_000;
  try {
    await flow.continuePayment(noCheck.ctx(a), noCheck.pid);
  } finally {
    Date.now = realNow;
  }
  check("refused: an ordinary refusal is not resent within a minute, and is resent automatically after it", n1 === n0 && noCheck.sends() === n0 + 1, `${n1 - n0}, ${noCheck.sends() - n0}`);
  const fee = await pay({ result: "FEE_TOO_LOW", onChain: () => true });
  check("refused: other refusals do not look at the chain", fee.asked.length === 0 && fee.view?.published?.result === "FEE_TOO_LOW" && !fee.view.published.accepted);

  // Saved rounds of payments that another member finished or cancelled are cleared from this device;
  // a payment still in progress keeps its round.
  {
    const fresh = await pay({ result: "ACCEPTED", onChain: () => true });
    const store = storeOf(b.slot);
    const sidDone = (await flow.readPayment(fresh.ctx(b), fresh.pid))?.sweep?.sid;
    const sidRefused = (await flow.readPayment(fresh.ctx(b), fee.pid))?.sweep?.sid;
    await store.save(sidDone, { round: "{}" });
    await store.save(sidRefused, { round: "{}" });
    await store.save("ffffffffffffffff", { round: "{}" });
    const book2 = await flow.readBook(fresh.ctx(b));
    const cleared = await flow.forgetFinishedRounds(fresh.ctx(b), book2.payments);
    check("rounds: a sent payment's saved round is cleared, one still open is kept",
      cleared >= 1 && (await store.load(sidDone)) === null && (await store.load(sidRefused)) !== null && (await store.load("ffffffffffffffff")) !== null, `cleared ${cleared}`);
    // A payment cancelled by the requester (member a) after b committed: b's saved round holds that
    // round's one-time secrets until it is cleared.
    const d3 = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep3 = await flow.postDeposit(a.relay, a.token, { outputJson: d3.outputJson, inputMaskHex: d3.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const cx = (mem) => ({ ...ctxFor(g, mem, 2, 3), rounds: storeOf(mem.slot) });
    const { pid: pid3 } = await flow.createPaymentRequest(cx(a), { deposit: dep3, recipient: rcp.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
    await flow.joinPayment(cx(a), pid3);
    await new Promise((r) => setTimeout(r, 5));
    await flow.joinPayment(cx(b), pid3);
    await flow.continuePayment(cx(b), pid3);
    const sid3 = (await flow.readPayment(cx(b), pid3))?.sweep?.sid;
    const savedMid = sid3 ? await store.load(sid3) : null;
    await flow.cancelSweep(cx(a), sid3);
    const book3 = await flow.readBook(cx(b));
    const p3 = book3.payments.find((x) => x.id === pid3);
    check("rounds: a payment cancelled after this member committed has its saved round cleared", !!savedMid && p3?.phase === "cancelled" && (await flow.forgetFinishedRounds(cx(b), book3.payments)) >= 1 && (await store.load(sid3)) === null, `${!!savedMid} ${p3?.phase}`);
    await store.remove(sidRefused);
    await store.remove("ffffffffffffffff");
  }

  // Records on the board: an accepted send wins, else the newest refusal; junk is ignored.
  const sid = (await flow.readPayment(fee.ctx(a), fee.pid))?.sweep?.sid;
  await a.relay.put(`sweep/${sid}/pub-00000001`, a.token, { accepted: false, result: "OLD", at: 1 });
  await a.relay.put(`sweep/${sid}/pub-00000002`, a.token, { accepted: false, result: "NEWEST", at: Date.now() + 60_000 });
  await a.relay.put(`sweep/${sid}/pub-00000003`, a.token, "junk");
  await a.relay.put(`sweep/${sid}/pub-00000004`, a.token, { accepted: "yes", result: { x: 1 }, at: "soon" });
  let v = await flow.readSweep(fee.ctx(a), sid);
  check("refused: the newest refusal is the one shown, and malformed records are ignored", v?.published?.result === "NEWEST" && !v.published.accepted && v.phase === "ready", JSON.stringify(v?.published));
  await a.relay.put(`sweep/${sid}/pub-00000005`, a.token, { accepted: true, result: "ACCEPTED", at: 5 });
  v = await flow.readSweep(fee.ctx(a), sid);
  check("refused: an accepted send wins over any refusal", v?.phase === "published" && v.published.result === "ACCEPTED");

  // The pre-payment check.
  const dd = JSON.parse(funder.createVaultInput(g.setup.record, 1_000_000n));
  const probe = { id: "x", outputJson: dd.outputJson };
  const base = ctxFor(g, a, 2, 3);
  check("deposit check: mined, not mined, and no answer are told apart",
    (await flow.depositMined({ ...base, onChain: async (h) => h === H(dd.outputJson) }, probe)) === true &&
    (await flow.depositMined({ ...base, onChain: async () => false }, probe)) === false &&
    (await flow.depositMined({ ...base, onChain: async () => { throw new Error("x"); } }, probe)) === null &&
    (await flow.depositMined(base, probe)) === null);
  check("deposit check: a malformed deposit is no answer, not an error", (await flow.depositMined({ ...base, onChain: async () => true }, { id: "y", outputJson: "{" })) === null);
}

async function boardPayment(board) {
  const t0 = Date.now();
  const lap = (what) => board.live && console.log(`    ${what}: ${((Date.now() - t0) / 1000).toFixed(0)} s, ${board.writes} writes`);
  const g = await formThresholdGroup(2, 3, { board, audit: true });
  check("board: key setup finishes through the contract mailbox", !!g.setup.record);
  lap("key setup done");
  const setupBytes = board.used?.bytes, setupEntries = board.entries?.length;
  const funder = new wasm.WasmWallet("esmeralda");
  const dep = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
  const deposit = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: dep.outputJson, inputMaskHex: dep.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  const recipient = new wasm.WasmWallet("esmeralda");
  const quorum = [0, 2];
  const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, 2, 3)]));
  const { sid, link } = await flow.createSweep(ctxs.get(0), { deposit, recipient: recipient.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
  const relayR = g.members[0].relay;
  let confirmed = false, view;
  for (let r = 0; r < 40; r++) {
    for (const idx of quorum) view = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true, publish: idx === quorum[0] });
    if (!confirmed) {
      const { request } = await flow.readPaymentRequest(relayR, link);
      if (request) { await flow.confirmPayment(relayR, link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d)); confirmed = true; }
    }
    if (view.phase === "published") break;
  }
  check("board: a payment with change is published through the contract mailbox", view?.phase === "published", view?.phase);
  lap("payment done");
  if (view?.finalTx) wasm.WasmVaultAssembler.validateFinal(g.setup.record, view.finalTx, 10n);
  if (!board.live) {
    check("board: entries are in the board's order", board.entries.every((e, i) => e.seq === i + 1));
    const big = board.entries.reduce((x, e) => (e.value.length > x.value.length ? e : x));
    console.log(`    board use, 2-of-3 threshold + audit: setup ${setupEntries} entries / ${setupBytes} B; one payment ${board.entries.length - setupEntries} entries / ${board.used.bytes - setupBytes} B; largest value ${big.value.length} B (${big.key})`);
  } else {
    // A second reader, fresh, rebuilds everything from the chain alone.
    const reader = new OB.OotleVaultRelay(await board.CH.ootleBoardChain(board.payer, board.indexer, board.board, board.template), ...boardCfg(board, g.vid, g.addresses, 1, null, { m: 2, n: 3, network: "esmeralda", addresses: g.addresses, threshold: true, audit: true, claimed: [] }));
    reader.setKey(await C.importSecretKey(g.vaultKey));
    await reader.refresh();
    const fin = await reader.getRawItem(`sweep/${sid}/final`);
    check("board (live): a fresh reader rebuilds the board from the chain alone and finds the final transaction", reader.state.count > 30 && !!fin, `${reader.state.count} entries, ${board.writes} write calls`);
  }
}

try {
  if (process.env.ONLY === "refused") {
    await refusedSends();
    throw "live-done";
  }
  if (process.env.LIVE_BOARD) {
    await boardPayment(await liveBoard(process.env.LIVE_BOARD));
    throw "live-done";
  }
  await refusedSends();
  await forgedDeposits();
await fundingRecords();
  await forgedSendReports();
  await forgedSessions();
  await gatePin();
  await recoveredDeposits();
  await spentFromChain();
  await asyncPayment(false);
  await asyncPayment(true);
  await runSweep(2, 3, [0, 2], "2-of-3");
  await runSweep(3, 5, [1, 3, 4], "3-of-5");
  const big = await runSweep(5, 7, [0, 1, 3, 5, 6], "5-of-7");
  // Sizes the create screen offers since 25 December 2026 (any 2 to 12 members): the smallest, sizes the buttons
  // left out, and every member required.
  await runSweep(2, 2, [0, 1], "2-of-2");
  await runSweep(3, 8, [2, 5, 7], "3-of-8");
  await runSweep(6, 11, [0, 2, 4, 6, 8, 10], "6-of-11");
  await runSweep(10, 10, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], "10-of-10");
  await runSweep(2, 2, [0, 1], "threshold 2-of-2", true);
  await runSweep(4, 10, [1, 3, 6, 9], "threshold 4-of-10", true);

  // --- threshold vault: key from the distributed key generation, spent through the same relay flow ---
  {
    const t = await runSweep(2, 3, [0, 2], "threshold 2-of-3", true);
    const rec = JSON.parse(t.g.setup.record);
    check("threshold: the record carries a group key and the sweep has one input", typeof rec.groupKeyHex === "string" && JSON.parse(t.view.finalTx).body.inputs.length === 1);
    const other = await runSweep(3, 5, [0, 3, 4], "threshold 3-of-5 (other quorum)", true);
    // different members, same vault: a different quorum also spends
    const g2 = await formThresholdGroup(2, 3);
    check("threshold: every member holds the same group key", new Set(g2.members.map((x) => JSON.parse(x.setup.record).groupKeyHex)).size === 1);
    check("threshold: no member's signing key is the group key", g2.members.every((x) => x.signer.publicKeyHex !== JSON.parse(x.setup.record).groupKeyHex));

    // The audit key on a threshold vault: a payment with change is published and the audit secret reads the change.
    {
      const g = await formThresholdGroup(2, 3, { audit: true });
      const record = JSON.parse(g.setup.record);
      check("threshold+audit: the record carries the group key and the audit key", record.groupKeyHex && record.auditKeyHex === g.audit.publicHex);
      const funder = new wasm.WasmWallet("esmeralda");
      const dep = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
      check("threshold+audit: the audit secret reads a deposit", JSON.parse(wasm.vaultAuditOpen(g.setup.record, g.audit.secretHex, dep.outputJson))?.valueMicro === "5000000");
      const deposit = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: dep.outputJson, inputMaskHex: dep.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
      const recipient = new wasm.WasmWallet("esmeralda");
      const quorum = [0, 2];
      const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, 2, 3)]));
      const { sid, link } = await flow.createSweep(ctxs.get(0), { deposit, recipient: recipient.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
      const relayR = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey()));
      let confirmed = false, view;
      for (let r = 0; r < 40; r++) {
        for (const idx of quorum) view = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true, publish: idx === quorum[0] });
        if (!confirmed) {
          const { request } = await flow.readPaymentRequest(relayR, link);
          if (request) { await flow.confirmPayment(relayR, link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d)); confirmed = true; }
        }
        if (view.phase === "published") break;
      }
      check("threshold+audit: a payment with change is published", view?.phase === "published", view?.phase);
      if (view?.finalTx) {
        wasm.WasmVaultAssembler.validateFinal(g.setup.record, view.finalTx, 10n);
        const outs = JSON.parse(view.finalTx).body.outputs;
        const reads = outs.map((o) => JSON.parse(wasm.vaultAuditOpen(g.setup.record, g.audit.secretHex, JSON.stringify(o)))).filter(Boolean);
        check("threshold+audit: the audit secret reads the change and only the change", reads.length === 1 && reads[0].valueMicro === "2999000");
      }
    }

    // The same vault carried by the Ootle board instead of the relay: setup, payment with change, and the audit key.
    await boardPayment(fakeBoard());

    // Strangers, forgeries, a lying indexer, retries and a changed key.
    {
      const board = fakeBoard();
      const wallets = Array.from({ length: 3 }, () => new wasm.WasmWallet("esmeralda"));
      const addresses = wallets.map(addressOf);
      const vid = C.randomHex(32);
      board.setup(vid, addresses);
      const meta = { m: 2, n: 3, network: "esmeralda", addresses, claimed: [] };
      const mk = (writer, slot, wallet, opts) => new OB.OotleVaultRelay(board.handle(writer, opts), ...boardCfg(board, vid, addresses, slot, wallet, meta));
      const key = await C.importSecretKey(C.newSecretKey());
      const refused = async (f, text) => { try { await f(); return false; } catch (e) { return !text || String(e.message ?? e).includes(text); } };

      // a stranger (or a member before binding) cannot write at all
      check("board: a stranger cannot write", await refused(() => board.handle("ee".repeat(32)).put("dkg/slot0/r1", "junk"), "not a bound member"));
      // a stranger cannot bind with a made-up or another member's signature
      check("board: a forged binding is refused", await refused(() => board.handle("ee".repeat(32)).bind(0, 0, "00".repeat(32), "00".repeat(32)), "invalid binding signature"));
      const real = mk("aa".repeat(32), 0, wallets[0]); real.setKey(key);
      await real.bindSlot((message) => M.sign(wallets[0], "bind", message));
      const b0 = board.bindings[0];
      check("board: a copied binding signature cannot bind another key", await refused(() => board.handle("dd".repeat(32)).bind(0, 1, b0.nonceHex, b0.signatureHex), "invalid binding signature"));
      check("board: member 1's signature cannot bind member 0's place", await refused(async () => {
        const sig = M.sign(wallets[1], "bind", OB.ootleBindMessage(board.board, 0, 1, "dd".repeat(32)));
        await board.handle("dd".repeat(32)).bind(0, 1, sig.nonceHex, sig.signatureHex);
      }, "invalid binding signature"));
      await real.put("dkg/slot0/r1", "", { v: "real" });
      const reader = mk("cc".repeat(32), 2, null);
      const seen = await reader.items("dkg/", key);
      check("board: the member's own entry is read", JSON.stringify(seen["dkg/slot0/r1"]) === JSON.stringify({ v: "real" }), JSON.stringify(seen));
      // a member cannot speak for another slot, through the contract or around it
      const other = mk("bb".repeat(32), 1, wallets[1]); other.setKey(key);
      await other.bindSlot((message) => M.sign(wallets[1], "bind", message));
      check("board: the contract refuses a write into another member's slot", await refused(() => other.put("dkg/slot0/to1", "", { v: "pretend" }), "another member's slot"));
      check("board: a member writes its own slot", (await other.put("dkg/slot1/r1", "", { v: 1 })) === true);
      check("board: the same value again is accepted, a different one is refused", (await other.putRaw("dkg/slot1/r1", "", "x")) === false);
      // first entry for a shared key wins
      await other.put("sweep/s1/proposal", "", { v: "first" });
      await real.put("sweep/s1/proposal", "", { v: "second" });
      check("board: the first entry for a key wins", JSON.stringify((await reader.items("sweep/", key))["sweep/s1/proposal"]) === JSON.stringify({ v: "first" }));
      // a member racing the creator with a vault key copy of its own is ignored; the creator's later copy counts
      await other.putRaw("keys/to-2", "", "from-member-1");
      await real.putRaw("keys/to-2", "", "from-creator");
      check("board: only the creator's vault key copy is read", (await reader.getRawItem("keys/to-2")) === "from-creator");

      // a write that timed out but landed is not written again, and counts as done
      const flaky = mk("bb".repeat(32), 1, wallets[1], { failAfterPut: true }); flaky.setKey(key);
      const before = board.entries.length;
      check("board: a write that landed despite an error counts as written", (await flaky.put("dkg/slot1/late", "", { v: 2 })) === true && board.entries.length === before + 1);
      // (sealing is randomised, so a retry made by sealing again is "already written, different bytes": false, as the relay says)
      check("board: retrying it writes nothing more", (await other.put("dkg/slot1/late", "", { v: 2 })) === false && board.entries.length === before + 1);
      const landed = board.entries.find((e) => e.key === "dkg/slot1/late");
      check("board: retrying the exact same bytes is accepted as written", (await other.putRaw("dkg/slot1/late", "", landed.value)) === true && board.entries.length === before + 1);

      // the member moves to a new Ootle key: the next generation; the old key can no longer write; history stays
      const moved = mk("ab".repeat(32), 0, wallets[0]); moved.setKey(key);
      await moved.bindSlot((message) => M.sign(wallets[0], "bind", message));
      check("board: a member can move its place to a new key (generation 1)", board.bindings[0].key === "ab".repeat(32) && board.bindings[0].generation === 1);
      check("board: the old key can no longer write", await refused(() => board.handle("aa".repeat(32)).put("x/y", "z"), "not a bound member"));
      check("board: entries made with the old key are still believed", JSON.stringify((await reader.items("dkg/", key))["dkg/slot0/r1"]) === JSON.stringify({ v: "real" }));

      // what a lying indexer could report is refused
      const lying = async (f, text) => { board.lie.state = f; const r = await refused(() => mk("cc".repeat(32), 2, null).refresh(), text); board.lie.state = null; return r; };
      check("board: a board for another vault is refused", await lying((st) => ({ ...st, vaultId: C.randomHex(32) }), "another vault"));
      check("board: a board listing other members is refused", await lying((st) => ({ ...st, members: [st.members[1], st.members[0], st.members[2]] }), "different members"));
      check("board: a board for another network is refused", await lying((st) => ({ ...st, network: 0 }), "another network"));
      check("board: a binding whose signature does not verify is refused", await lying((st) => ({ ...st, bindings: st.bindings.map((b, i) => (i === 2 ? { key: "ee".repeat(32), generation: 0, nonceHex: b0.nonceHex, signatureHex: b0.signatureHex } : b)) }), "does not verify"));
      check("board: one key in two places is refused", await lying((st) => ({ ...st, bindings: [st.bindings[0], st.bindings[0], null] }), "two places"));
      board.lie.entry = (e) => (e.key === "dkg/slot1/r1" ? { ...e, slot: 0 } : e);
      const fooled = await mk("cc".repeat(32), 2, null).items("dkg/", key);
      board.lie.entry = null;
      check("board: an entry whose slot disagrees with its key is ignored", !("dkg/slot1/r1" in fooled), JSON.stringify(Object.keys(fooled)));

      // Several readers poll at once (a vault's home lists deposits and payments together). Overlapping
      // refreshes once appended the same entries twice and then skipped later ones for good.
      const slow = (h, counter) => ({
        ...h,
        writer: h.writer,
        async state() { await new Promise((r) => setTimeout(r, Math.random() * 6)); return h.state(); },
        async entry(s) { counter.n++; await new Promise((r) => setTimeout(r, Math.random() * 6)); return h.entry(s); },
      });
      const fetched = { n: 0 };
      const [cv, ck, ccfg] = boardCfg(board, vid, addresses, 2, null, meta);
      const store = new Map(); // an in-memory stand-in for the browser's IndexedDB cache
      const cache = {
        async load(b) { return [...(store.get(b) ?? [])]; },
        async append(b, es) { const have = store.get(b) ?? []; if (es[0]?.seq === have.length + 1) store.set(b, [...have, ...es]); },
      };
      const racer = new OB.OotleVaultRelay(slow(board.handle("cc".repeat(32)), fetched), cv, ck, { ...ccfg, cache });
      await Promise.all(Array.from({ length: 12 }, () => racer.getRawItem("sweep/s1/proposal")));
      for (let i = 0; i < 5; i++) await other.put(`dkg/slot1/race${i}`, "", { v: i });
      await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? racer.rawItems("dkg/") : racer.getRawItem("dkg/slot1/race4"))));
      const seenKeys = Object.keys(await racer.rawItems("dkg/slot1/race"));
      check("board: overlapping reads see every entry, each fetched once", seenKeys.length === 5 && fetched.n === board.entries.length, `${seenKeys.length} keys, ${fetched.n} fetches for ${board.entries.length} entries`);
      check("board: the cache holds every entry in order", (store.get(board.board) ?? []).length === board.entries.length);
      // a second visit reads only what is new
      await other.put("dkg/slot1/after", "", { v: "new" });
      const fetched2 = { n: 0 };
      const again = new OB.OotleVaultRelay(slow(board.handle("cc".repeat(32)), fetched2), cv, ck, { ...ccfg, cache });
      const afterVal = await again.getRawItem("dkg/slot1/after");
      check("board: a second visit fetches only the new entry", fetched2.n === 1 && afterVal !== null, `${fetched2.n} fetches`);
      // a cache that does not fit the board (longer than it) is ignored, and the board is read in full
      store.set(board.board, [...store.get(board.board), { seq: board.entries.length + 1, key: "dkg/slot1/fake", slot: 1, value: "x" }]);
      const fetched3 = { n: 0 };
      const wary = new OB.OotleVaultRelay(slow(board.handle("cc".repeat(32)), fetched3), cv, ck, { ...ccfg, cache });
      check("board: a cache longer than the board is ignored", (await wary.getRawItem("dkg/slot1/fake")) === null && fetched3.n === board.entries.length);
    }

    // Seed-recoverable shares on a board: a member who lost the browser and the backup file rebuilds the
    // same share from the recovery phrase and the board alone, and it signs. Nothing else rebuilds it.
    {
      const board = fakeBoard();
      const g = await formThresholdGroup(2, 3, { board, seeded: true, audit: true });
      const lost = g.members[1];
      const original = lost.signer.exportSecretKeyHex();
      const phrase = wasm.WasmWallet.fromBackupHex(lost.wallet.getBackupHex(), "esmeralda"); // only the seed survives
      const meta = { m: 2, n: 3, network: "esmeralda", addresses: g.addresses, threshold: true, audit: true, seedShares: true, claimed: [] };
      const fresh = new OB.OotleVaultRelay(board.handle(C.randomHex(32)), ...boardCfg(board, g.vid, g.addresses, 1, phrase, meta));
      await fresh.bindSlot((message) => M.sign(phrase, "bind", message)); // a new device binds a new Ootle key
      fresh.setKey(await C.importSecretKey(await M.fetchVaultKey(phrase, fresh, 1)));
      const writesBefore = board.entries.length;
      const rebuild = async (dkg, params) => {
        const holder = { current: null };
        let pr;
        for (let i = 0; i < 4 && (!pr || pr.stage !== "done"); i++) pr = await D.stepDkg(params, dkg, holder);
        return { holder, pr };
      };
      const params = { ...lost.params, wallet: phrase, relay: fresh };
      const { holder, pr } = await rebuild(wasm.WasmDkg.fromSeed(phrase, 2, 3, 2, g.definition), params);
      check("seeded: the share is rebuilt from the recovery phrase and the board", holder.current && holder.current.exportSecretKeyHex() === original && pr.stage === "done", pr?.stage);
      check("seeded: rebuilding writes nothing new to the board", board.entries.length === writesBefore, `${board.entries.length - writesBefore} new`);
      // the rebuilt share binds to the vault and signs a payment with another member
      const back = { ...lost, wallet: phrase, relay: fresh, signer: holder.current };
      back.myIndex = flow.bindSigner(back.signer, g.setup, g.audit?.secretHex);
      const funder = new wasm.WasmWallet("esmeralda");
      const dj = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
      const dep = await flow.postDeposit(g.members[0].relay, "", { outputJson: dj.outputJson, inputMaskHex: dj.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
      const ctx0 = ctxFor(g, g.members[0], 2, 3), ctx1 = { ...ctxFor(g, back, 2, 3), relay: fresh };
      const rcpW = new wasm.WasmWallet("esmeralda");
      const quorum = [g.members[0].myIndex, back.myIndex];
      const { sid, link } = await flow.createSweep(ctx0, { deposit: dep, recipient: rcpW.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
      let v, conf = false;
      for (let r = 0; r < 40; r++) {
        for (const c of [ctx0, ctx1]) v = await flow.advanceSweep(c, sid, { join: true, approve: true, assemble: true, publish: c === ctx0 });
        if (!conf) {
          const { request } = await flow.readPaymentRequest(g.members[0].relay, link);
          if (request) { await flow.confirmPayment(g.members[0].relay, link, request, (a1, b1, c1, d1) => rcpW.confirmVaultRecipient(a1, b1, c1, d1)); conf = true; }
        }
        if (v.phase === "published") break;
      }
      check("seeded: the rebuilt share signs a payment", v.phase === "published", v.phase);
      // a different definition (what a fake vault reusing the id would have) cannot rebuild it
      const otherDef = await DEF.definitionHash({ vid: g.vid, network: "esmeralda", m: 2, n: 3, addresses: [g.addresses[0], g.addresses[1], new wasm.WasmWallet("esmeralda").getAddress().toBase58()], audit: true, threshold: true, seedShares: true });
      const wrong = new OB.OotleVaultRelay(board.handle(C.randomHex(32)), ...boardCfg(board, g.vid, g.addresses, 1, phrase, meta));
      wrong.setKey(await C.importSecretKey(await M.fetchVaultKey(phrase, wrong, 1)));
      let refusedWrong = "";
      try { await rebuild(wasm.WasmDkg.fromSeed(phrase, 2, 3, 2, otherDef), { ...params, relay: wrong }); } catch (e) { refusedWrong = String(e.message ?? e); }
      check("seeded: another definition does not rebuild the share", /recovery phrase/.test(refusedWrong), refusedWrong.slice(0, 70));
      // a vault made with random shares cannot be rebuilt from the seed either
      const board2 = fakeBoard();
      const g2 = await formThresholdGroup(2, 3, { board: board2 });
      const p2 = wasm.WasmWallet.fromBackupHex(g2.members[1].wallet.getBackupHex(), "esmeralda");
      const def2 = await DEF.definitionHash({ vid: g2.vid, network: "esmeralda", m: 2, n: 3, addresses: g2.addresses, audit: false, threshold: true, seedShares: true });
      const r2 = new OB.OotleVaultRelay(board2.handle(C.randomHex(32)), ...boardCfg(board2, g2.vid, g2.addresses, 1, p2, { m: 2, n: 3, network: "esmeralda", addresses: g2.addresses, threshold: true, claimed: [] }));
      r2.setKey(await C.importSecretKey(await M.fetchVaultKey(p2, r2, 1)));
      let refusedRandom = "";
      try { await rebuild(wasm.WasmDkg.fromSeed(p2, 2, 3, 2, def2), { ...g2.members[1].params, wallet: p2, relay: r2, seeded: true }); } catch (e) { refusedRandom = String(e.message ?? e); }
      check("seeded: a vault made with random shares is not rebuilt from the seed", /recovery phrase/.test(refusedRandom), refusedRandom.slice(0, 70));
    }

    // Ootle goes down: the vault moves to the relay and keeps working. Nothing is generated again: each member
    // brings what it holds (this browser's copy of the board, its recovery kit, or a backup file).
    {
      const board = fakeBoard();
      const g = await formThresholdGroup(2, 3, { board, audit: true });
      const as = (i) => { globalThis.localStorage = g.members[i].storage; };
      for (const mem of g.members) { mem.storage = memoryStorage(); globalThis.localStorage = mem.storage; await SH.saveShare(mem.wallet, 0, g.vid, mem.signer.exportSecretKeyHex()); }
      // On the board: deposit A, a payment from it with change, then deposit B.
      const funder = new wasm.WasmWallet("esmeralda");
      const fund = async (micro) => { const d = JSON.parse(funder.createVaultInput(g.setup.record, micro)); return flow.postDeposit(g.members[0].relay, "", { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: String(micro), fundedAt: Date.now() }); };
      const depA = await fund(5_000_000n);
      const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, 2, 3)]));
      const rcp = new wasm.WasmWallet("esmeralda");
      const quorum = [g.members[0].myIndex, g.members[1].myIndex];
      const { sid, link } = await flow.createSweep(ctxs.get(quorum[0]), { deposit: depA, recipient: rcp.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
      let v, conf = false;
      for (let r = 0; r < 40; r++) {
        for (const idx of quorum) v = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true, publish: idx === quorum[0] });
        if (!conf) { const { request } = await flow.readPaymentRequest(g.members[0].relay, link); if (request) { await flow.confirmPayment(g.members[0].relay, link, request, (a, b, c, d) => rcp.confirmVaultRecipient(a, b, c, d)); conf = true; } }
        if (v.phase === "published") break;
      }
      check("move: the payment before the outage is published", v.phase === "published", v.phase);
      console.log("    final tx input keys:", Object.keys(JSON.parse(v.finalTx).body.inputs[0] ?? {}).join(","), "| deposit output keys:", Object.keys(JSON.parse(depA.outputJson)).join(","));
      const depB = await fund(3_000_000n);
      const book = await flow.readBook(ctxs.get(quorum[0]));
      const unspent = flow.unusedDeposits(book, (x) => x.phase === "published");
      check("move: before the outage the board shows the change and deposit B unspent", unspent.length === 2 && unspent.some((d) => d.id === depB.id) && unspent.some((d) => d.id === `chg-${sid}`), unspent.map((d) => d.id).join(","));
      // What each browser kept. Member 0 read the board (its cache has every entry). Member 1 has only an old
      // backup file (made before the payment, so it lists deposit A as if unspent). Member 2 is gone.
      const cache0 = new Map([[board.board, board.entries.map((e) => ({ ...e }))]]);
      const memCache = (store) => ({ async load(b) { return [...(store.get(b) ?? [])]; }, async append() {} });
      const backup1 = { vid: g.vid, network: "esmeralda", m: 2, n: 3, slot: 1, label: "v", me: "m1", createdAt: 1, sealingKey: g.vaultKey, record: g.setup.record, deposits: [depA, { ...depA, id: "f0f0f0f0f0f0f0f0", inputMaskHex: "33".repeat(32) }], share: g.members[1].signer.exportSecretKeyHex(), backend: "ootle", board: "component_" + board.board, addresses: g.addresses, audit: true, members: g.setup.members };
      const stored = (i) => ({ vid: g.vid, label: "v", network: "esmeralda", m: 2, n: 3, slot: i, me: `m${i}`, createdAt: 1, threshold: true, backend: "ootle", board: board.board });
      board.down = true; // nothing reaches the board from here on
      await expectThrow("move: the board is really unreachable now", () => g.members[0].relay.refresh());
      const desc = { m: 2, n: 3, network: "esmeralda", addresses: g.addresses, audit: true, threshold: true };
      as(0);
      const off0 = await MV.offlineBoard(wasm, stored(0), desc, 38, memCache(cache0));
      check("move: this browser's copy of the board opens without Ootle", !!off0 && off0.state === null);
      const key0 = await C.importSecretKey(g.vaultKey);
      await expectThrow("move: the offline board refuses writes", () => off0.put("dep/0123456789abcdef", "", { x: 1 }, key0));
      const r0 = await MV.moveVaultToRelay({ wasm, stored: stored(0), wallet: g.members[0].wallet, base, board: off0 });
      check("move: member 0 moves from its copy of the board", r0.vault.relayId && !r0.vault.backend && r0.sources.includes("deposits: the board"), r0.sources.join("; "));
      as(1);
      const r1 = await MV.moveVaultToRelay({ wasm, stored: stored(1), wallet: g.members[1].wallet, base, board: null, backup: backup1 });
      check("move: member 1 moves from its backup file alone, to the same place", r1.vault.relayId === r0.vault.relayId, r1.sources.join("; "));
      check("move: a forged deposit record in the backup is not carried to the new mailbox",
        !Object.keys(await new VaultRelay(base, g.vid, null, r1.vault.relayId).rawItems("dep/")).includes("dep/f0f0f0f0f0f0f0f0"));
      // Both open the moved vault and pay from the change, without member 2.
      const open = async (i, r) => {
        as(i);
        const mem = g.members[i];
        const token = await M.claimMySlot(base, r.vault.relayId, i, mem.wallet);
        const relay = new VaultRelay(base, g.vid, null, r.vault.relayId);
        const st = await MV.readMovedVault({ wasm, wallet: mem.wallet, relay, token, vid: g.vid, network: "esmeralda", slot: i, kit: await KIT.loadKit(mem.wallet, g.vid), sealingKey: null, sendKeys: true });
        if (st.state !== "ready") return null;
        const signer = wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", await SH.loadShare(mem.wallet, g.vid));
        const myIndex = flow.bindSigner(signer, st.setup, st.audit?.secretHex);
        return { wasm, relay, vid: g.vid, network: "esmeralda", m: 2, n: 3, slot: i, token, signer, setup: st.setup, myIndex, audit: st.audit, tipHeight: async () => 10, submit: async () => ({ accepted: true, result: "ACCEPTED" }) };
      };
      const c0 = await open(0, r0), c1 = await open(1, r1);
      check("move: both members open the moved vault with the same setup", !!c0 && !!c1 && c0.setup.record === g.setup.record && c1.setup.record === g.setup.record);
      const moved = await flow.readBook(c0);
      const ids = moved.deposits.map((d) => d.id).sort();
      check("move: the relay has deposit B and the change", ids.includes(depB.id) && ids.includes(`chg-${sid}`), ids.join(","));
      const chg = moved.deposits.find((d) => d.id === `chg-${sid}`);
      const rcp2 = new wasm.WasmWallet("esmeralda");
      const q2 = [c0.myIndex, c1.myIndex].sort((a, b) => a - b);
      const lead = c0.myIndex === q2[0] ? c0 : c1;
      const pay = await flow.createSweep(lead, { deposit: chg, recipient: rcp2.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n, quorum: q2 });
      let v2, conf2 = false;
      for (let r = 0; r < 40; r++) {
        for (const c of [c0, c1]) v2 = await flow.advanceSweep(c, pay.sid, { join: true, approve: true, assemble: true, publish: c === lead });
        if (!conf2) { const { request } = await flow.readPaymentRequest(c0.relay, pay.link); if (request) { await flow.confirmPayment(c0.relay, pay.link, request, (a, b, c, d) => rcp2.confirmVaultRecipient(a, b, c, d)); conf2 = true; } }
        if (v2.phase === "published") break;
      }
      check("move: two members pay from the change on the relay, the third absent", v2.phase === "published", v2.phase);
      if (v2.finalTx) wasm.WasmVaultAssembler.validateFinal(g.setup.record, v2.finalTx, 10n);
      // Member 2 comes back with nothing but its seed: it gets the vault key and the setup from the others.
      const phrase2 = wasm.WasmWallet.fromBackupHex(g.members[2].wallet.getBackupHex(), "esmeralda");
      globalThis.localStorage = memoryStorage();
      const tok2 = await M.claimMySlot(base, r0.vault.relayId, 2, phrase2);
      const rel2 = new VaultRelay(base, g.vid, null, r0.vault.relayId);
      const st2 = await MV.readMovedVault({ wasm, wallet: phrase2, relay: rel2, token: tok2, vid: g.vid, network: "esmeralda", slot: 2, kit: null, sealingKey: null, sendKeys: false });
      check("move: a member with only its seed gets the vault key and setup from the others", st2.state === "ready" && st2.sealingKey === g.vaultKey && st2.setup.record === g.setup.record);
      // Attacks: a member posting a different setup, or a wrong vault key, stops the vault rather than misleading it.
      {
        // A separate mailbox for the same members, where member 2 posts a changed setup before anyone else.
        const R = await imp("relay");
        const otherVid = C.randomHex(32);
        const rid = await R.adoptRelayVault(base, { vault: otherVid, ...desc });
        const toks = await Promise.all(g.members.map((mem) => M.claimMySlot(base, rid, mem.slot, mem.wallet)));
        const rel = (i) => new VaultRelay(base, otherVid, null, rid);
        const r2 = rel(2); r2.setKey(key0);
        await r2.put("moved/slot2/setup", toks[2], { record: g.setup.record.replace('"threshold":2', '"threshold":3'), members: g.setup.members });
        const kit0 = { sealingKey: g.vaultKey, addresses: g.addresses, audit: true, threshold: true, setup: { record: g.setup.record, members: g.setup.members }, deposits: [] };
        let stopped = "";
        try { await MV.readMovedVault({ wasm, wallet: g.members[0].wallet, relay: rel(0), token: toks[0], vid: otherVid, network: "esmeralda", slot: 0, kit: kit0, sealingKey: g.vaultKey, sendKeys: false }); } catch (e) { stopped = `${e.message} ${JSON.stringify(e.slots)}`; }
        check("move: a member posting a different setup is named and the vault stops", /different setups/.test(stopped) && /\[2\]/.test(stopped), stopped.slice(0, 90));
        // a member sending a wrong vault key: the member who lost it refuses it (it does not match the audit key)
        const r1 = rel(1);
        await M.sendVaultKeyCopies(wasm, r1, toks[1], g.addresses, 1, C.newSecretKey());
        let refusedKey = "";
        try {
          const st = await MV.readMovedVault({ wasm, wallet: g.members[0].wallet, relay: rel(0), token: toks[0], vid: otherVid, network: "esmeralda", slot: 0, kit: { ...kit0, sealingKey: "" }, sealingKey: null, sendKeys: false });
          refusedKey = st.state;
        } catch (e) { refusedKey = `${e.message} ${JSON.stringify(e.slots)}`; }
        check("move: a wrong vault key from another member is refused and its sender named", /different keys/.test(refusedKey) && /\[1\]/.test(refusedKey), refusedKey.slice(0, 90));
      }
      // a squatter who adopts the same vault id with its own members lands somewhere else
      const R = await imp("relay");
      const squatId = await R.adoptRelayVault(base, { vault: g.vid, ...desc, addresses: [g.addresses[0], g.addresses[1], addressOf(new wasm.WasmWallet("esmeralda"))] });
      check("move: the same vault id with other members is another mailbox", squatId !== r0.vault.relayId);
      globalThis.localStorage = memoryStorage();
    }

    // A reload at every step of key setup does not break the vault.
    {
      const r = await formThresholdGroup(2, 3, { reload: true });
      check("threshold: key setup that reloads at every step still finishes with one group key", new Set(r.members.map((x) => JSON.parse(x.setup.record).groupKeyHex)).size === 1 && r.members.every((x) => x.saved));
    }

    // After a reload only the stored share is left: it must be enough to rejoin the finished vault.
    {
      const mem = g2.members[1];
      const params = { wasm, relay: mem.relay, token: mem.token, vid: g2.vid, network: "esmeralda", m: 2, n: 3, slot: mem.slot, addresses: g2.addresses };
      const again = wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", mem.signer.exportSecretKeyHex());
      check("threshold: a member restored from only the saved share is still done", (await D.stepProof(params, again)).stage === "done");
      const wrong = wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", g2.members[2].signer.exportSecretKeyHex());
      await expectThrow("threshold: someone else's share is refused for this slot", () => D.stepProof(params, wrong));
      const fresh = wasm.WasmVaultSigner.fromWallet(mem.wallet, g2.vid);
      await expectThrow("threshold: a wallet-derived key is not accepted in place of the share", () => D.stepProof(params, fresh));
    }

    // A member who vouches for a different key than the others computed is caught and named.
    {
      const n3 = 3, m2 = 2;
      const wallets = Array.from({ length: n3 }, () => new wasm.WasmWallet("esmeralda"));
      const addresses = wallets.map(addressOf);
      const vid = await createRelayVault(base, { m: m2, n: n3, network: "esmeralda", addresses });
      const mem = [];
      for (let slot = 0; slot < n3; slot++) {
        const token = await M.claimMySlot(base, vid, slot, wallets[slot]);
        mem.push({ slot, wallet: wallets[slot], token, relay: new VaultRelay(base, vid, null), shareSigner: { current: null } });
      }
      const k = C.newSecretKey();
      await M.publishVaultKey(wasm, mem[0].relay, mem[0].token, addresses, k);
      for (const x of mem) x.relay.setKey(await C.importSecretKey(await M.fetchVaultKey(x.wallet, x.relay, x.slot)));
      for (const x of mem) {
        x.dkg = new wasm.WasmDkg("esmeralda", x.slot + 1, n3, m2);
        x.params = { wasm, wallet: x.wallet, relay: x.relay, token: x.token, vid, network: "esmeralda", m: m2, n: n3, slot: x.slot, addresses, label: "m" + x.slot };
      }
      for (const x of mem) await D.stepDkg(x.params, x.dkg, x.shareSigner); // everyone publishes round 1; member 2 also sends round 2
      await D.stepDkg(mem[0].params, mem[0].dkg, mem[0].shareSigner);
      await D.stepDkg(mem[1].params, mem[1].dkg, mem[1].shareSigner); // honest members finish and sign what they computed
      // member 2 signs a different key (a made-up share list) with its real address key
      const fakeShares = [0, 1, 2].map(() => new wasm.WasmWallet("esmeralda").vaultRelayToken(vid));
      const fakeGroup = fakeShares[0];
      const text = `outruna-vault-dkg-result-v1|${vid}|esmeralda|${m2}|${n3}|${fakeGroup}|${fakeShares.join(",")}`;
      const hash = wasm.blake2b256Hex(new TextEncoder().encode(text));
      const sig = M.sign(mem[2].wallet, "bind", `dkg-done:${vid}:${hash}`);
      await mem[2].relay.put("dkg/slot2/done", mem[2].token, { groupKeyHex: fakeGroup, sharesHex: fakeShares, hash, sig });
      let caught = null;
      try { await D.stepDkg(mem[0].params, mem[0].dkg, mem[0].shareSigner); } catch (e) { caught = e; }
      check("threshold: a member vouching for a different key is caught", caught instanceof D.DkgError, String(caught?.message ?? "no error").slice(0, 60));
      check("threshold: the mismatching member is named", caught?.slots?.includes(2) === true, JSON.stringify(caught?.slots));
      check("threshold: no policy record is produced from a mismatched setup", (await D.readThresholdSetup({ wasm, relay: mem[0].relay, vid, network: "esmeralda", m: m2, n: n3, addresses })).record === null);
    }
  }

  // --- audit key: a vault whose amounts the audit secret can read, and nothing else ---
  {
    const g = await formGroup(2, 3, undefined, true);
    check("audit: the relay records the flag", (await g.members[0].relay.meta()).audit === true);
    check("audit: every member derives the same key", g.audit && /^[0-9a-f]{64}$/.test(g.audit.publicHex));
    const record = JSON.parse(g.setup.record);
    check("audit: the policy record carries the audit key", record.auditKeyHex === g.audit.publicHex);
    const funder = new wasm.WasmWallet("esmeralda");
    const dep = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const opened = JSON.parse(wasm.vaultAuditOpen(g.setup.record, g.audit.secretHex, dep.outputJson));
    check("audit: the audit secret reads a deposit's amount", opened?.valueMicro === "5000000");
    check("audit: a wrong secret reads nothing", (() => { try { return wasm.vaultAuditOpen(g.setup.record, flow.deriveAudit(wasm, "esmeralda", g.vid, C.newSecretKey()).secretHex, dep.outputJson) === "null"; } catch { return true; } })());
    const deposit = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: dep.outputJson, inputMaskHex: dep.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const recipient = new wasm.WasmWallet("esmeralda");
    const quorum = [0, 2];
    const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, 2, 3)]));
    const { sid, link } = await flow.createSweep(ctxs.get(0), { deposit, recipient: recipient.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
    const relayR = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey()));
    let confirmed = false, view;
    for (let r = 0; r < 40; r++) {
      for (const idx of quorum) view = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true, publish: idx === quorum[0] });
      if (!confirmed) {
        const { request } = await flow.readPaymentRequest(relayR, link);
        if (request) { await flow.confirmPayment(relayR, link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d)); confirmed = true; }
      }
      if (view.phase === "published") break;
    }
    check("audit: a payment with change is published", view?.phase === "published", view?.phase);
    if (view?.finalTx) {
      wasm.WasmVaultAssembler.validateFinal(g.setup.record, view.finalTx, 10n);
      const outs = JSON.parse(view.finalTx).body.outputs;
      const reads = outs.map((o) => JSON.parse(wasm.vaultAuditOpen(g.setup.record, g.audit.secretHex, JSON.stringify(o))));
      check("audit: the audit secret reads the change and only the change", reads.filter(Boolean).length === 1 && reads.find(Boolean).valueMicro === "2999000", JSON.stringify(reads.map((x) => x?.valueMicro ?? null)));

      // The ledger: incoming and outgoing, from synthetic blocks built out of the real outputs.
      const scanOut = (o, hash) => ({ commitment_hex: o.commitment, hash_hex: hash, encrypted_data_hex: o.encrypted_data.data, sender_offset_pub_hex: o.sender_offset_public_key, script_hex: "", metadata_sig_hex: "", minimum_value_promise: "0", maturity: "0", output_type_byte: 0, range_proof_type_byte: 0, coinbase_extra_hex: "" });
      const depOut = JSON.parse(dep.outputJson);
      const isVault = (o) => wasm.vaultAuditProbe(g.audit.secretHex, o.commitment, o.encrypted_data.data, o.sender_offset_public_key) !== "null";
      const changeOut = outs.find(isVault);
      const payOut = outs.find((o) => !isVault(o));
      const blocks = [
        { height: 100, outputs: [scanOut(depOut, "h-dep")], inputHashes: [] },
        { height: 120, outputs: [scanOut(changeOut, "h-chg"), scanOut(payOut, "h-pay")], inputHashes: ["h-dep"] },
      ];
      const deps = { probe: (o) => { const v = wasm.vaultAuditProbe(g.audit.secretHex, o.commitment_hex, o.encrypted_data_hex, o.sender_offset_pub_hex); return v === "null" ? null : BigInt(v); }, scriptHex: "" };
      const st = A.summarize(await A.buildLedger(blocks, deps));
      const inE = st.entries.filter((e) => e.kind === "in"), outE = st.entries.filter((e) => e.kind === "out");
      check("audit ledger: the deposit shows as incoming", inE.length === 1 && inE[0].valueMicro === 5_000_000n && inE[0].height === 100);
      check("audit ledger: the payment shows as outgoing (payment + fee)", outE.length === 1 && outE[0].valueMicro === 2_001_000n && outE[0].height === 120, outE.map((e) => String(e.valueMicro)).join(","));
      check("audit ledger: the remaining balance is the change", st.balanceMicro === 2_999_000n && st.unspentCount === 1, String(st.balanceMicro));
      check("audit ledger: the recipient's output is not counted", st.entries.length === 2);
      check("audit ledger: the unspent output is listed with its hash, amount and block", st.unspent.length === 1 && st.unspent[0].hash === "h-chg" && st.unspent[0].valueMicro === 2_999_000n && st.unspent[0].height === 120, JSON.stringify(st.unspent, (k, v) => typeof v === "bigint" ? String(v) : v));
    }
    // a member whose signer lacks the audit secret refuses a payment with change
    const g2 = await formGroup(2, 3, undefined, true);
    const dep2 = JSON.parse(funder.createVaultInput(g2.setup.record, 5_000_000n));
    const deposit2 = await flow.postDeposit(g2.members[0].relay, g2.members[0].token, { outputJson: dep2.outputJson, inputMaskHex: dep2.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const bare = g2.members.find((x) => x.myIndex === quorum[1]);
    bare.signer.bind(g2.setup.record, bare.myIndex); // bind clears the audit secret: this member never had it
    const c2 = new Map(g2.members.map((mem) => [mem.myIndex, ctxFor(g2, mem, 2, 3)]));
    c2.get(bare.myIndex).audit = undefined;
    const sw = await flow.createSweep(c2.get(0), { deposit: deposit2, recipient: recipient.getAddress().toBase58(), amountMicro: 2_000_000n, feeMicro: 1000n, quorum });
    const relayR2 = new VaultRelay(base, g2.vid, await C.importSecretKey(C.newSecretKey()));
    let confirmed2 = false, refused = false, lastErr = "", ph;
    for (let r = 0; r < 12 && !refused; r++) {
      for (const idx of quorum) {
        try { const v = await flow.advanceSweep(c2.get(idx), sw.sid, { join: true, approve: true, assemble: true, publish: idx === 0 }); ph = v.phase; }
        catch (e) { refused = true; lastErr = String(e.message ?? e); }
      }
      if (!confirmed2) {
        const { request } = await flow.readPaymentRequest(relayR2, sw.link);
        if (request) { await flow.confirmPayment(relayR2, sw.link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d)); confirmed2 = true; }
      }
    }
    check("audit: the recipient confirmed, so only the missing audit secret can stop the payment", confirmed2);
    check("audit: a signer without the audit secret does not approve a payment with change", refused && ph !== "published", lastErr.slice(0, 80) + " | " + ph);
  }

  // --- backup: only the member's own seed opens it, and any change to the file is noticed ---
  {
    const g = await formGroup(2, 3);
    const me = g.wallets[0], other = g.wallets[1];
    const content = { vid: g.vid, network: "esmeralda", m: 2, n: 3, slot: 0, label: "Team", me: "Alex", createdAt: 1, sealingKey: g.vaultKey, record: g.setup.record, deposits: [{ id: "aa".repeat(8), outputJson: "{}", inputMaskHex: "11".repeat(32), valueMicro: "5", fundedAt: 1 }, { id: "chg-" + "bb".repeat(8), outputJson: "{}", inputMaskHex: "22".repeat(32), valueMicro: "7", fundedAt: 2, note: "change" }] };
    const file = await B.createBackup(me, 7, content);
    const back = await B.openBackup(me, file);
    check("backup: the same wallet gets back exactly what was saved", JSON.stringify(back) === JSON.stringify(content));
    check("backup: the file names neither the vault nor the address", !file.includes(g.vid) && !file.includes(g.addresses[0]) && !file.includes(g.vaultKey));
    await expectThrow("backup: another wallet cannot open it", () => B.openBackup(other, file));
    const f = JSON.parse(file);
    await expectThrow("backup: a changed ciphertext is refused", () => B.openBackup(me, JSON.stringify({ ...f, sealed: f.sealed.slice(0, -4) + (f.sealed.endsWith("AAAA") ? "BBBB" : "AAAA") })));
    await expectThrow("backup: a changed number is refused", () => B.openBackup(me, JSON.stringify({ ...f, index: 8 })));
    await expectThrow("backup: a changed name is refused", () => B.openBackup(me, JSON.stringify({ ...f, id: "00".repeat(32) })));
    await expectThrow("backup: not a backup", () => B.openBackup(me, "{}"));
    await expectThrow("backup: not json", () => B.openBackup(me, "hello"));
    for (const [what, bad] of [["a deposit id that is a path", "../slot1/x"], ["a deposit id with a slash", "chg-aa/slot1"], ["a short deposit id", "aa"]]) {
      const forged = await B.createBackup(me, 7, { ...content, deposits: [{ ...content.deposits[0], id: bad }] });
      await expectThrow(`backup: ${what} is refused`, () => B.openBackup(me, forged));
    }
    await expectThrow("backup: a deposit without a valid mask is refused", async () => B.openBackup(me, await B.createBackup(me, 7, { ...content, deposits: [{ ...content.deposits[0], inputMaskHex: "zz" }] })));
    const again = await B.createBackup(me, 7, content);
    check("backup: two backups of the same data differ (fresh nonce)", again !== file);
    check("backup: the key and the name are different wallets', different numbers'", me.vaultBackupKey(0) !== me.vaultBackupKey(1) && me.vaultBackupKey(0) !== other.vaultBackupKey(0));
  }

  // --- a member who posts a bad partial signature is named, and a restart without them finishes ---
  {
    const g = await formGroup(2, 3);
    const funder = new wasm.WasmWallet("esmeralda");
    const dep = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const deposit = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: dep.outputJson, inputMaskHex: dep.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
    const recipient = new wasm.WasmWallet("esmeralda");
    const quorum = [0, 2];
    const ctxs = new Map(g.members.map((mem) => [mem.myIndex, ctxFor(g, mem, 2, 3)]));
    const { sid, link } = await flow.createSweep(ctxs.get(0), { deposit, recipient: recipient.getAddress().toBase58(), amountMicro: 4_999_000n, feeMicro: 1000n, quorum });
    const relayR = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey()));
    let confirmed = false, view;
    // member at policy index 0 goes first each round; stop as soon as index 2 has signed, before 0 does
    for (let r = 0; r < 40; r++) {
      for (const idx of quorum) view = await flow.advanceSweep(ctxs.get(idx), sid, { join: true, approve: true, assemble: true });
      if (!confirmed) {
        const { request } = await flow.readPaymentRequest(relayR, link);
        if (request) { await flow.confirmPayment(relayR, link, request, (a, b, c, d) => recipient.confirmVaultRecipient(a, b, c, d)); confirmed = true; }
      }
      view = await flow.readSweep(ctxs.get(0), sid);
      if (view.partials[1] !== null && view.partials[0] === null) break;
    }
    check("blame: the honest member signed and the other has not", view.partials[1] !== null && view.partials[0] === null, JSON.stringify(view.partials.map((x) => x !== null)) + " " + view.phase);
    const cheat = g.members.find((x) => x.myIndex === 0);
    const bad = JSON.parse(cheat.signer.sign("[" + view.gates.join(",") + "]"));
    bad.pairedOffsetHex = "01" + "00".repeat(31);
    await cheat.relay.put("sweep/" + sid + "/slot" + cheat.slot + "/partial", cheat.token, bad);
    let caught = null;
    try { await flow.advanceSweep(ctxs.get(2), sid, { assemble: true }); } catch (e) { caught = e; }
    check("blame: the assembler names the member who sent the bad partial", caught?.name === "BadPartialError" && caught.slots.length === 1 && caught.slots[0] === cheat.slot, String(caught?.message ?? "no error").slice(0, 90));
  }

  // --- adversarial, against the finished 5-of-7 group ---
  const { g, sid } = big;
  const rogueRelay = new VaultRelay(base, g.vid, g.key);
  await expectThrow("stranger without a token cannot write", () => rogueRelay.put("setup/slot0/pub", C.randomHex(32), { publicKeyHex: "00".repeat(32), label: "x" }, g.key));
  await expectThrow("member cannot write another member's slot", () => g.members[1].relay.put(`sweep/${sid}/slot0/commit`, g.members[1].token, { x: 1 }));
  const wrongKey = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey()));
  check("a reader with the wrong vault key sees nothing", Object.keys(await wrongKey.items("sweep/")).length === 0);
  // relay-side tamper: copy a sealed item to a different key; AAD binding must reject it
  const raw = await g.members[0].relay.rawItems(`sweep/${sid}/`);
  const [someKey, someVal] = Object.entries(raw).find(([k]) => k.endsWith("/commit"));
  const moved = await g.members[0].relay.items("never/");
  check("sealed items are bound to their key (moved ciphertext fails to open)", await (async () => {
    try { await C.open(g.key, `${g.vid}|sweep/${sid}/slot99/commit`, someVal); return false; } catch { return true; }
  })());
  void moved; void someKey;

  // --- membership by address key ---
  {
    const addrs = [big.g.addresses[0], big.g.addresses[1], big.g.addresses[2]];
    void addrs;
    const w = [new wasm.WasmWallet("esmeralda"), new wasm.WasmWallet("esmeralda"), new wasm.WasmWallet("esmeralda")];
    const adr = w.map(addressOf);
    const vid = await createRelayVault(base, { m: 2, n: 3, network: "esmeralda", addresses: adr });
    const meta = await new VaultRelay(base, vid, null).meta();
    check("relay lists the member addresses and who has claimed", meta.addresses.length === 3 && meta.claimed.every((c) => c === false));
    check("a wallet finds its own slot from the address list", M.mySlot(wasm, w[1], meta) === 1 && M.mySlot(wasm, new wasm.WasmWallet("esmeralda"), meta) === -1);
    await expectThrow("a wallet that is not the listed member cannot claim the slot", () => M.claimMySlot(base, vid, 0, w[1]));
    await expectThrow("an outsider cannot claim a slot", () => M.claimMySlot(base, vid, 2, new wasm.WasmWallet("esmeralda")));
    const t0 = await M.claimMySlot(base, vid, 0, w[0]);
    check("the same wallet can claim again (recovery after clearing the browser)", (await M.claimMySlot(base, vid, 0, w[0])) === t0);
    await expectThrow("a different token for a claimed slot is refused", () =>
      import("node:crypto").then(async (cr) => {
        const bad = cr.randomBytes(32).toString("hex");
        const { claimSlot } = await imp("relay");
        await claimSlot(base, vid, 0, bad, (msg) => M.sign(w[0], "item", msg));
      }));
    // the vault key is encrypted to each address: another member cannot open it
    const r0 = new VaultRelay(base, vid, null);
    const vk = C.newSecretKey();
    // A member racing the creator to hand member 1 a key of their own is refused by the relay.
    const t2 = await M.claimMySlot(base, vid, 2, w[2]);
    await expectThrow("a member other than the creator cannot write a vault key copy", () => r0.putRaw("keys/to-1", t2, JSON.stringify({ e: "00".repeat(32), c: "x" })));
    const progress = [];
    await M.publishVaultKey(wasm, r0, t0, adr, vk, (d) => progress.push(d));
    const firstCopy = await r0.getRawItem("keys/to-1");
    await M.publishVaultKey(wasm, r0, t0, adr, C.newSecretKey());
    check("publishing again leaves existing copies alone (resume after an interruption)", (await r0.getRawItem("keys/to-1")) === firstCopy && progress.length === adr.length);
    check("a member opens their own copy of the vault key", (await M.fetchVaultKey(w[1], r0, 1)) === vk);
    check("another wallet cannot open a copy meant for someone else", (await M.fetchVaultKey(w[2], r0, 1)) === null);
    check("an outsider wallet cannot open it either", (await M.fetchVaultKey(new wasm.WasmWallet("esmeralda"), r0, 1)) === null);
    // the signing key and token are re-derived from the seed
    const again = wasm.WasmVaultSigner.fromWallet(w[0], vid);
    check("the same wallet re-creates the same signing key and token", again.publicKeyHex === wasm.WasmVaultSigner.fromWallet(w[0], vid).publicKeyHex && w[0].vaultRelayToken(vid) === t0);
    check("a different vault gives an unrelated key", again.publicKeyHex !== wasm.WasmVaultSigner.fromWallet(w[0], "ab".repeat(32)).publicKeyHex);
    // a key bound by someone else's address is not accepted into the group
    const t1 = await M.claimMySlot(base, vid, 1, w[1]);
    const rk = new VaultRelay(base, vid, await C.importSecretKey(vk));
    const evil = wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", "07".repeat(32));
    const forged = M.sign(w[2], "bind", M.bindMessage(vid, 1, evil.publicKeyHex)); // signed by the wrong wallet
    await flow.postMyPub(rk, t1, 1, evil, "mallory", forged);
    const seen = await flow.readSetup(wasm, rk, 2, 3, "esmeralda", adr);
    check("a key without the member's own address signature is ignored", seen.joined === 0);
  }

  // --- interrupted browser: a fresh ctx mid-round cannot resume and must not corrupt the sweep ---
  const g2 = await formGroup(2, 3);
  const funder = new wasm.WasmWallet("esmeralda");
  const d = JSON.parse(funder.createVaultInput(g2.setup.record, 5_000_000n));
  const dep2 = await flow.postDeposit(g2.members[0].relay, g2.members[0].token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: "5000000", fundedAt: Date.now() });
  const rcp = new wasm.WasmWallet("esmeralda");
  const c0 = ctxFor(g2, g2.members[0], 2, 3);
  const { sid: sid2 } = await flow.createSweep(c0, { deposit: dep2, recipient: rcp.getAddress().toBase58(), amountMicro: 4_999_000n, feeMicro: 1000n, quorum: [0, 1] });
  const idx = [g2.members[0].myIndex, g2.members[1].myIndex].sort();
  const quorum2 = idx;
  // (the sweep above used indexes [0,1]; use whichever members hold them)
  const holder = (i) => g2.members.find((x) => x.myIndex === i);
  const cA = ctxFor(g2, holder(0), 2, 3);
  await flow.advanceSweep(cA, sid2, { join: true, assemble: true });
  const reloaded = ctxFor(g2, holder(0), 2, 3); // same member, new page: in-memory round state is gone
  reloaded.signer = new wasm.WasmVaultSigner("esmeralda");
  const secret = holder(0).signer.exportSecretKeyHex();
  reloaded.signer = wasm.WasmVaultSigner.fromSecretKeyHex("esmeralda", secret);
  flow.bindSigner(reloaded.signer, g2.setup);
  const v = await flow.advanceSweep(reloaded, sid2, { join: true, approve: true, assemble: true });
  check("a reloaded browser does not re-commit (would reuse nothing, but must not double-write)", v.mine.committed && !v.live);

  // --- cancel: any member can cancel before the tx is signed; it then stays cancelled ---
  {
    const cc = ctxFor(g2, holder(1), 2, 3);
    await flow.cancelSweep(cc, sid2);
    const after = await flow.readSweep(cA, sid2);
    check("a cancelled payment shows as cancelled to every member", after.phase === "cancelled");
    const again = await flow.advanceSweep(cA, sid2, { join: true, approve: true, assemble: true, publish: true });
    check("a cancelled payment cannot be advanced", again.phase === "cancelled" && !again.finalTx);
    await expectThrow("a stranger cannot cancel", () => g2.members[0].relay.put(`sweep/${sid2}/cancel`, C.randomHex(32), { x: 1 }));
    await expectThrow("a completed payment cannot be cancelled", () => flow.cancelSweep(ctxFor(big.g, big.g.members[0], 5, 7), big.sid));
  }
  // --- a bad receipt from a stranger is not accepted by signers ---
  void quorum2;

  // --- any-m-of-n requests, partial spend with change, and spending that change again ---
  {
    const g = await formGroup(2, 3);
    const funder = new wasm.WasmWallet('esmeralda');
    const d = JSON.parse(funder.createVaultInput(g.setup.record, 5_000_000n));
    const dep = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: '5000000', fundedAt: Date.now() });
    const byIndex = (i) => g.members.find((x) => x.myIndex === i);
    const ctxCache = new Map(); // one long-lived context per member, as in the real UI
    const ctxOf = (i) => { if (!ctxCache.has(i)) ctxCache.set(i, ctxFor(g, byIndex(i), 2, 3)); return ctxCache.get(i); };
    const rcp = new wasm.WasmWallet('esmeralda');
    const relayR = new VaultRelay(base, g.vid, await C.importSecretKey(C.newSecretKey()));

    async function pay(creator, joiners, amount) {
      const c = ctxOf(creator);
      const { pid, link } = await flow.createPaymentRequest(c, { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: amount, feeMicro: 1000n });
      for (const j of joiners) { await new Promise((r) => setTimeout(r, 5)); await flow.joinPayment(ctxOf(j), pid); }
      return { pid, link };
    }
    // member 0 asks; members 2 then 1 join (member 0 does not sign); a late third join must not enter the group
    const { pid, link } = await pay(0, [2, 1], 2_000_000n);
    const before = await flow.readRequest(ctxOf(0), pid);
    check('request waits for enough joiners', before.joins.length === 2 && !before.hasSession);
    const made = await Promise.all([0, 1, 2].map((i) => flow.ensureSession(ctxOf(i), pid)));
    check('exactly one client creates the session under concurrent attempts', made.filter(Boolean).length === 1);
    await flow.joinPayment(ctxOf(0), pid); // too late
    const after = await flow.readPayment(ctxOf(0), pid);
    check('signing group is the first two joiners, not the late third', JSON.stringify(after.sweep.terms.quorum) === JSON.stringify([1, 2]), JSON.stringify(after.sweep.terms.quorum));
    check('change is the rest of the deposit', after.changeMicro === 5_000_000n - 2_000_000n - 1000n);
    let confirmed = false, view;
    for (let r = 0; r < 40; r++) {
      for (const i of [1, 2]) view = await flow.advanceSweep(ctxOf(i), pid, { join: true, approve: true, assemble: true, publish: i === 1 });
      if (!confirmed) {
        const { request } = await flow.readPaymentRequest(relayR, link);
        if (request) { await flow.confirmPayment(relayR, link, request, (a, b, c2, d2) => rcp.confirmVaultRecipient(a, b, c2, d2)); confirmed = true; }
      }
      if (view.phase === 'published') break;
    }
    check('partial payment published', view.phase === 'published', view.phase);
    const tx = JSON.parse(view.finalTx);
    check('transaction has the payment and a change output', tx.body.outputs.length === 2);
    const ch = flow.changeDepositOf(ctxOf(0), view);
    check('change becomes a new vault deposit', ch && ch.valueMicro === String(5_000_000 - 2_000_000 - 1000));

    // spend the change in full to someone else, using whichever two members join first this time
    const rcp2 = new wasm.WasmWallet('esmeralda');
    const c0 = ctxOf(0);
    const resolved = await flow.resolveDeposit(c0, 'chg-' + pid);
    check('change deposit resolves by id', resolved && resolved.inputMaskHex === ch.inputMaskHex);
    // The payment's records are lost (relay data gone, a new board) but a backup put the change back as a
    // record: it still resolves. Without that record it does not.
    {
      const hide = (k) => k.startsWith(`sweep/${pid}`) || k.startsWith(`pay/${pid}`) || k.startsWith(`r/${pid}`);
      const blind = Object.create(c0.relay);
      blind.transportGet = async (k) => (hide(k) ? null : c0.relay.transportGet(k));
      blind.transportList = async (p) => { const r = await c0.relay.transportList(p); for (const k of Object.keys(r.items)) if (hide(k)) { delete r.items[k]; delete r.times[k]; } return r; };
      const lost = { ...c0, relay: blind };
      check('without its payment records, change does not resolve from nothing', (await flow.resolveDeposit(lost, 'chg-' + pid)) === null);
      await c0.relay.put(`dep/chg-${pid}`, c0.token, ch);
      const back = await flow.resolveDeposit(lost, 'chg-' + pid);
      check('change put back from a backup resolves once the payment records are gone', back && back.inputMaskHex === ch.inputMaskHex && back.valueMicro === ch.valueMicro);
    }
    const { pid: pid2, link: link2 } = await (async () => {
      const r = await flow.createPaymentRequest(c0, { deposit: resolved, recipient: rcp2.getAddress().toBase58(), amountMicro: BigInt(resolved.valueMicro) - 1000n, feeMicro: 1000n });
      await flow.joinPayment(ctxOf(0), r.pid); await new Promise((q) => setTimeout(q, 5)); await flow.joinPayment(ctxOf(1), r.pid);
      return r;
    })();
    await flow.ensureSession(ctxOf(0), pid2);
    let conf2 = false, v2;
    for (let r = 0; r < 40; r++) {
      for (const i of [0, 1]) v2 = await flow.advanceSweep(ctxOf(i), pid2, { join: true, approve: true, assemble: true, publish: i === 0 });
      if (!conf2) {
        const { request } = await flow.readPaymentRequest(relayR, link2);
        if (request) { await flow.confirmPayment(relayR, link2, request, (a, b, c2, d2) => rcp2.confirmVaultRecipient(a, b, c2, d2)); conf2 = true; }
      }
      if (v2.phase === 'published') break;
    }
    check('the change was spent by a different pair of members', v2.phase === 'published', v2.phase);

    // one-click approval: no recipient step, and a signer refuses terms that differ from the request
    {
      const d3 = JSON.parse(funder.createVaultInput(g.setup.record, 3_000_000n));
      const dep3 = await flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: d3.outputJson, inputMaskHex: d3.inputMaskHex, valueMicro: '3000000', fundedAt: Date.now() });
      const rcp3 = new wasm.WasmWallet('esmeralda');
      const { pid: pid4 } = await flow.createPaymentRequest(ctxOf(0), { deposit: dep3, recipient: rcp3.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
      await flow.joinPayment(ctxOf(0), pid4); await new Promise((q) => setTimeout(q, 5)); await flow.joinPayment(ctxOf(1), pid4);
      await flow.ensureSession(ctxOf(0), pid4);
      const good = { recipient: rcp3.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n };
      const wrong = { ...good, amountMicro: 1_000_001n };
      let refused = null;
      for (let r = 0; r < 20; r++) {
        await flow.advanceSweep(ctxOf(0), pid4, { join: true, approve: true, expect: good, assemble: true });
        try { await flow.advanceSweep(ctxOf(1), pid4, { join: true, approve: true, expect: wrong, assemble: true }); } catch (e) { refused = String(e.message ?? e); }
      }
      const sv = await flow.readSweep(ctxOf(0), pid4);
      check('a waived payment records that no receipt is needed', sv.terms.receiptWaived === true);
      check('no recipient request is ever published for a waived payment', !(await g.members[0].relay.rawItems('sweep/' + pid4 + '/req'))[`sweep/${pid4}/req`]);
      check('a signer refuses terms that differ from the request', !!refused && /differs/.test(refused), refused);
      check('only the signer whose review matched approved', sv.gates.filter(Boolean).length === 1);
      check('the payment cannot finish without the second approval', !sv.finalTx);
    }

    // overspending and cancel at request stage
    await expectThrow('payment larger than the deposit is refused', () => flow.createPaymentRequest(c0, { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 5_000_000n, feeMicro: 1000n }));
    const { pid: pid3 } = await flow.createPaymentRequest(c0, { deposit: dep, recipient: rcp.getAddress().toBase58(), amountMicro: 1_000_000n, feeMicro: 1000n });
    await flow.cancelSweep(c0, pid3);
    await flow.joinPayment(ctxOf(1), pid3); await flow.joinPayment(ctxOf(2), pid3);
    check('a cancelled request never gets a session', (await flow.ensureSession(ctxOf(1), pid3)) === false);
  }

// --- griefing by one member: who may cancel, who comes first, rigged sessions, restart without a staller ---
{
  const g = await formGroup(2, 3);
  const funder = new wasm.WasmWallet('esmeralda');
  const mk = async (value) => {
    const d = JSON.parse(funder.createVaultInput(g.setup.record, BigInt(value)));
    return flow.postDeposit(g.members[0].relay, g.members[0].token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: String(value), fundedAt: Date.now() });
  };
  const dep = await mk(5_000_000);
  const byIndex = (i) => g.members.find((x) => x.myIndex === i);
  const cache = new Map();
  const ctxOf = (i) => { if (!cache.has(i)) cache.set(i, ctxFor(g, byIndex(i), 2, 3)); return cache.get(i); };
  const rcp = new wasm.WasmWallet('esmeralda').getAddress().toBase58();
  const ask = (by, extra = {}) => flow.createPaymentRequest(ctxOf(by), { deposit: dep, recipient: rcp, amountMicro: 1_000_000n, feeMicro: 1000n, ...extra });
  const tick = () => new Promise((r) => setTimeout(r, 8));

  // 1. only the requester or a signer of that payment can cancel
  {
    const { pid } = await ask(0);
    await flow.joinPayment(ctxOf(0), pid); await tick(); await flow.joinPayment(ctxOf(1), pid);
    await flow.ensureSession(ctxOf(0), pid);
    await expectThrow('a member who is neither requester nor signer cannot cancel', () => flow.cancelSweep(ctxOf(2), pid));
    // writing the record by hand under its own slot does not count either: the relay accepts it, the clients do not
    await ctxOf(2).relay.put(`sweep/${pid}/slot${ctxOf(2).slot}/cancel`, ctxOf(2).token, { at: Date.now() });
    const still = await flow.readPayment(ctxOf(0), pid);
    check('a cancel record from an outsider is ignored by every client', still.phase !== 'cancelled', still.phase);
    await expectThrow('a bare cancel key is refused by the relay', () => ctxOf(1).relay.put(`sweep/${pid}/cancel`, ctxOf(1).token, { at: 1 }));
    await flow.cancelSweep(ctxOf(1), pid);
    check('a signer can cancel', (await flow.readPayment(ctxOf(0), pid)).phase === 'cancelled');
  }

  // 2. a forged join time does not buy a place in the group
  {
    const { pid } = await ask(0);
    await flow.joinPayment(ctxOf(0), pid); await tick(); await flow.joinPayment(ctxOf(1), pid); await tick();
    await ctxOf(2).relay.put(`pay/${pid}/join/slot${ctxOf(2).slot}`, ctxOf(2).token, { at: 0 });
    const r = await flow.readRequest(ctxOf(0), pid);
    check('joins are ordered by the relay clock, not the joiner\'s', r.joins.map((j) => j.index).join() === '0,1,2', r.joins.map((j) => j.index).join());
    await flow.ensureSession(ctxOf(0), pid);
    check('the forger is not in the signing group', JSON.stringify((await flow.readSweep(ctxOf(0), pid)).terms.quorum) === '[0,1]');
  }

  // 3. a member who writes the session with a quorum of their own choosing is ignored
  {
    const { pid } = await ask(0);
    await flow.joinPayment(ctxOf(0), pid); await tick(); await flow.joinPayment(ctxOf(1), pid);
    const other = await flow.createSweep(ctxOf(2), { deposit: dep, recipient: rcp, amountMicro: 1_000_000n, feeMicro: 1000n, quorum: [1, 2] });
    const rigged = await ctxOf(2).relay.get(`sweep/${other.sid}/meta`);
    await ctxOf(2).relay.put(`sweep/${pid}/meta`, ctxOf(2).token, { ...rigged, sid: pid });
    check('a session whose quorum is not the first joiners is not accepted', (await flow.readSweep(ctxOf(0), pid)) === null);
    const r = await flow.readRequest(ctxOf(0), pid);
    check('and the request shows as unusable so the requester starts again', r.cancelled === true);
  }

  // 4. a member who joins and then goes quiet: the requester restarts without them and the payment completes
  {
    const { pid } = await ask(0);
    await flow.joinPayment(ctxOf(2), pid); await tick(); await flow.joinPayment(ctxOf(1), pid);
    await flow.ensureSession(ctxOf(0), pid);
    await flow.advanceSweep(ctxOf(1), pid, { join: true });
    let view = await flow.readSweep(ctxOf(0), pid);
    const stalled = flow.stalledSlots(ctxOf(0), view);
    check('the member who never committed is identified as the one holding it up', stalled.length === 1 && stalled[0] === ctxOf(2).slot, JSON.stringify(stalled));
    await flow.cancelSweep(ctxOf(0), pid); // the requester is not in the group but may cancel
    check('the requester can cancel a stalled payment', (await flow.readPayment(ctxOf(0), pid)).phase === 'cancelled');
    await expectThrow('cannot exclude so many members that nobody could finish', () => ask(0, { exclude: [ctxOf(1).slot, ctxOf(2).slot] }));
    await expectThrow('cannot exclude yourself', () => ask(0, { exclude: [ctxOf(0).slot] }));
    const next = await ask(0, { exclude: stalled });
    await expectThrow('an excluded member cannot join the new attempt', () => flow.joinPayment(ctxOf(2), next.pid));
    await ctxOf(2).relay.put(`pay/${next.pid}/join/slot${ctxOf(2).slot}`, ctxOf(2).token, { at: Date.now() }); // writing it by hand does not help
    await flow.joinPayment(ctxOf(0), next.pid); await tick(); await flow.joinPayment(ctxOf(1), next.pid);
    const rq = await flow.readRequest(ctxOf(0), next.pid);
    check('excluded members\' joins are ignored', rq.joins.every((j) => j.slot !== ctxOf(2).slot));
    await flow.ensureSession(ctxOf(0), next.pid);
    let v;
    for (let r = 0; r < 40; r++) {
      for (const i of [0, 1]) v = await flow.advanceSweep(ctxOf(i), next.pid, { join: true, approve: true, assemble: true, publish: i === 0 });
      if (v.phase === 'published') break;
    }
    check('the payment completes without the member who stalled', v.phase === 'published', v.phase);
  }
}
} catch (e) {
  if (e !== "live-done") throw e;
} finally {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
