// Test helper: records a synthetic deposit on a LOCAL relay so the payment screens can be exercised
// without funds. Usage: node scripts/vault-seed-deposit.mjs <relayBase> <vid> <slot> <token> <vaultKey> <valueMicro>
// (WASM_NODE_PKG = nodejs-target wasm). The deposit is not on any chain; it only feeds the UI.
import { build } from "esbuild";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const [base, vid, slot, token, key, value] = process.argv.slice(2);
const here = path.dirname(fileURLToPath(import.meta.url));
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-seed-"));
await build({
  entryPoints: { flow: path.join(here, "../src/lib/vault/flow.ts"), relay: path.join(here, "../src/lib/vault/relay.ts"), crypto: path.join(here, "../src/lib/vault/crypto.ts") },
  outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error", external: ["@chironbuilder/tari-l1-wasm"],
});
const imp = (n) => import(pathToFileURL(path.join(out, `${n}.js`)).href);
const flow = await imp("flow");
const { VaultRelay } = await imp("relay");
const C = await imp("crypto");
const wasm = createRequire(import.meta.url)(path.resolve(process.env.WASM_NODE_PKG));
const relay = new VaultRelay(base, vid, await C.importSecretKey(key));
const meta = await relay.meta();
const setup = await flow.readSetup(wasm, relay, meta.m, meta.n, meta.network);
if (!setup.record) throw new Error("group is not complete");
const funder = new wasm.WasmWallet(meta.network);
const d = JSON.parse(funder.createVaultInput(setup.record, BigInt(value)));
const dep = await flow.postDeposit(relay, token, { outputJson: d.outputJson, inputMaskHex: d.inputMaskHex, valueMicro: String(value), fundedAt: Date.now() });
console.log("deposit", dep.id);
fs.rmSync(out, { recursive: true, force: true });
