// A member's recovery kit for one vault: everything needed to carry on without the vault's mailbox (an Ootle
// board that can no longer be reached, or a relay that lost the vault). It holds the vault key, the vault's
// description, the setup as this wallet checked it when the vault became ready, and the deposit records that
// were unspent the last time this wallet looked. It is kept in this browser sealed under a seed-derived key,
// refreshed while the vault is open, and copied into the backup file.
//
// The setup is the member's own: it was checked (every member's key against their address, every proof of
// possession) before this wallet used it, and it is checked again by the wasm signer whenever it is bound.
// So a moved vault does not need every member back to rebuild it, which a threshold vault could not
// promise.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { bytesToB64u, hexToBytes, importSecretKey, open, seal } from "./crypto";
import type { Deposit, MemberInfo } from "./flow";

type Wallet = InstanceType<typeof Wasm.WasmWallet>;

const PREFIX = "tari-l1-wallet/vault-kit/";
const KIND = "outruna-vault-kit-v1";

export interface KnownSetup {
  record: string;
  members: MemberInfo[];
}

export interface RecoveryKit {
  sealingKey: string;
  addresses: string[];
  audit: boolean;
  threshold: boolean;
  setup: KnownSetup | null;
  deposits: Deposit[];
}

const HEX64 = /^[0-9a-f]{64}$/;
const DEPOSIT_ID = /^(?:chg-)?[0-9a-f]{8,64}$/;

/** Checks a deposit record's shape (the same rules as a backup's). */
export function validDeposit(d: unknown): d is Deposit {
  const x = d as Deposit;
  return !!x && typeof x.id === "string" && DEPOSIT_ID.test(x.id) && typeof x.outputJson === "string" && x.outputJson.length < 64 * 1024 &&
    typeof x.inputMaskHex === "string" && HEX64.test(x.inputMaskHex) && typeof x.valueMicro === "string" && /^\d{1,20}$/.test(x.valueMicro) &&
    Number.isFinite(x.fundedAt);
}

/** Checks a known setup's shape. Its content is checked by the signer when it is bound. */
export function validSetup(s: unknown, n: number): s is KnownSetup {
  const x = s as KnownSetup;
  if (!x || typeof x.record !== "string" || x.record.length > 256 * 1024 || !Array.isArray(x.members) || x.members.length !== n) return false;
  const slots = new Set<number>();
  for (const m of x.members) {
    if (!m || typeof m.publicKeyHex !== "string" || !HEX64.test(m.publicKeyHex) || !Number.isInteger(m.slot) || m.slot < 0 || m.slot >= n || slots.has(m.slot)) return false;
    if (typeof m.label !== "string" || m.label.length > 40 || typeof m.fingerprint !== "string" || m.fingerprint.length > 64) return false;
    slots.add(m.slot);
  }
  try {
    const record = JSON.parse(x.record) as { members?: { publicKeyHex: string }[] };
    // The member list must be the record's own, in the record's order.
    return Array.isArray(record.members) && record.members.length === n && record.members.every((r, i) => r?.publicKeyHex === x.members[i].publicKeyHex);
  } catch {
    return false;
  }
}

/** Union of deposit lists by id; later lists do not replace a record already present. */
export function mergeDeposits(...lists: Deposit[][]): Deposit[] {
  const out = new Map<string, Deposit>();
  for (const list of lists) for (const d of list) if (validDeposit(d) && !out.has(d.id)) out.set(d.id, d);
  return [...out.values()];
}

async function keyFor(wallet: Wallet): Promise<CryptoKey> {
  return importSecretKey(bytesToB64u(hexToBytes(wallet.vaultBackupKey(0))));
}

export async function saveKit(wallet: Wallet, vid: string, kit: RecoveryKit): Promise<void> {
  localStorage.setItem(PREFIX + vid, await seal(await keyFor(wallet), `${KIND}|${vid}`, kit));
}

/** The stored kit, or null if none (or it does not open with this wallet, or is malformed). */
export async function loadKit(wallet: Wallet, vid: string): Promise<RecoveryKit | null> {
  try {
    const raw = localStorage.getItem(PREFIX + vid);
    if (!raw) return null;
    const kit = await open<RecoveryKit>(await keyFor(wallet), `${KIND}|${vid}`, raw);
    const n = Array.isArray(kit.addresses) ? kit.addresses.length : 0;
    if (typeof kit.sealingKey !== "string" || n < 2 || (kit.setup !== null && !validSetup(kit.setup, n)) || !Array.isArray(kit.deposits)) return null;
    return { ...kit, deposits: kit.deposits.filter(validDeposit) };
  } catch {
    return null;
  }
}

/** Updates part of the kit, creating it once the vault key and description are known. */
export async function updateKit(wallet: Wallet, vid: string, base: Omit<RecoveryKit, "setup" | "deposits">, patch: Partial<RecoveryKit>): Promise<void> {
  const current = await loadKit(wallet, vid);
  const next: RecoveryKit = { ...base, setup: current?.setup ?? null, deposits: current?.deposits ?? [], ...patch };
  if (current && JSON.stringify(current) === JSON.stringify(next)) return;
  await saveKit(wallet, vid, next);
}

export function removeKit(vid: string): void {
  localStorage.removeItem(PREFIX + vid);
}
