// Publishes the VaultBoard template (contracts/vault-board) to Ootle Esmeralda. Spends testnet TARI, so it only
// reports the publisher account and its balance unless "go" is passed.
//
//   node scripts/publish-vault-board.mjs <publisher.json> <vault_board.wasm>        # report only
//   node scripts/publish-vault-board.mjs <publisher.json> <vault_board.wasm> go     # publish
//
// publisher.json holds {"entropy": "<hex>"}: the publishing account's seed. Run from the repo root (for node_modules).
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { OotleAccount, configureOotleStorage, fromHex, inMemoryAdapter } from "@chironbuilder/ootle-sdk";
import { Network, TransactionBuilder, defaultIndexerUrl, getVaultIdsForAccount, resolveMaxEpoch, sendTransaction, decodeExecuteResult, decodeSubstateValue } from "@tari-project/ootle";
import { IndexerProvider } from "@tari-project/ootle-indexer";

const [publisherPath, wasmPath, go] = process.argv.slice(2);
const { entropy } = JSON.parse(readFileSync(publisherPath, "utf8"));
const network = Network.Esmeralda;
configureOotleStorage(inMemoryAdapter());
const account = OotleAccount.fromSeed(fromHex(entropy), 0, "esmeralda");
const address = await account.getComponentAddress();
const wasm = readFileSync(wasmPath);
console.log("network   Esmeralda (testnet)");
console.log("account  ", address);
console.log("send to   ", await account.getWalletAddress());
console.log("template ", wasmPath, `${(wasm.length / 1024).toFixed(0)} KB`, "sha256", createHash("sha256").update(wasm).digest("hex"));
try {
  for (const b of await account.getBalances()) console.log("balance  ", b.symbol ?? b.resourceAddress, b.amount.toString(), "(divisibility", b.divisibility + ")");
} catch (e) {
  console.log("balance   could not be read:", e.message);
}
if (go !== "go") {
  console.log('\nNothing was sent. Add "go" to publish.');
  process.exit(0);
}
const provider = await IndexerProvider.connect({ url: defaultIndexerUrl(network), network });
const vaults = await getVaultIdsForAccount(provider, address);
const maxEpoch = await resolveMaxEpoch(provider);
const b = TransactionBuilder.new(network, maxEpoch).publishTemplate(wasm.toString("base64")).feeTransactionPayFromComponent(address, 10_000_000n);
b.addInput({ substate_id: address, version: null });
for (const v of vaults) b.addInput({ substate_id: v, version: null });
const res = await sendTransaction(provider, account.signer, b.buildUnsignedTransaction(), { timeoutMs: 240_000 });
const fin = res?.result?.Finalized;
const exec = typeof fin?.execution_result === "string" ? decodeExecuteResult(fin.execution_result) : fin?.execution_result;
const accept = exec?.finalize?.result?.Accept;
const show = (x) => JSON.stringify(x, (_, v) => (typeof v === "bigint" ? v.toString() : v));
if (!accept) {
  console.log("REJECTED", show(exec?.finalize?.result ?? res?.result).slice(-800));
  process.exit(1);
}
for (const [id] of accept.up_substates ?? []) if (String(id).startsWith("template_")) console.log("TEMPLATE", String(id));
console.log("tx", res?.transaction_id ?? "", "fee", show(exec?.finalize?.fee_receipt ?? null).slice(0, 300));
void decodeSubstateValue;
process.exit(0);
