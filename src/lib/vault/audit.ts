// Audit ledger: what the holder of a vault's audit secret can read from the chain.
//
// Incoming: every output built for the audit key that sits under the vault's script (deposits).
// Outgoing: a spend of one of those outputs. The chain scan reports spends only as the hash of the
// consumed output, grouped by block, not by transaction, so the amount that left the vault is the
// value spent minus what came back as change in the same block. That figure is the payment plus the
// network fee. It does not say who was paid: the recipient output is encrypted to the recipient.
//
// Limits (see docs/vault-design.md, section 15):
//   * Only outputs built for the audit key can be read. A deposit from a funder that did not use the
//     audit builder is invisible, so the total can be lower than the true balance.
//   * A deposit mined in the same block as a spend of the vault is counted as change.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import type { ScanBlock, ScanOutput } from "../scanner";

type WasmModule = typeof Wasm;

export interface AuditEntry {
  height: number;
  timestamp?: number;
  kind: "in" | "out";
  valueMicro: bigint;
  /** "payment and fee" for an outgoing entry, "deposit" for an incoming one. */
  note: string;
  /** False when the vault script was not compared (the full output could not be fetched). */
  verified: boolean;
}

export interface AuditLedger {
  entries: AuditEntry[];
  /** Readable vault outputs that have not been spent. */
  balanceMicro: bigint;
  unspentCount: number;
  /** The readable vault outputs not spent in the blocks read: hash, amount, height mined. */
  unspent: { hash: string; valueMicro: bigint; height: number }[];
  /** Of `AuditDeps.watch`, the outputs seen spent in the blocks read. */
  spentWatched: string[];
}

export interface AuditDeps {
  /** The amount of an output if it was built for the audit key. Cheap; reads only the scan fields. */
  probe: (o: ScanOutput) => bigint | null;
  /** The full outputs of one block by commitment, to compare the vault script. Optional. */
  fetchFull?: (height: number, commitments: string[], hashes: Map<string, string>) => Promise<Map<string, ScanOutput>>;
  /** Hex of the vault's script, to compare with a full output. */
  scriptHex: string;
  /** Output hashes to report if a block spends them (the vault's deposit records), readable by the audit key or not. */
  watch?: Set<string>;
}

export function wasmAuditDeps(wasm: WasmModule, record: string, secretHex: string, fetchFull?: AuditDeps["fetchFull"]): AuditDeps {
  return {
    probe: (o) => {
      try {
        const v = wasm.vaultAuditProbe(secretHex, o.commitment_hex, o.encrypted_data_hex, o.sender_offset_pub_hex);
        return v === "null" ? null : BigInt(v);
      } catch {
        return null;
      }
    },
    fetchFull,
    scriptHex: wasm.vaultScriptHex(record).toLowerCase(),
  };
}

/** Builds the ledger from blocks in ascending height order. Pure apart from `deps.fetchFull`. */
export async function buildLedger(blocks: ScanBlock[], deps: AuditDeps, into?: LedgerState): Promise<LedgerState> {
  const state: LedgerState = into ?? { known: new Map(), entries: [], spentWatched: new Set() };
  for (const block of [...blocks].sort((a, b) => a.height - b.height)) {
    const hits = block.outputs
      .map((o) => ({ o, value: deps.probe(o) }))
      .filter((x): x is { o: ScanOutput; value: bigint } => x.value !== null);
    // Which of the candidates really sit under the vault script. Anyone can send the auditor an
    // output encrypted to the audit key; only the vault's script makes it the vault's money.
    let full = new Map<string, ScanOutput>();
    if (hits.length > 0 && deps.fetchFull) {
      try {
        full = await deps.fetchFull(
          block.height,
          hits.map((h) => h.o.commitment_hex),
          new Map(hits.map((h) => [h.o.commitment_hex, h.o.hash_hex])),
        );
      } catch {
        full = new Map();
      }
    }
    const found: { hash: string; value: bigint; verified: boolean }[] = [];
    for (const { o, value } of hits) {
      const f = full.get(o.commitment_hex);
      if (f && f.script_hex.toLowerCase() !== deps.scriptHex) continue; // not under the vault script
      if (!o.hash_hex) continue;
      found.push({ hash: o.hash_hex, value, verified: !!f });
    }
    // Spends of known vault outputs in this block.
    let spent = 0n;
    for (const h of block.inputHashes ?? []) {
      if (deps.watch?.has(h)) state.spentWatched.add(h);
      const k = state.known.get(h);
      if (k && !k.spent) {
        k.spent = true;
        spent += k.value;
      }
    }
    let change = 0n;
    for (const f of found) {
      state.known.set(f.hash, { value: f.value, spent: false, height: block.height });
      if (spent > 0n) change += f.value;
      else state.entries.push({ height: block.height, timestamp: block.timestamp, kind: "in", valueMicro: f.value, note: "deposit", verified: f.verified });
    }
    if (spent > 0n) {
      const left = spent > change ? spent - change : 0n;
      state.entries.push({ height: block.height, timestamp: block.timestamp, kind: "out", valueMicro: left, note: "payment and fee (change stays in the vault)", verified: found.every((f) => f.verified) });
    }
  }
  return state;
}

export interface LedgerState {
  known: Map<string, { value: bigint; spent: boolean; height: number }>;
  entries: AuditEntry[];
  spentWatched: Set<string>;
}

export function summarize(state: LedgerState): AuditLedger {
  let balance = 0n;
  const unspent: AuditLedger["unspent"] = [];
  for (const [hash, k] of state.known) {
    if (!k.spent) {
      balance += k.value;
      unspent.push({ hash, valueMicro: k.value, height: k.height });
    }
  }
  return { entries: state.entries, balanceMicro: balance, unspentCount: unspent.length, unspent, spentWatched: [...state.spentWatched] };
}

/** Scans [from, to] in windows and returns the ledger. `scan` is `rpcBlockBatch` in the app. */
export async function auditScan(
  scan: (from: number, to: number) => Promise<ScanBlock[]>,
  deps: AuditDeps,
  from: number,
  to: number,
  onProgress?: (height: number) => void,
  shouldStop?: () => boolean,
  window = 200,
): Promise<AuditLedger> {
  let state: LedgerState | undefined;
  for (let h = from; h <= to; h += window) {
    if (shouldStop?.()) break;
    const hi = Math.min(to, h + window - 1);
    state = await buildLedger(await scan(h, hi), deps, state);
    onProgress?.(hi);
  }
  return summarize(state ?? { known: new Map(), entries: [], spentWatched: new Set() });
}
