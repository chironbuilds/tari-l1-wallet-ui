import { build } from "esbuild";
import http from "node:http";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
// Checks the chain lookup a vault uses before a payment and after a refused send (rpcOutputOnChain):
// against the real Esmeralda node, and against nodes that do not give the node's answer, which must
// never read as "not mined". Run: node scripts/vault-chain-check.mjs (needs the network).
const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = fs.mkdtempSync(path.join(os.tmpdir(), "vault-chain-"));
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
await build({ entryPoints: { rpc: path.join(repo, "src/lib/rpc.ts") }, outdir: out, bundle: true, format: "esm", platform: "node", logLevel: "error" });
const R = await import(pathToFileURL(path.join(out, "rpc.js")).href);
let fails = 0;
const check = (n, ok, d = "") => { if (!ok) fails++; console.log(`${ok ? "PASS" : "FAIL"}: ${n}${d ? ` (${d})` : ""}`); };
const res = async (fn) => { try { return { v: await fn() }; } catch (e) { return { e: String(e.message ?? e) }; } };

// The real Esmeralda node.
R.setRpcBase("https://rpc.esmeralda.tari.com");
const mined = "09e6d6c1fe6ebc7346d5e9320ff1852f5be11f22f013a89a5ccd4073e6e2e71d"; // an output of block 1127019
const spentOut = "7d950366768 3f84d892398513d02eace8e0bb17c70a85625114e3496607efae6".replace(/ /g, "");
let r = await res(() => R.rpcOutputOnChain(mined));
check("live node: a mined output is on chain", r.v === true, JSON.stringify(r));
r = await res(() => R.rpcOutputOnChain(spentOut));
check("live node: a mined and since spent output is still on chain", r.v === true, JSON.stringify(r));
r = await res(() => R.rpcOutputOnChain("00".repeat(32)));
check("live node: an output never mined is not", r.v === false, JSON.stringify(r));
r = await res(() => R.rpcOutputOnChain("zz"));
check("a malformed hash is refused before asking", !!r.e, JSON.stringify(r));

// Fake nodes that do not give the node's answer.
const modes = {
  bare404: (q, s) => { s.writeHead(404); s.end(); },
  html404: (q, s) => { s.writeHead(404, { "content-type": "text/html" }); s.end("<html>Not Found</html>"); },
  otherJson404: (q, s) => { s.writeHead(404, { "content-type": "application/json" }); s.end('{"error":"no such route"}'); },
  junk200: (q, s) => { s.writeHead(200); s.end("ok"); },
  empty200: (q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end("{}"); },
  err500: (q, s) => { s.writeHead(500); s.end("boom"); },
  real404: (q, s) => { s.writeHead(404, { "content-type": "application/json" }); s.end('{"error":"Output not found"}'); },
  real200: (q, s) => { s.writeHead(200, { "content-type": "application/json" }); s.end('{"commitment":"ab"}'); },
};
let mode = "bare404";
const srv = http.createServer((q, s) => modes[mode](q, s)).listen(0);
await new Promise((x) => srv.once("listening", x));
R.setRpcBase(`http://127.0.0.1:${srv.address().port}`);
for (const m of ["bare404", "html404", "otherJson404", "junk200", "empty200", "err500"]) {
  mode = m;
  r = await res(() => R.rpcOutputOnChain(mined));
  check(`fake node ${m}: no answer (an error), never "not mined" or "mined"`, !!r.e && r.v === undefined, JSON.stringify(r));
}
mode = "real404"; r = await res(() => R.rpcOutputOnChain(mined)); check("fake node with the node's not-found answer: not mined", r.v === false);
mode = "real200"; r = await res(() => R.rpcOutputOnChain(mined)); check("fake node with an output: mined", r.v === true);
srv.close();
R.setRpcBase("http://127.0.0.1:1");
r = await res(() => R.rpcOutputOnChain(mined));
check("unreachable node: an error", !!r.e, JSON.stringify(r).slice(0, 80));
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
fs.rmSync(out, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
