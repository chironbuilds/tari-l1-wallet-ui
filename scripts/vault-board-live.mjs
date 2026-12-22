// Live test of the VaultBoard contract and the wallet's board client on Ootle Esmeralda. Spends testnet TARI from
// the publisher account: it creates a board, funds two throwaway member accounts, binds them, and writes and reads
// entries with the real client code (ootleChain.ts + ootleBoard.ts), including the refusals.
//
//   WASM_NODE_PKG=<nodejs-target tari-l1-wasm pkg> node scripts/vault-board-live.mjs <publisher.json>
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { OotleAccount, configureOotleStorage, fromHex, inMemoryAdapter, indexerUrlFor, toOotleNetwork } from "@chironbuilder/ootle-sdk";
import { TARI_RESOURCE_ADDRESS } from "@tari-project/ootle";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-live-"));
await build({
  entryPoints: { chain: path.join(here, "../src/lib/vault/ootleChain.ts"), board: path.join(here, "../src/lib/vault/ootleBoard.ts"), membership: path.join(here, "../src/lib/vault/membership.ts"), crypto: path.join(here, "../src/lib/vault/crypto.ts") },
  outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error", external: ["@chironbuilder/tari-l1-wasm", "@chironbuilder/ootle-sdk"],
});
const imp = (n) => import(pathToFileURL(path.join(out, `${n}.js`)).href);
const CH = await imp("chain"), OB = await imp("board"), M = await imp("membership"), C = await imp("crypto");
const wasm = createRequire(import.meta.url)(path.resolve(process.env.WASM_NODE_PKG));

configureOotleStorage(inMemoryAdapter());
const NET = "esmeralda";
const indexer = indexerUrlFor(toOotleNetwork(NET));
const template = CH.VAULT_BOARD_TEMPLATE[NET];
const { entropy } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const payer = OotleAccount.fromSeed(fromHex(entropy), 0, NET);
let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}: ${name}${extra ? ` (${extra})` : ""}`); if (!ok) failed++; };
const refused = async (f, text) => { try { await f(); return "accepted"; } catch (e) { const m = String(e?.message ?? e); return !text || m.includes(text) ? true : m.slice(0, 300); } };
const tari = async (a) => (await a.getBalances()).find((b) => b.resourceAddress === TARI_RESOURCE_ADDRESS)?.amount ?? 0n;
const t0 = Date.now();
const lap = (what) => console.log(`    ${what}: ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// Three L1 members (throwaway Esmeralda wallets) and two Ootle accounts for members 0 and 1.
const l1 = Array.from({ length: 3 }, () => new wasm.WasmWallet("esmeralda"));
const addresses = l1.map((w) => w.getAddress().toBase58());
const members = addresses.map((a) => M.spendKeyOf(wasm, a));
const ootle = [0, 1].map(() => OotleAccount.fromSeed(randomBytes(16), 0, NET));
const startBalance = await tari(payer);
console.log("payer tTARI", Number(startBalance) / 1e6);
for (const o of ootle) await payer.send(await o.getWalletAddress(), TARI_RESOURCE_ADDRESS, 2_000_000n);
lap("funded two member accounts");

// Create the board (the payer is not a member: anyone may create one).
const vid = C.randomHex(32);
const meta = JSON.stringify({ kind: "outruna-vault-board-v1", m: 2, n: 3, network: NET, addresses, audit: false, threshold: false });
const board = await CH.createBoard(payer, indexer, template, { vaultId: vid, meta, network: CH.L1_NETWORK_BYTE[NET], members });
lap("created board " + board);
const st0 = await CH.readBoard(indexer, board, template);
check("the board is read back from the indexer and recognised as our template's", st0.vaultId === vid && st0.meta === meta && st0.count === 0 && st0.network === 0x26);
check("the board lists exactly the members' address keys", JSON.stringify(st0.members) === JSON.stringify(members));
check("a component from another template is refused", (await refused(async () => CH.readBoard(indexer, await payer.getComponentAddress(), template))) === true);

