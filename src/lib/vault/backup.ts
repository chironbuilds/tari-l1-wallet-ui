// Vault backup: the data a member needs to come back to a vault if this browser and the relay are
// lost. It is encrypted with a key derived from the wallet seed, so the file is useless without the
// seed and needs nothing else to open. The file's name for itself (`id`) is derived from the seed
// too and links to neither the vault nor the address.
//
// What is NOT in it: the member's signing key (it is recomputed from the seed and the vault id).
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { b64uToBytes, bytesToB64u, hexToBytes, importSecretKey, open, seal } from "./crypto";
import type { Deposit, MemberInfo } from "./flow";
import { validSetup } from "./kit";

type Wallet = InstanceType<typeof Wasm.WasmWallet>;

export const BACKUP_KIND = "outruna-vault-backup-v1";

export interface BackupContent {
  vid: string;
  network: string;
  m: number;
  n: number;
  slot: number;
  label: string;
  me: string;
  createdAt: number;
  /** The vault's sealing key (base64url). Anyone holding it can read the vault's relay items. */
  sealingKey: string | null;
  /** The finished policy record, if the group was complete. */
  record: string | null;
  /** Deposit records: without a deposit's blinding factor it cannot be spent. */
  deposits: Deposit[];
  /** A threshold vault's secret share (hex). It cannot be recomputed from the seed, so this file is its only other copy. */
  share?: string;
  /** "ootle" when the vault's messages go through an Ootle board. */
  backend?: "ootle";
  /** The board's component address, for an Ootle vault. */
  board?: string;
  /** The member addresses in slot order and the audit flag: with `members`, enough to move the vault to a new
   *  mailbox from this file alone (move.ts). Absent in files made before that. */
  addresses?: string[];
  audit?: boolean;
  /** The checked setup's members (key, slot, name), in the order of `record`. */
  members?: MemberInfo[];
  /** For a vault that already moved to the relay: its id there, and the board it came from. */
  relayId?: string;
  movedFrom?: string;
}

interface BackupFile {
  kind: typeof BACKUP_KIND;
  index: number;
  id: string;
  sealed: string;
}

const MAX_INDEX = 1_000_000;

async function keyFor(wallet: Wallet, index: number): Promise<CryptoKey> {
  return importSecretKey(bytesToB64u(hexToBytes(wallet.vaultBackupKey(index))));
}

const aad = (index: number, id: string) => `${BACKUP_KIND}|${index}|${id}`;

export async function createBackup(wallet: Wallet, index: number, content: BackupContent): Promise<string> {
  if (!Number.isInteger(index) || index < 0 || index > MAX_INDEX) throw new Error("invalid backup number");
  const id = wallet.vaultBackupId(index);
  const file: BackupFile = { kind: BACKUP_KIND, index, id, sealed: await seal(await keyFor(wallet, index), aad(index, id), content) };
  return JSON.stringify(file);
}

/** Opens a backup with this wallet. Fails for another wallet, a damaged file or a changed file. */
export async function openBackup(wallet: Wallet, text: string): Promise<BackupContent> {
  let file: Partial<BackupFile>;
  try {
    file = JSON.parse(text) as Partial<BackupFile>;
  } catch {
    throw new Error("That is not a vault backup file.");
  }
  if (file.kind !== BACKUP_KIND || !Number.isInteger(file.index) || file.index! < 0 || file.index! > MAX_INDEX || typeof file.id !== "string" || typeof file.sealed !== "string") {
    throw new Error("That is not a vault backup file.");
  }
  if (file.id !== wallet.vaultBackupId(file.index!)) throw new Error("This backup belongs to a different wallet.");
  let content: BackupContent;
  try {
    content = await open<BackupContent>(await keyFor(wallet, file.index!), aad(file.index!, file.id), file.sealed);
  } catch {
    throw new Error("This backup could not be opened. The file is damaged or was changed.");
  }
  if (!/^[0-9a-f]{64}$/.test(content?.vid) || !Number.isInteger(content.slot) || !Number.isInteger(content.m) || !Number.isInteger(content.n)) {
    throw new Error("This backup is not valid.");
  }
  if (content.share !== undefined && !/^[0-9a-f]{64}$/.test(String(content.share))) throw new Error("This backup is not valid.");
  if (content.backend !== undefined && (content.backend !== "ootle" || !/^component_[0-9a-f]{64}$/.test(String(content.board)))) {
    throw new Error("This backup is not valid.");
  }
  if (content.sealingKey !== null && (typeof content.sealingKey !== "string" || b64uToBytes(content.sealingKey).length !== 32)) {
    throw new Error("This backup is not valid.");
  }
  // Deposit ids become record keys on restore (dep/<id>), so they must be exactly what the wallet makes:
  // random hex, or chg-<payment id> for change.
  const okDeposit = (d: Partial<Deposit> | null) =>
    !!d && typeof d.id === "string" && /^(?:chg-)?[0-9a-f]{8,64}$/.test(d.id) &&
    typeof d.outputJson === "string" && d.outputJson.length < 64 * 1024 &&
    typeof d.inputMaskHex === "string" && /^[0-9a-f]{64}$/.test(d.inputMaskHex) &&
    typeof d.valueMicro === "string" && /^\d{1,20}$/.test(d.valueMicro) && Number.isFinite(d.fundedAt);
  if (!Array.isArray(content.deposits) || content.deposits.length > 10_000 || !content.deposits.every(okDeposit)) {
    throw new Error("This backup is not valid.");
  }
  if (content.addresses !== undefined && (!Array.isArray(content.addresses) || content.addresses.length !== content.n || !content.addresses.every((a) => typeof a === "string" && /^[1-9A-HJ-NP-Za-km-z]{40,200}$/.test(a)))) {
    throw new Error("This backup is not valid.");
  }
  if (content.audit !== undefined && typeof content.audit !== "boolean") throw new Error("This backup is not valid.");
  if (content.members !== undefined && (content.record === null || !validSetup({ record: content.record, members: content.members }, content.n))) {
    throw new Error("This backup is not valid.");
  }
  if (content.relayId !== undefined && !/^[0-9a-f]{64}$/.test(String(content.relayId))) throw new Error("This backup is not valid.");
  if (content.movedFrom !== undefined && !/^component_[0-9a-f]{64}$/.test(String(content.movedFrom))) throw new Error("This backup is not valid.");
  return content;
}
