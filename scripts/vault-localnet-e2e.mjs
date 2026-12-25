// Funded end-to-end test of a vault on a real Tari LocalNet node: coins mined to a funder wallet fund an audited
// 2-of-3 vault with the wallet's own funding builder, two members who are never online together pay a recipient
// with the wallet's own payment flow and node calls (rpc.ts), the recipient's wallet finds the payment in a block,
// the change is spent by a second payment, and the audit scan reads it all back from real blocks.
//
//   LOCALNET_HTTP=http://127.0.0.1:18200 LOCALNET_MINE="<command that mines {N} blocks to {ADDR}>" \
//     WASM_NODE_PKG=<nodejs-target wasm pkg dir> node scripts/vault-localnet-e2e.mjs
//
// The node: scripts/vault-localnet-node.sh start. LOCALNET_MINE is run by the system shell after {N} and {ADDR} are
// filled in, e.g. "TARI_WS=~/tari scripts/vault-localnet-node.sh mine {N} {ADDR}", or on Windows with the node in WSL:
//   wsl bash -c "TARI_WS=~/tari /mnt/c/.../scripts/vault-localnet-node.sh mine {N} {ADDR}" 
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { startServer, LIMITS } from "../server/vault-relay.js";
LIMITS.writesPerMinute = 1e9; LIMITS.readsPerMinute = 1e9; LIMITS.createPerHour = 1e9;

const NET = "localnet";
const HTTP = process.env.LOCALNET_HTTP ?? "http://127.0.0.1:18200";
const MINE = process.env.LOCALNET_MINE;
if (!MINE) throw new Error("set LOCALNET_MINE (see the header)");

const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-localnet-"));
const memoryStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; };
globalThis.localStorage = memoryStorage();
const src = (p) => path.join(here, "../src/lib", p);
await build({
  entryPoints: { dkg: src("vault/dkg.ts"), flow: src("vault/flow.ts"), relay: src("vault/relay.ts"), crypto: src("vault/crypto.ts"), membership: src("vault/membership.ts"), audit: src("vault/audit.ts"), rpc: src("rpc.ts"), scanner: src("scanner.ts") },
  outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error", external: ["@chironbuilder/tari-l1-wasm", "@chironbuilder/ootle-sdk"],
});
const imp = (n) => import(pathToFileURL(path.join(out, `${n}.js`)).href);
const flow = await imp("flow"), { VaultRelay, createRelayVault } = await imp("relay"), C = await imp("crypto"), M = await imp("membership"), A = await imp("audit");
const R = await imp("rpc"), S = await imp("scanner"), D = await imp("dkg");
// VAULT_KIND=threshold: the vault key comes from the distributed key generation (docs section 18).
const THRESHOLD = process.env.VAULT_KIND === "threshold";
// VAULT_M / VAULT_N: the vault's size (default 2 of 3).
const VM = Number(process.env.VAULT_M ?? 2), VN = Number(process.env.VAULT_N ?? 3);
if (!Number.isInteger(VM) || !Number.isInteger(VN) || VM < 2 || VM > VN || VN > 12) throw new Error("bad VAULT_M / VAULT_N");
const wasm = createRequire(import.meta.url)(path.resolve(process.env.WASM_NODE_PKG));
R.setRpcBase(HTTP);

