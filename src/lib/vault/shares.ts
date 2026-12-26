// A threshold vault's secret share (docs section 18). Unlike a multisig key it is random, not derived,
// so it cannot be recomputed from the seed. It is kept in this browser sealed under a key derived
// from the wallet seed, and the backup file carries a copy. Lose both and the member is gone from
// the vault; the other members are unaffected, but if fewer than m remain, the funds are too.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { bytesToB64u, hexToBytes, importSecretKey, open, seal } from "./crypto";
import type { Deposit } from "./flow";

type Wallet = InstanceType<typeof Wasm.WasmWallet>;

const PREFIX = "tari-l1-wallet/vault-share/";
const KIND = "outruna-vault-share-v1";

interface Stored { index: number; sealed: string }

async function keyFor(wallet: Wallet, index: number): Promise<CryptoKey> {
  return importSecretKey(bytesToB64u(hexToBytes(wallet.vaultBackupKey(index))));
}

export async function saveShare(wallet: Wallet, index: number, vid: string, shareHex: string): Promise<void> {
  if (!/^[0-9a-f]{64}$/.test(shareHex)) throw new Error("invalid share");
  const sealed = await seal(await keyFor(wallet, index), `${KIND}|${vid}|${index}`, { shareHex });
  localStorage.setItem(PREFIX + vid, JSON.stringify({ index, sealed } satisfies Stored));
}

/** The stored share, or null if none (or it does not open with this wallet). */
export async function loadShare(wallet: Wallet, vid: string): Promise<string | null> {
  try {
    const raw = localStorage.getItem(PREFIX + vid);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Stored;
    if (!Number.isInteger(stored.index) || typeof stored.sealed !== "string") return null;
    const opened = await open<{ shareHex: string }>(await keyFor(wallet, stored.index), `${KIND}|${vid}|${stored.index}`, stored.sealed);
    return /^[0-9a-f]{64}$/.test(opened.shareHex) ? opened.shareHex : null;
  } catch {
    return null;
  }
}

export function removeShare(vid: string): void {
  localStorage.removeItem(PREFIX + vid);
}

// Key generation in progress. Its secrets are as sensitive as the finished share, so they are kept the same
// way (sealed under a seed-derived key), and removed when the key is finished. This is what lets a page be
// reloaded in the middle of key setup without losing the vault.
const DKG_PREFIX = "tari-l1-wallet/vault-dkg/";

export async function saveDkgState(wallet: Wallet, vid: string, stateJson: string): Promise<void> {
  const sealed = await seal(await keyFor(wallet, 0), `${KIND}-dkg|${vid}`, { stateJson });
  localStorage.setItem(DKG_PREFIX + vid, sealed);
}

export async function loadDkgState(wallet: Wallet, vid: string): Promise<string | null> {
  try {
    const raw = localStorage.getItem(DKG_PREFIX + vid);
    if (!raw) return null;
    const opened = await open<{ stateJson: string }>(await keyFor(wallet, 0), `${KIND}-dkg|${vid}`, raw);
    return typeof opened.stateJson === "string" ? opened.stateJson : null;
  } catch {
    return null;
  }
}

export function removeDkgState(vid: string): void {
  localStorage.removeItem(DKG_PREFIX + vid);
}

// A payment's signing progress for this member (flow.ts `RoundStore`). It holds one-time signing secrets until
// the member has signed, so it is sealed the same way, never goes into a backup, and is removed when the
// payment is sent or cancelled.
const ROUND_PREFIX = "tari-l1-wallet/vault-round/";

export function roundStore(wallet: Wallet, vid: string, slot: number) {
  const name = (sid: string) => `${ROUND_PREFIX}${vid}/${slot}/${sid}`;
  const aad = (sid: string) => `${KIND}-round|${vid}|${slot}|${sid}`;
  return {
    async load(sid: string): Promise<{ round: string; partial?: string; gates?: string } | null> {
      try {
        const raw = localStorage.getItem(name(sid));
        if (!raw) return null;
        const opened = await open<{ round: string; partial?: string; gates?: string }>(await keyFor(wallet, 0), aad(sid), raw);
        if (typeof opened.round !== "string" || (opened.partial !== undefined && typeof opened.partial !== "string") || (opened.gates !== undefined && typeof opened.gates !== "string")) return null;
        return opened;
      } catch {
        return null;
      }
    },
    async save(sid: string, record: { round: string; partial?: string; gates?: string }): Promise<void> {
      localStorage.setItem(name(sid), await seal(await keyFor(wallet, 0), aad(sid), record));
    },
    async remove(sid: string): Promise<void> {
      localStorage.removeItem(name(sid));
    },
  };
}

// Funding sent to a vault whose deposit record is not on the mailbox yet (flow.ts `FundingStore`). The record holds
// the only copy of the deposit's mask, so it is saved here, sealed the same way, before the money is sent.
const FUNDING_PREFIX = "tari-l1-wallet/vault-funding/";

export function fundingStore(wallet: Wallet, vid: string) {
  const prefix = `${FUNDING_PREFIX}${vid}/`;
  const aad = (id: string) => `${KIND}-funding|${vid}|${id}`;
  return {
    async list(): Promise<Deposit[]> {
      const names = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).filter((k): k is string => !!k?.startsWith(prefix));
      if (names.length === 0) return [];
      const key = await keyFor(wallet, 0);
      const out: Deposit[] = [];
      for (const name of names) {
        try {
          out.push(await open<Deposit>(key, aad(name.slice(prefix.length)), localStorage.getItem(name) ?? ""));
        } catch {
          /* another wallet's, or damaged: left alone */
        }
      }
      return out;
    },
    async save(d: Deposit): Promise<void> {
      localStorage.setItem(prefix + d.id, await seal(await keyFor(wallet, 0), aad(d.id), d));
    },
    async remove(id: string): Promise<void> {
      localStorage.removeItem(prefix + id);
    },
  };
}

/**
 * Deposits this browser found already spent (see VaultCtx.spent). Not secret: a list of deposit ids,
 * per vault. Losing it only means the next send attempt finds out again.
 */
export function spentStore(vid: string): { has: (id: string) => boolean; add: (id: string) => void } {
  return idList(`tari-l1-wallet/vault-spent/${vid}`);
}

/**
 * Payments this browser itself knows were sent: its own send was accepted, or it saw an output of the final
 * transaction on chain. Only these count as sent here: any member can write a record saying the network accepted a
 * payment (see VaultCtx.confirmed).
 */
export function sentStore(vid: string): { has: (id: string) => boolean; add: (id: string) => void } {
  return idList(`tari-l1-wallet/vault-sent/${vid}`);
}

function idList(key: string): { has: (id: string) => boolean; add: (id: string) => void } {
  const read = (): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  return {
    has: (id) => read().includes(id),
    add: (id) => {
      const list = read();
      if (!list.includes(id)) localStorage.setItem(key, JSON.stringify([...list, id].slice(-500)));
    },
  };
}