const cfg = (slot, wallet) => [vid, null, {
  meta: { m: 2, n: 3, network: NET, addresses, claimed: [] }, memberKeys: members, network: CH.L1_NETWORK_BYTE[NET], slot,
  verify: (a, p, msg, nonce, sig) => wasm.verifyVaultMember(a, p, msg, nonce, sig),
  sign: wallet ? (message) => M.sign(wallet, "bind", message) : null,
}];
const chains = await Promise.all(ootle.map((o) => CH.ootleBoardChain(o, indexer, board, template)));
const relays = chains.map((ch, i) => new OB.OotleVaultRelay(ch, ...cfg(i, l1[i])));
const key = await C.importSecretKey(C.newSecretKey());
relays.forEach((r) => r.setKey(key));

// Refusals before binding, made directly against the contract.
check("an unbound key cannot write", (await refused(() => chains[0].put("deposit/x", "v"), "not a bound member")) === true);
const forged = M.sign(l1[1], "bind", OB.ootleBindMessage(board.slice(10), 0, 0, chains[0].writer));
check("member 1's L1 signature cannot bind member 0's place", (await refused(() => chains[0].bind(0, 0, forged.nonceHex, forged.signatureHex), "invalid binding signature")) === true);
lap("refusals before binding");

// Members bind (this also confirms the contract checks the wallet's real L1 signatures with the right network byte).
await relays[0].bindSlot((m) => M.sign(l1[0], "bind", m));
await relays[1].bindSlot((m) => M.sign(l1[1], "bind", m));
const st1 = await CH.readBoard(indexer, board, template);
check("both members are bound with the wallet's real L1 signatures", st1.bindings[0]?.key === chains[0].writer && st1.bindings[1]?.key === chains[1].writer && st1.bindings[2] === null);
const copy = st1.bindings[0];
check("a copied binding signature cannot bind another key", (await refused(() => chains[1].bind(0, 1, copy.nonceHex, copy.signatureHex))) !== "accepted");
lap("bound");

// Writes and reads through the client.
check("member 0 writes its own slot", (await relays[0].put("dkg/slot0/r1", "", { hello: "from 0" })) === true);
check("member 1 writes a shared key", (await relays[1].put("sweep/s1/proposal", "", { p: 1 })) === true);
check("the contract refuses member 1 writing member 0's slot", (await refused(() => relays[1].put("dkg/slot0/to1", "", { x: 1 }), "another member")) === true);
const reader = new OB.OotleVaultRelay(await CH.ootleBoardChain(payer, indexer, board, template), ...cfg(2, null));
const got = await reader.items("", key);
check("a reader sees both entries, decrypted", JSON.stringify(got["dkg/slot0/r1"]) === JSON.stringify({ hello: "from 0" }) && JSON.stringify(got["sweep/s1/proposal"]) === JSON.stringify({ p: 1 }), JSON.stringify(got));
const big = "x".repeat(40 * 1024);
check("a 40 KiB value is written and read back", (await relays[0].putRaw("big/one", "", big)) === true && (await reader.getRawItem("big/one")) === big);
check("writing the same key again with other bytes is refused by the client, nothing written", (await relays[0].putRaw("big/one", "", "different")) === false && (await CH.readBoard(indexer, board, template)).count === 3);
lap("writes and reads");

// Member 0 moves to a new Ootle key: funded, generation 1, the old key refused.
const fresh = OotleAccount.fromSeed(randomBytes(16), 0, NET);
await payer.send(await fresh.getWalletAddress(), TARI_RESOURCE_ADDRESS, 1_000_000n);
const moved = new OB.OotleVaultRelay(await CH.ootleBoardChain(fresh, indexer, board, template), ...cfg(0, l1[0]));
moved.setKey(key);
await moved.bindSlot((m) => M.sign(l1[0], "bind", m));
const st2 = await CH.readBoard(indexer, board, template);
check("member 0 moved to a new key (generation 1)", st2.bindings[0]?.generation === 1 && st2.bindings[0]?.key !== chains[0].writer);
check("the old key can no longer write", (await refused(() => chains[0].put("after/move", "v"), "not a bound member")) === true);
check("entries made with the old key are still read", JSON.stringify((await reader.items("dkg/", key))["dkg/slot0/r1"]) === JSON.stringify({ hello: "from 0" }));
lap("moved key");

const spent = startBalance - (await tari(payer));
console.log(`payer spent ${Number(spent) / 1e6} tTARI (5 to member accounts, the rest fees); member 1 has ${Number(await tari(ootle[1])) / 1e6} left of 2`);
console.log("board", board, "vault id", vid);
console.log(failed ? `${failed} FAILED` : "ALL PASSED");
process.exit(failed ? 1 : 0);