let fails = 0;
const check = (name, ok, detail = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}: ${name}${detail ? ` (${detail})` : ""}`); };
const addressOf = (w) => { const a = w.getAddress(); const t = a.toBase58(); a.free(); return t; };
const tip = async () => (await R.rpcTip()).height;
const mine = (n, addr) => {
  if (!Number.isInteger(n) || n < 1 || !/^[1-9A-HJ-NP-Za-km-z]+$/.test(addr)) throw new Error("bad mine arguments");
  execSync(MINE.replaceAll("{N}", String(n)).replaceAll("{ADDR}", addr), { stdio: ["ignore", "ignore", "inherit"] });
};
const fee = (inputs, outputs, n, m) => (wasm.calculateFee(5n, 1, inputs, outputs, 300 + 40 + 33 * n + 70 * m + 250) * 3n) / 2n; // as VaultHome
async function waitTip(atLeast) {
  for (let i = 0; i < 120; i++) { if ((await tip()) >= atLeast) return; await new Promise((r) => setTimeout(r, 500)); }
  throw new Error(`tip never reached ${atLeast}`);
}
/** The outputs of blocks [from, to] that `wallet` can open: found from the light scan, then re-fetched in full and
 *  imported again before use, as the wallet's scanner does (the light scan carries placeholder fields). */
async function scanFor(wallet, from, to) {
  const found = [];
  for (const b of await R.rpcBlockBatch(from, to)) {
    const mine = b.outputs.filter((o) => S.tryImportOutput(wallet, o).handle);
    if (!mine.length) continue;
    const full = await R.rpcFullOutputs(b.height, mine.map((o) => o.commitment_hex), new Map(mine.map((o) => [o.commitment_hex, o.hash_hex])));
    for (const o of mine) {
      const f = full.get(o.commitment_hex);
      const { handle } = f ? S.tryImportOutput(wallet, f) : { handle: null };
      if (handle) found.push({ handle, height: b.height, o: f });
    }
  }
  return found;
}

const PORT = 18600 + Math.floor(Math.random() * 300);
const base = `http://127.0.0.1:${PORT}/api/vault`;
const relayDir = fs.mkdtempSync(path.join(os.tmpdir(), "vault-localnet-relay-"));
let server2 = null;
const server = startServer({
  port: PORT, bind: "127.0.0.1", dataDir: relayDir, corsOrigins: new Set(),
  verifyMember: (address, purpose, message, nonce, sig) => wasm.verifyVaultMember(address, purpose, message, nonce, sig),
});
await new Promise((r) => setTimeout(r, 200));

