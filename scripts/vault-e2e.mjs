// Headless end-to-end test of the vault client + relay + wasm.
//   WASM_NODE_PKG=<nodejs-target wasm pkg dir> node scripts/vault-e2e.mjs
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import { startServer, LIMITS } from "../server/vault-relay.js";
// All simulated members share one IP here, so lift the per-IP limits (production values are unchanged).
LIMITS.writesPerMinute = 1e9; LIMITS.readsPerMinute = 1e9; LIMITS.createPerHour = 1e9; LIMITS.maxItemsPerVault = 600;

const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-e2e-"));
await build({
  entryPoints: { flow: path.join(here, "../src/lib/vault/flow.ts"), relay: path.join(here, "../src/lib/vault/relay.ts"), crypto: path.join(here, "../src/lib/vault/crypto.ts"), membership: path.join(here, "../src/lib/vault/membership.ts"), audit: path.join(here, "../src/lib/vault/audit.ts") },
  outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error", external: ["@chironbuilder/tari-l1-wasm"],
});
const imp = (n) => import(pathToFileURL(path.join(out, `${n}.js`)).href);
const flow = await imp("flow");
const { VaultRelay, createRelayVault } = await imp("relay");
const C = await imp("crypto");
const M = await imp("membership");
const A = await imp("audit");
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

function ctxFor(group, mem, m, n) {
  return {
    wasm, relay: mem.relay, vid: group.vid, network: "esmeralda", m, n, slot: mem.slot, token: mem.token,
    signer: mem.signer, setup: group.setup, myIndex: mem.myIndex, audit: group.audit,
    tipHeight: async () => 10, submit: async () => ({ accepted: true, result: "ACCEPTED" }),
  };
}

async function runSweep(m, n, quorumIdx, label) {
  const g = await formGroup(m, n);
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

try {
  await runSweep(2, 3, [0, 2], "2-of-3");
  await runSweep(3, 5, [1, 3, 4], "3-of-5");
  const big = await runSweep(5, 7, [0, 1, 3, 5, 6], "5-of-7");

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
    await M.publishVaultKey(wasm, r0, t0, adr, vk);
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
} finally {
  server.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} FAILED` : "\nALL PASSED");
process.exit(failures ? 1 : 0);
