// Returns leftover Esmeralda tTARI from throwaway test accounts to one address.
//   node scripts/sweep-ootle-seeds.mjs <to otl_esm address> <seeds files...>         report only
//   node scripts/sweep-ootle-seeds.mjs <to otl_esm address> <seeds files...> go      send
// A seeds file is {"seeds": ["<hex>", ...]} or {"members": [{"ootle": "<hex>"}, ...]}.
// Each account sends its balance less the fee cap it pays from (the fee is drawn from the same account,
// so sending everything fails with "insufficient funds").
import fs from "node:fs";
import { OotleAccount, configureOotleStorage, fromHex, inMemoryAdapter } from "@chironbuilder/ootle-sdk";
import { TARI_RESOURCE_ADDRESS } from "@tari-project/ootle";

configureOotleStorage(inMemoryAdapter());
const args = process.argv.slice(2);
const go = args[args.length - 1] === "go";
const [to, ...files] = go ? args.slice(0, -1) : args;
if (!/^otl_esm_/.test(to ?? "") || files.length === 0) throw new Error("usage: <to otl_esm address> <seeds files...> [go]");
const MAX_FEE = 20_000n; // 0.02 tTARI cap; a plain send costs about 0.01
const MARGIN = 10_000n; // the reported balance can lag the vault by a recent fee
const MIN = 30_000n; // below this a sweep costs more than it returns

const seeds = files.flatMap((f) => {
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  return [...(j.seeds ?? []), ...(j.members ?? []).map((m) => m.ootle)].filter(Boolean);
});
let total = 0n;
for (const s of seeds) {
  const a = OotleAccount.fromSeed(fromHex(s), 0, "esmeralda");
  let bal = 0n;
  try {
    const b = (await a.getBalances()).find((x) => x.resourceAddress === TARI_RESOURCE_ADDRESS);
    bal = BigInt(b?.balance ?? b?.amount ?? 0);
  } catch (e) {
    console.log(s.slice(0, 6), "balance error:", e.message);
    continue;
  }
  const send = bal - MAX_FEE - MARGIN;
  console.log(s.slice(0, 6), "balance", Number(bal) / 1e6, send >= MIN ? `-> send ${Number(send) / 1e6}` : "(too small, skipped)");
  if (!go || send < MIN) continue;
  try {
    await a.send(to, TARI_RESOURCE_ADDRESS, send, MAX_FEE);
    total += send;
    console.log("   sent");
  } catch (e) {
    console.log("   failed:", String(e.message).split("(Transaction")[0].trim(), (/Required: \d+, Available: \d+/.exec(e.message) ?? [""])[0]);
  }
}
console.log(go ? `returned ${Number(total) / 1e6} tTARI` : "report only; add 'go' to send");
process.exit(0);