try {
  // 1. Coins for the funder: mined, then left to mature.
  const funder = new wasm.WasmWallet(NET);
  const start = await tip();
  console.log(`node tip ${start}; mining to the funder`);
  mine(3, addressOf(funder));
  await waitTip(start + 3);
  let coins = await scanFor(funder, start + 1, await tip());
  check("funder: the wallet's scanner finds the coinbase outputs mined to it", coins.length >= 3, `${coins.length}`);
  const maturity = Math.max(...coins.map((c) => Number(c.o.maturity || 0)));
  if ((await tip()) < maturity) { mine(maturity - (await tip()) + 1, addressOf(new wasm.WasmWallet(NET))); await waitTip(maturity + 1); }
  console.log(`coinbase matures at ${maturity}; tip ${await tip()}`);

  // 2. An audited 2-of-3 vault, members are fresh wallets.
  const wallets = Array.from({ length: VN }, () => new wasm.WasmWallet(NET));
  const addresses = wallets.map(addressOf);
  const vid = await createRelayVault(base, { m: VM, n: VN, network: NET, addresses, audit: true, ...(THRESHOLD ? { threshold: true } : {}) });
  const members = [];
  for (let slot = 0; slot < VN; slot++) {
    const token = await M.claimMySlot(base, vid, slot, wallets[slot]);
    members.push({ slot, wallet: wallets[slot], token, signer: THRESHOLD ? null : wasm.WasmVaultSigner.fromWallet(wallets[slot], vid), relay: new VaultRelay(base, vid, null) });
  }
  const vaultKey = C.newSecretKey();
  await M.publishVaultKey(wasm, members[0].relay, members[0].token, addresses, vaultKey);
  for (const mem of members) mem.relay.setKey(await C.importSecretKey(await M.fetchVaultKey(mem.wallet, mem.relay, mem.slot)));
  const audit = flow.deriveAudit(wasm, NET, vid, vaultKey);
  let setup;
  if (THRESHOLD) {
    for (const mem of members) {
      mem.dkg = new wasm.WasmDkg(NET, mem.slot + 1, VN, VM);
      mem.share = { current: null };
      mem.params = { wasm, wallet: mem.wallet, relay: mem.relay, token: mem.token, vid, network: NET, m: VM, n: VN, slot: mem.slot, addresses, label: `member${mem.slot}`, auditPublicHex: audit.publicHex };
    }
    for (let round = 0; round < 12; round++) {
      const st = [];
      for (const mem of members) st.push(await D.stepDkg(mem.params, mem.dkg, mem.share));
      if (st.every((x) => x.stage === "done")) break;
    }
    for (const mem of members) mem.signer = mem.share.current;
    setup = await D.readThresholdSetup({ wasm, relay: members[0].relay, vid, network: NET, m: VM, n: VN, addresses, auditPublicHex: audit.publicHex });
  } else {
    for (const mem of members) await flow.postMyPub(mem.relay, mem.token, mem.slot, mem.signer, `member${mem.slot}`, M.sign(mem.wallet, "bind", M.bindMessage(vid, mem.slot, mem.signer.publicKeyHex)));
    const preview = await flow.readSetup(wasm, members[0].relay, VM, VN, NET, addresses, audit.publicHex);
    for (const mem of members) await flow.postMyProof(mem.relay, mem.token, mem.slot, mem.signer, preview, VM, audit.publicHex);
    setup = await flow.readSetup(wasm, members[0].relay, VM, VN, NET, addresses, audit.publicHex);
  }
  check(`vault: the ${VM}-of-${VN} audited ${THRESHOLD ? "threshold" : "multisig"} policy is complete`, !!setup.record && members.every((m) => m.signer));
  for (const mem of members) mem.myIndex = flow.bindSigner(mem.signer, setup, audit.secretHex);

  const stores = new Map();
  const storeOf = (slot) => {
    if (!stores.has(slot)) { const m = new Map(); stores.set(slot, { load: async (s) => (m.has(s) ? JSON.parse(m.get(s)) : null), save: async (s, r) => void m.set(s, JSON.stringify(r)), remove: async (s) => void m.delete(s), m }); }
    return stores.get(slot);
  };
  const setOf = () => { const s = new Set(); return { has: (x) => s.has(x), add: (x) => void s.add(x) }; };
  const spent = new Map(), confirmed = new Map();
  const sends = [];
  // A fresh page for this member, with the same node calls as the wallet (runtime.ts).
  const visit = (mem) => {
    const signer = wasm.WasmVaultSigner.fromSecretKeyHex(NET, mem.signer.exportSecretKeyHex());
    flow.bindSigner(signer, setup, audit.secretHex);
    if (!spent.has(mem.slot)) { spent.set(mem.slot, setOf()); confirmed.set(mem.slot, setOf()); }
    return {
      wasm, relay: mem.relay, vid, network: NET, m: VM, n: VN, slot: mem.slot, token: mem.token, signer, setup, myIndex: mem.myIndex, audit,
      rounds: storeOf(mem.slot), spent: spent.get(mem.slot), confirmed: confirmed.get(mem.slot),
      tipHeight: tip, onChain: (h) => R.rpcOutputOnChain(h),
      submit: async (tx) => { const o = await R.rpcSubmit(tx); sends.push(o.result); return { accepted: o.accepted, result: o.result }; },
    };
  };

  // 3. Funding, with the wallet's own builder, coins and node submit.
  const coin = coins.sort((a, b) => Number(b.handle.valueMicro - a.handle.valueMicro))[0];
  const depositValue = coin.handle.valueMicro / 2n;
  const fundFee = fee(1, 3, VN, VM);
  const builder = new wasm.WasmVaultFundingBuilder(funder, setup.record);
  builder.addInput(coin.handle);
  builder.withAuditSecret(audit.secretHex);
  builder.withAmount(depositValue);
  builder.withFee(fundFee);
  const built = JSON.parse(builder.build());
  const fundOut = await R.rpcSubmit(built.transactionJson);
  check("fund: the node accepts the funding transaction", fundOut.accepted, fundOut.result);
  const a = members[0], b = members[VN - 1];
  // Q signs most payments (first VM members, a among them); Q2 (last VM, b among them) signs the second.
  const Q = members.slice(0, VM), Q2 = members.slice(VN - VM), QR = [...Q].reverse();
  const joinAll = async (q, pid) => { for (const mem of q) await flow.joinPayment(visit(mem), pid); };
  const dep = await flow.postDeposit(a.relay, a.token, { outputJson: built.outputJson, inputMaskHex: built.inputMaskHex, valueMicro: depositValue.toString(), fundedAt: Date.now() });
  check("fund: before a block, the deposit reads as not mined", (await flow.depositMined(visit(a), dep)) === false);
  let t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  check("fund: after a block, the deposit reads as mined", (await flow.depositMined(visit(a), dep)) === true);
  const depHash = wasm.vaultOutputHash(NET, dep.outputJson);
  check("fund: the record's output hash is the chain's", await R.rpcOutputOnChain(depHash));

  // 4. A payment by two members who are never online together, with the recipient's receipt.
  const rcp = new wasm.WasmWallet(NET);
  const pay1 = depositValue / 3n, fee1 = fee(1, 2, VN, VM);
  const { pid, link } = await flow.createPaymentRequest(visit(a), { deposit: dep, recipient: addressOf(rcp), amountMicro: pay1, feeMicro: fee1, requireReceipt: true });
  const relayR = new VaultRelay(base, vid, await C.importSecretKey(link.receiptKey));
  const confirmRecipient = async () => {
    const { request, confirmed: done } = await flow.readPaymentRequest(relayR, link);
    if (request && !done) await flow.confirmPayment(relayR, link, request, (w, x, y, z) => rcp.confirmVaultRecipient(w, x, y, z));
    return !!request;
  };
  await joinAll(Q, pid);
  let view = null, receipt = false;
  for (let r = 0; r < 16 && view?.phase !== "published"; r++) {
    if (!receipt) receipt = await confirmRecipient();
    for (const mem of QR) { ({ view } = await flow.continuePayment(visit(mem), pid)); if (view?.phase === "published") break; }
  }
  check("pay: the payment is published through the node", view?.phase === "published", `${view?.phase} sends=${JSON.stringify(sends)}`);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const got = await scanFor(rcp, t + 1, await tip());
  check("pay: the recipient's wallet finds the payment in the block, for the amount asked", got.length === 1 && got[0].handle.valueMicro === pay1, got.map((g) => g.handle.valueMicro).join(","));

  // 5. The change comes back as a deposit and pays a second payment.
  let book = await flow.readBook(visit(a));
  const change = book.deposits.find((d) => d.id.startsWith("chg-"));
  const expectChange = depositValue - pay1 - fee1;
  check("change: recorded as a deposit, for the deposit less payment and fee", !!change && BigInt(change.valueMicro) === expectChange, `${change?.valueMicro} vs ${expectChange}`);
  check("change: it is in a block", !!change && (await flow.depositMined(visit(a), change)) === true);
  const free = flow.unusedDeposits(book, (p) => p.phase !== "cancelled");
  check("change: the paid deposit is no longer offered, the change is", free.length === 1 && free[0].id === change.id, free.map((d) => d.id).join(","));
  const pay2 = expectChange / 2n, fee2 = fee(1, 2, VN, VM);
  const p2 = await flow.createPaymentRequest(visit(b), { deposit: change, recipient: addressOf(rcp), amountMicro: pay2, feeMicro: fee2 });
  await joinAll(Q2, p2.pid);
  let v2 = null;
  for (let r = 0; r < 16 && v2?.phase !== "published"; r++) for (const mem of Q2) { ({ view: v2 } = await flow.continuePayment(visit(mem), p2.pid)); if (v2?.phase === "published") break; }
  check("change: a second payment from the change is published (other quorum, no receipt)", v2?.phase === "published", v2?.phase);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const got2 = await scanFor(rcp, t + 1, await tip());
  check("change: the recipient finds the second payment", got2.length === 1 && got2[0].handle.valueMicro === pay2);

  // 6. Sending a mined payment again: the node refuses, and the wallet reads it as already sent, not as a failure.
  const again = await R.rpcSubmit(view.finalTx);
  check("resend: the node refuses a mined transaction", !again.accepted, again.result);
  console.log(`    node's answer to a resend: ${again.result}`);

  // 7. The audit scan over the real blocks: every amount in and out, the balance left, the spends watched.
  book = await flow.readBook(visit(a));
  const byOutput = await flow.depositsByOutput(visit(a));
  const deps = A.wasmAuditDeps(wasm, setup.record, audit.secretHex, (h, cs, hs) => R.rpcFullOutputs(h, cs, hs));
  deps.watch = new Set([...byOutput.keys(), depHash]);
  const blocks = await R.rpcBlockBatch(start + 1, await tip());
  const ledger = A.summarize(await A.buildLedger(blocks, deps));
  const left = expectChange - pay2 - fee2;
  check("audit: the balance read from the chain is what is left in the vault", ledger.balanceMicro === left && ledger.unspentCount === 1, `${ledger.balanceMicro} vs ${left}, ${ledger.unspentCount} outputs`);
  const ins = ledger.entries.filter((e) => e.kind === "in"), outs = ledger.entries.filter((e) => e.kind === "out");
  check("audit: in = the deposit, out = each payment with its fee (change nets off), all script-verified",
    ins.map((e) => e.valueMicro).join(",") === [depositValue].join(",") && outs.map((e) => e.valueMicro).join(",") === [pay1 + fee1, pay2 + fee2].join(",") && ledger.entries.every((e) => e.verified),
    JSON.stringify(ledger.entries.map((e) => [e.kind, String(e.valueMicro), e.verified])));
  check("audit: the spends of the deposit and the first change are seen", ledger.spentWatched.includes(depHash) && ledger.spentWatched.includes(wasm.vaultOutputHash(NET, change.outputJson)), JSON.stringify(ledger.spentWatched.map((h) => h.slice(0, 8))));
  const lastChange = book.deposits.find((d) => d.id.startsWith("chg-") && d.id !== change.id);
  check("audit: the unspent output is the last change's", !!lastChange && ledger.unspent[0].hash === wasm.vaultOutputHash(NET, lastChange.outputJson));

  // 8. Recovery from the chain finds nothing missing on a vault whose records are whole, and rebuilds a lost one.
  const added = await flow.recoverFromChain(visit(a), ledger.unspent.map((u) => u.hash), (h) => R.rpcFetchOutputJson(h));
  check("recover: nothing is added when every record is there", added.length === 0, `${added.length}`);
  const fullJson = await R.rpcFetchOutputJson(ledger.unspent[0].hash);
  const opened = fullJson ? JSON.parse(wasm.vaultAuditOpen(setup.record, audit.secretHex, fullJson)) : null;
  check("recover: the node's copy of the unspent output opens with the audit key to the right amount and a valid record",
    !!opened && BigInt(opened.valueMicro) === left && wasm.vaultDepositValid(setup.record, fullJson, opened.maskHex, left) === true);

  // 9. A payment signed from the deposit that was already spent: the node refuses it, and the wallet reads the chain
  // and concludes the deposit was spent by something else (not "not mined", not a failure to retry for ever).
  const p3 = await flow.createPaymentRequest(visit(a), { deposit: dep, recipient: addressOf(rcp), amountMicro: pay1, feeMicro: fee1 });
  await joinAll(Q, p3.pid);
  let v3 = null;
  const before3 = sends.length;
  for (let r = 0; r < 16 && !v3?.refused; r++) for (const mem of QR) { ({ view: v3 } = await flow.continuePayment(visit(mem), p3.pid)); if (v3?.refused) break; }
  const sender3 = Q.find((m) => spent.get(m.slot).has(dep.id));
  console.log(`    node's answer to a send from a spent deposit: ${sends.slice(before3).join(",")}`);
  check("spent: the node refuses a payment from the already spent deposit", sends.length > before3 && !/ACCEPTED/.test(sends.slice(before3).join(",")), sends.slice(before3).join(","));
  check("spent: the wallet concludes from the chain that the deposit was spent by something else", v3?.phase === "ready" && v3?.refused?.depositSpent === true && !v3?.refused?.depositNotMined, JSON.stringify(v3?.refused));
  check("spent: the sending browser stops counting that deposit, and does not send it again by itself", !!sender3 && (await (async () => { const n = sends.length; await flow.continuePayment(visit(sender3), p3.pid); return sends.length === n; })()));

  // 10. A payment mined with no record of it (the sender's report never reached the relay): the next member to send
  // gets a refusal from the node, finds the payment's outputs on chain, and records it as sent.
  const lastDep = flow.unusedDeposits(await flow.readBook(visit(a)), (p) => p.phase !== "cancelled").find((d) => d.id.startsWith("chg-"));
  const p4 = await flow.createPaymentRequest(visit(a), { deposit: lastDep, recipient: addressOf(rcp), amountMicro: 1_000_000n, feeMicro: fee1 });
  await joinAll(Q, p4.pid);
  let lost = null;
  const quiet = (mem) => ({ ...visit(mem), submit: async (tx) => { lost = tx; throw new Error("connection lost before the answer"); } });
  for (let r = 0; r < 16 && !lost; r++) for (const mem of QR) { try { await flow.continuePayment(quiet(mem), p4.pid); } catch { /* the lost send */ } if (lost) break; }
  const direct = lost ? await R.rpcSubmit(lost) : null;
  check("lost: the finished transaction reached the node with no record on the relay", direct?.accepted === true, direct?.result);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const other = a;
  const before4 = sends.length;
  let v4 = null;
  for (let r = 0; r < 3 && v4?.phase !== "published"; r++) ({ view: v4 } = await flow.continuePayment(visit(other), p4.pid, { publish: true }));
  console.log(`    node's answer to sending a mined payment again: ${sends.slice(before4).join(",")}`);
  check("lost: the member's send is refused by the node, read from the chain as already mined, and shown as sent", v4?.phase === "published" && v4?.published?.accepted === true, `${v4?.phase} ${JSON.stringify(v4?.published)}`);
  const got4 = await scanFor(rcp, t + 1, await tip());
  check("lost: the recipient has that payment", got4.length === 1 && got4[0].handle.valueMicro === 1_000_000n);

  // A deposit funded from one of the funder's other coins, recorded but not yet in a block. With `send: false` the
  // funding is built and recorded but not given to the node (returned for later), as when it never went through.
  const fundFrom = async (c, value, { send = true } = {}) => {
    const fb = new wasm.WasmVaultFundingBuilder(funder, setup.record);
    fb.addInput(c.handle);
    fb.withAuditSecret(audit.secretHex);
    fb.withAmount(value);
    fb.withFee(fundFee);
    const x = JSON.parse(fb.build());
    if (send) {
      const o = await R.rpcSubmit(x.transactionJson);
      if (!o.accepted) throw new Error(`funding refused: ${o.result}`);
    }
    const d = await flow.postDeposit(a.relay, a.token, { outputJson: x.outputJson, inputMaskHex: x.inputMaskHex, valueMicro: value.toString(), fundedAt: Date.now() });
    return { dep: d, fundingTx: x.transactionJson };
  };
  const runPayment = async (pid, until, rounds = 16) => {
    let v = null;
    for (let r = 0; r < rounds && !until(v); r++) for (const mem of QR) { ({ view: v } = await flow.continuePayment(visit(mem), pid)); if (until(v)) break; }
    return v;
  };
  const payFrom = async (d, amount, f = fee1) => {
    const p = await flow.createPaymentRequest(visit(a), { deposit: d, recipient: addressOf(rcp), amountMicro: amount, feeMicro: f });
    await joinAll(Q, p.pid);
    return p.pid;
  };

  // 11. A deposit whose funding the node has never seen (not mined, not in its mempool): the node refuses the payment,
  // the wallet reads the chain and records "not mined" (not "spent") and holds off; once the funding is mined, the
  // wallet sends the payment by itself.
  const f5 = await fundFrom(coins[1], 2_000_000_000n, { send: false });
  const pid5 = await payFrom(f5.dep, 500_000_000n);
  const before5 = sends.length;
  let v5 = await runPayment(pid5, (v) => !!v?.refused || v?.phase === "published");
  console.log(`    node's answer to a payment from a deposit it never saw funded: ${sends.slice(before5).join(",") || "(none)"}`);
  check("unfunded: the node refuses it, and the wallet records the deposit as not mined, not spent", v5?.phase === "ready" && v5?.refused?.depositNotMined === true && !v5?.refused?.depositSpent, `${v5?.phase} ${JSON.stringify(v5?.refused)}`);
  // Past the minute that automatic sending always waits after a send, so only the "not mined" hold-off is left.
  console.log("    waiting 61 s (automatic sending waits a minute after the last send)");
  await new Promise((r) => setTimeout(r, 61_000));
  const n5 = sends.length;
  await runPayment(pid5, () => false, 2);
  check("unfunded: while the deposit is not in a block, no member sends it again by itself", sends.length === n5, `${sends.length - n5} more sends`);
  const late = await R.rpcSubmit(f5.fundingTx);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  console.log("    funding sent late and mined");
  v5 = await runPayment(pid5, (v) => v?.phase === "published");
  check("unfunded: once the funding is mined, the wallet sends the payment by itself and the node accepts it", late.accepted && v5?.phase === "published" && /ACCEPTED/.test(sends.slice(n5).join(",")), `${late.result} ${v5?.phase} ${sends.slice(n5).join(",")}`);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const got5 = await scanFor(rcp, t + 1, await tip());
  check("unfunded: the recipient has the payment", got5.some((g) => g.handle.valueMicro === 500_000_000n), got5.map((g) => String(g.handle.valueMicro)).join(","));

  // 12. Before a block: the node takes a payment chained on a funding still in its mempool (the wallet's screen still
  // makes a payment wait for the block, since such a payment stands or falls with its funding). Then the whole of
  // that payment's change, less the fee, is paid out: one input, one output, nothing left in the vault.
  const { dep: dep6 } = await fundFrom(coins[2], 1_000_000_000n);
  const pidChained = await payFrom(dep6, 100_000_000n);
  const vc = await runPayment(pidChained, (v) => v?.phase === "published" || !!v?.refused);
  check("chained: the node accepts a payment from a deposit whose funding is still in its mempool", vc?.phase === "published", `${vc?.phase} ${sends.at(-1)}`);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const gotC = await scanFor(rcp, t + 1, await tip());
  check("chained: funding and payment are mined in the same block; the recipient has it", gotC.some((g) => g.handle.valueMicro === 100_000_000n) && (await flow.depositMined(visit(a), dep6)) === true);
  const chg6 = (await flow.readBook(visit(a))).deposits.find((d) => d.id === `chg-${pidChained}`);
  const fee6 = fee(1, 1, VN, VM);
  const all = chg6 ? BigInt(chg6.valueMicro) - fee6 : 0n;
  const pid6 = chg6 ? await payFrom(chg6, all, fee6) : null;
  const v6 = pid6 ? await runPayment(pid6, (v) => v?.phase === "published") : null;
  const tx6 = v6?.finalTx ? JSON.parse(v6.finalTx) : null;
  check("all: the whole change is paid out, one input and one output, accepted by the node", v6?.phase === "published" && tx6?.body.inputs.length === 1 && tx6?.body.outputs.length === 1, `${v6?.phase} ${sends.at(-1)}`);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const got6 = await scanFor(rcp, t + 1, await tip());
  check("all: the recipient has the change less the fee", got6.length === 1 && got6[0].handle.valueMicro === all);
  check("all: no change deposit appears for it", !(await flow.readBook(visit(a))).deposits.some((d) => d.id === `chg-${pid6}`));

  // 13. The relay loses every deposit, payment and receipt record (restored from an old copy that kept only the
  // membership and keys). A member reads the chain with the audit key, rebuilds the vault's unspent deposits, and
  // the rebuilt records pay a payment that the node accepts.
  const kept = JSON.parse(fs.readFileSync(path.join(relayDir, `${vid}.json`), "utf8"));
  const lostPrefixes = ["dep/", "sweep/", "pay/", "r/"];
  kept.items = Object.fromEntries(Object.entries(kept.items).filter(([k]) => !lostPrefixes.some((x) => k.startsWith(x))));
  const relayDir2 = fs.mkdtempSync(path.join(os.tmpdir(), "vault-localnet-relay2-"));
  fs.writeFileSync(path.join(relayDir2, `${vid}.json`), JSON.stringify(kept));
  const PORT2 = PORT + 1, base2 = `http://127.0.0.1:${PORT2}/api/vault`;
  server2 = startServer({ port: PORT2, bind: "127.0.0.1", dataDir: relayDir2, corsOrigins: new Set(), verifyMember: (ad, pu, me, no, si) => wasm.verifyVaultMember(ad, pu, me, no, si) });
  await new Promise((r) => setTimeout(r, 200));
  const sealKey = await C.importSecretKey(vaultKey);
  const relays2 = new Map(members.map((mem) => [mem.slot, new VaultRelay(base2, vid, sealKey)]));
  const visit2 = (mem) => ({ ...visit(mem), relay: relays2.get(mem.slot) });
  const before13 = await flow.readBook(visit2(a));
  check("rebuilt: the restored relay has the vault but no deposits or payments", before13.deposits.length === 0 && before13.payments.length === 0);
  const deps13 = A.wasmAuditDeps(wasm, setup.record, audit.secretHex, (h, cs, hs) => R.rpcFullOutputs(h, cs, hs));
  const ledger13 = A.summarize(await A.buildLedger(await R.rpcBlockBatch(start + 1, await tip()), deps13));
  const rebuilt = await flow.recoverFromChain(visit2(a), ledger13.unspent.map((u) => u.hash), (h) => R.rpcFetchOutputJson(h));
  const book13 = await flow.readBook(visit2(b));
  const sum13 = book13.deposits.reduce((x, d) => x + BigInt(d.valueMicro), 0n);
  check("rebuilt: every unspent vault output is rebuilt from the chain, and another member counts them all",
    ledger13.unspent.length >= 1 && rebuilt.length === ledger13.unspent.length && book13.deposits.length === rebuilt.length && sum13 === ledger13.balanceMicro,
    `${rebuilt.length} rebuilt of ${ledger13.unspent.length}, ${sum13} vs ${ledger13.balanceMicro}`);
  const from13 = book13.deposits[0];
  const pay13 = BigInt(from13.valueMicro) / 4n;
  const p13 = await flow.createPaymentRequest(visit2(a), { deposit: from13, recipient: addressOf(rcp), amountMicro: pay13, feeMicro: fee1 });
  for (const mem of Q) await flow.joinPayment(visit2(mem), p13.pid);
  let v13 = null;
  for (let r = 0; r < 16 && v13?.phase !== "published"; r++) for (const mem of QR) { ({ view: v13 } = await flow.continuePayment(visit2(mem), p13.pid)); if (v13?.phase === "published") break; }
  check("rebuilt: a payment from a rebuilt deposit is accepted by the node", v13?.phase === "published", `${v13?.phase} ${sends.at(-1)}`);
  t = await tip();
  mine(1, addressOf(new wasm.WasmWallet(NET)));
  await waitTip(t + 1);
  const got13 = await scanFor(rcp, t + 1, await tip());
  check("rebuilt: the recipient has it", got13.some((g) => g.handle.valueMicro === pay13));
} finally {
  server.close();
  server2?.close();
}
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
process.exit(fails ? 1 : 0);
