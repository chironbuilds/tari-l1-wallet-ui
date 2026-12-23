// Moving a vault off its Ootle board to the relay, for when the board cannot be used (Ootle down, a network
// reset, an indexer gone). Nothing about the vault changes: not its id, not a key, not the outputs on L1.
// Only the mailbox the members talk through does.
//
// Every member moves on their own, with no new link: the relay keeps an adopted vault under a hash of the
// vault's whole description (relay.ts, adoptRelayVault), so they all arrive at the same place, and nobody can
// hold that place with another member list. Each member brings what it already holds and checked:
//   * the vault key, from this browser's recovery kit, the backup file, or this browser's copy of the board;
//   * the setup (the policy record and who is in which place), from the same places;
//   * the deposit records that were unspent, from all three, merged.
// A member with none of these can still take part after the others have moved: they send it the vault key
// and their copy of the setup (runtime.ts, refreshMoved), which it checks.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { importSecretKey } from "./crypto";
import { readThresholdSetup } from "./dkg";
import { bindSigner, depositValid, deriveAudit, readBook, readSetup, unusedDeposits, type Deposit, type Setup, type VaultCtx } from "./flow";
import { mergeDeposits, loadKit, saveKit, validSetup, type KnownSetup, type RecoveryKit } from "./kit";
import { claimMySlot, fetchVaultKey, fetchVaultKeyCopies, sendVaultKeyCopies, spendKeyOf } from "./membership";
import { OotleVaultRelay, type BoardChain, type EntryCache } from "./ootleBoard";
import { VaultRelay, adoptRelayVault, type VaultMeta } from "./relay";
import type { BackupContent } from "./backup";
import { loadShare, saveShare } from "./shares";
import type { StoredVault } from "./storage";

type WasmModule = typeof Wasm;
type Wallet = InstanceType<WasmModule["WasmWallet"]>;

export interface MoveInput {
  wasm: WasmModule;
  stored: StoredVault;
  wallet: Wallet;
  /** The relay to move to. */
  base: string;
  /** The board, if it can still be read (live, or this browser's copy of it). Null if neither. */
  board: OotleVaultRelay | null;
  /** A backup file of this vault, opened. */
  backup?: BackupContent | null;
  onStep?: (text: string) => void;
}

export interface MoveResult {
  vault: StoredVault;
  /** Deposit records put on the relay. */
  deposits: number;
  /** Where the vault key, setup and deposits came from. */
  sources: string[];
}

/** A board client for this browser's copy of a board, when Ootle cannot be reached. Null if there is no copy. */
export async function offlineBoard(
  wasm: WasmModule,
  stored: StoredVault,
  description: { m: number; n: number; network: string; addresses: string[]; audit: boolean; threshold: boolean },
  networkByte: number,
  cache: EntryCache | undefined,
): Promise<OotleVaultRelay | null> {
  if (!stored.board || !cache) return null;
  const memberKeys = description.addresses.map((a) => spendKeyOf(wasm, a) ?? "");
  const unreachable: BoardChain = {
    writer: "",
    state: () => Promise.reject(new Error("Ootle cannot be reached.")),
    entry: () => Promise.reject(new Error("Ootle cannot be reached.")),
    put: () => Promise.reject(new Error("Ootle cannot be reached.")),
    bind: () => Promise.reject(new Error("Ootle cannot be reached.")),
  };
  const relay = new OotleVaultRelay(unreachable, stored.vid, null, {
    meta: { ...description, claimed: [] },
    memberKeys,
    network: networkByte,
    slot: stored.slot,
    verify: (a, p, msg, nonce, sig) => wasm.verifyVaultMember(a, p, msg, nonce, sig),
    sign: null,
    cache,
  });
  try {
    return (await relay.loadOffline(stored.board)) > 0 ? relay : null;
  } catch {
    return null;
  }
}

const auditKeyOf = (record: string): string | undefined => {
  try {
    return (JSON.parse(record) as { auditKeyHex?: string }).auditKeyHex ?? undefined;
  } catch {
    return undefined;
  }
};

/** Moves this member's side of the vault to the relay. Safe to run again; every step is idempotent. */
/** Merges deposit lists (earlier lists win on the same id), keeping only records this vault can spend. Each list
 *  is checked before merging, so a forged record cannot take a real deposit's id and push the real one out. */
export function mergeSpendable(wasm: WasmModule, record: string, ...lists: Deposit[][]): Deposit[] {
  return mergeDeposits(...lists.map((list) => list.filter((d) => depositValid(wasm, record, d))));
}

export async function moveVaultToRelay(p: MoveInput): Promise<MoveResult> {
  const { wasm, stored, wallet, board } = p;
  if (stored.relayId) throw new Error("This vault is already on the relay.");
  const backup = p.backup && p.backup.vid === stored.vid && p.backup.slot === stored.slot ? p.backup : null;
  if (p.backup && !backup) throw new Error("That backup is for another vault or another place in it.");
  const kit = await loadKit(wallet, stored.vid);
  const sources: string[] = [];

  // The description. The board's (checked against the vault id and member keys when it was read) or the
  // member's own copies.
  const boardMeta: VaultMeta | null = board ? await board.meta() : null;
  const addresses = boardMeta?.addresses ?? kit?.addresses ?? backup?.addresses;
  if (!addresses || addresses.length !== stored.n) throw new Error("This browser has no list of the vault's members. Use your backup file (made after this update) or open the vault while its board can be read.");
  const audit = boardMeta ? !!boardMeta.audit : kit ? kit.audit : !!backup?.audit;
  const threshold = !!stored.threshold;
  if (addresses.findIndex((a) => spendKeyOf(wasm, a) === wallet.publicSpendKeyHex) !== stored.slot) throw new Error("This wallet is not in that place in the vault.");

  // The vault key.
  p.onStep?.("Finding the vault key…");
  let sealingKey = kit?.sealingKey ?? backup?.sealingKey ?? null;
  if (sealingKey) sources.push(kit?.sealingKey ? "vault key: this browser" : "vault key: backup file");
  if (!sealingKey && board) {
    sealingKey = await fetchVaultKey(wallet, board, stored.slot).catch(() => null);
    if (sealingKey) sources.push("vault key: the board");
  }
  if (!sealingKey) throw new Error("This browser and the backup have no vault key. Another member can move the vault first and send it to you.");
  if (board) board.setKey(await importSecretKey(sealingKey));
  const auditKeys = audit ? deriveAudit(wasm, stored.network, stored.vid, sealingKey) : null;

  // The setup.
  p.onStep?.("Checking the vault's setup…");
  let known: KnownSetup | null = kit?.setup ?? null;
  if (known) sources.push("setup: this browser");
  if (!known && backup?.record && backup.members && validSetup({ record: backup.record, members: backup.members }, stored.n)) {
    known = { record: backup.record, members: backup.members };
    sources.push("setup: backup file");
  }
  if (!known && board) {
    const common = { wasm, relay: board, vid: stored.vid, network: stored.network, m: stored.m, n: stored.n, addresses, auditPublicHex: auditKeys?.publicHex };
    const s: Setup = threshold ? await readThresholdSetup(common) : await readSetup(wasm, board, stored.m, stored.n, stored.network, addresses, auditKeys?.publicHex);
    if (s.record) {
      known = { record: s.record, members: s.members };
      sources.push("setup: the board");
    }
  }
  if (!known) throw new Error("This vault's setup never finished, so there is nothing to move. Create the vault again.");
  const recordAudit = auditKeyOf(known.record);
  if (!!recordAudit !== audit || (recordAudit && recordAudit !== auditKeys?.publicHex)) throw new Error("The vault key does not belong to this vault's setup.");

  // The signer, bound to that setup: the signer's own checks of the record run here.
  let shareHex: string | null = null;
  if (threshold) {
    shareHex = (await loadShare(wallet, stored.vid)) ?? backup?.share ?? null;
    if (!shareHex) throw new Error("Your share of the vault's key is not in this browser or the backup file, so you cannot move or sign for this vault from here. Use a backup file made after you joined. Without one, the other members can still pay from the vault as long as enough of them have theirs.");
  }
  const signer = shareHex ? wasm.WasmVaultSigner.fromSecretKeyHex(stored.network, shareHex) : wasm.WasmVaultSigner.fromWallet(wallet, stored.vid);
  const setup: Setup = { members: known.members, joined: stored.n, proofs: stored.n, record: known.record, proofSlots: known.members.map((x) => x.slot) };
  try {
    const myIndex = bindSigner(signer, setup, auditKeys?.secretHex);
    if (known.members[myIndex]?.slot !== stored.slot) throw new Error("This vault's setup puts your key in another place.");

    // Deposits: what this browser and the backup recorded, and what the board's history shows unspent. A
    // payment that was still in progress does not carry over, so its deposit does.
    p.onStep?.("Collecting deposit records…");
    let fromBoard: Deposit[] = [];
    if (board) {
      const ctx: VaultCtx = {
        wasm, relay: board, vid: stored.vid, network: stored.network, m: stored.m, n: stored.n, slot: stored.slot, token: "",
        signer, setup, myIndex, audit: auditKeys ?? undefined,
        tipHeight: async () => 0, submit: async () => ({ accepted: false, result: "moving" }),
      };
      try {
        fromBoard = unusedDeposits(await readBook(ctx), (x) => x.phase === "published");
        sources.push("deposits: the board");
      } catch {
        /* the board's copy could not be read through; the others still count */
      }
    }
    if (kit?.deposits.length) sources.push("deposits: this browser");
    if (backup?.deposits.length) sources.push("deposits: backup file");
    // Kits and backups made before deposit records were checked may hold a forged one: only what this vault
    // can spend is carried over. Each list is checked before merging, so a forged record that reuses a real
    // deposit's id cannot win the merge and push the genuine record out.
    const deposits = mergeSpendable(wasm, known.record, fromBoard, kit?.deposits ?? [], backup?.deposits ?? []);

    // The relay: adopt (every member arrives at the same id), claim this place, post what this member holds.
    p.onStep?.("Opening the vault's mailbox on the relay…");
    const relayId = await adoptRelayVault(p.base, { vault: stored.vid, m: stored.m, n: stored.n, network: stored.network, addresses, audit, threshold });
    const token = await claimMySlot(p.base, relayId, stored.slot, wallet);
    const relay = new VaultRelay(p.base, stored.vid, await importSecretKey(sealingKey), relayId);
    await relay.put(`moved/slot${stored.slot}/setup`, token, known);
    await sendVaultKeyCopies(wasm, relay, token, addresses, stored.slot, sealingKey);
    p.onStep?.(`Putting back ${deposits.length} deposit record${deposits.length === 1 ? "" : "s"}…`);
    let posted = 0;
    for (const d of deposits) {
      try {
        if (await relay.put(`dep/${d.id}`, token, d)) posted++;
      } catch {
        /* already there with other content: the first record wins, as on any mailbox */
      }
    }

    // Keep everything locally too, so this browser can move again or carry on offline.
    if (threshold && shareHex && !(await loadShare(wallet, stored.vid))) await saveShare(wallet, 0, stored.vid, shareHex);
    const nextKit: RecoveryKit = { sealingKey, addresses, audit, threshold, setup: known, deposits };
    await saveKit(wallet, stored.vid, nextKit);
    const vault: StoredVault = { ...stored, relayId, ...(stored.board ? { movedFrom: stored.board } : {}) };
    delete vault.backend;
    delete vault.board;
    return { vault, deposits: posted, sources };
  } finally {
    signer.free();
  }
}

const movedSetupKey = (slot: number) => `moved/slot${slot}/setup`;
const sameSetup = (a: KnownSetup, b: KnownSetup) =>
  a.record === b.record && JSON.stringify(a.members.map((x) => [x.publicKeyHex, x.slot])) === JSON.stringify(b.members.map((x) => [x.publicKeyHex, x.slot]));

export class MovedVaultError extends Error {
  constructor(message: string, readonly slots: number[] = []) {
    super(message);
  }
}

export type MovedState =
  | { state: "waiting"; forKey: boolean }
  | { state: "ready"; setup: Setup; sealingKey: string; audit: ReturnType<typeof deriveAudit> | null };

/**
 * Reads a vault that moved to the relay. Its setup is the one each member checked when the vault became ready,
 * kept in their recovery kit, so nobody runs setup again and absent members are not needed. Each member posts
 * its copy; any difference stops the vault. A member without a kit uses the copies the others posted, which
 * must all agree, and checks the vault key it was sent against the setup's audit key. Posts this member's copy
 * and its copies of the vault key for the others. Throws MovedVaultError when the vault must not be used.
 */
export async function readMovedVault(p: {
  wasm: WasmModule;
  wallet: Wallet;
  relay: VaultRelay;
  token: string;
  vid: string;
  network: string;
  slot: number;
  kit: RecoveryKit | null;
  /** The vault key, if this member already has it. */
  sealingKey: string | null;
  sendKeys: boolean;
}): Promise<MovedState> {
  const { wasm, wallet, relay, slot, kit } = p;
  const meta = await relay.meta();
  const auditOf = (k: string) => deriveAudit(wasm, p.network, p.vid, k).publicHex;
  let sealingKey = p.sealingKey;
  if (!sealingKey) {
    const want = kit?.setup ? auditKeyOf(kit.setup.record) : undefined;
    const got = await fetchVaultKeyCopies(wallet, relay, slot, meta.n, want ? (k) => auditOf(k) === want : undefined);
    if (!got.key && got.disagree.length) throw new MovedVaultError("Members sent you different keys for this vault. Do not use it until this is resolved.", got.disagree);
    if (!got.key) return { state: "waiting", forKey: true };
    sealingKey = got.key;
  }
  if (!relay.hasKey) relay.setKey(await importSecretKey(sealingKey));
  const audit = meta.audit ? deriveAudit(wasm, p.network, p.vid, sealingKey) : null;

  const posted = (await relay.items("moved/")) as Record<string, unknown>;
  const theirs = new Map<number, KnownSetup>();
  for (let s = 0; s < meta.n; s++) {
    const v = posted[movedSetupKey(s)];
    if (validSetup(v, meta.n)) theirs.set(s, v);
  }
  let known: KnownSetup | null = kit?.setup ?? null;
  if (!known) {
    const first = theirs.values().next();
    if (first.done) return { state: "waiting", forKey: false };
    known = first.value;
  }
  const mine = known;
  const differ = [...theirs].filter(([, s]) => !sameSetup(s, mine)).map(([s]) => s);
  if (differ.length) throw new MovedVaultError("Members hold different setups for this vault. Do not use it until this is resolved.", differ);
  const want = auditKeyOf(mine.record);
  if (!!want !== !!meta.audit) throw new MovedVaultError("This mailbox does not describe this vault.");
  if (want && audit?.publicHex !== want) throw new MovedVaultError("The vault key does not match this vault's audit key. Do not use it until this is resolved.");
  if (!theirs.has(slot)) await relay.put(movedSetupKey(slot), p.token, mine);
  if (p.sendKeys) await sendVaultKeyCopies(wasm, relay, p.token, meta.addresses, slot, sealingKey);
  const setup: Setup = { members: mine.members, joined: meta.n, proofs: meta.n, record: mine.record, proofSlots: mine.members.map((x) => x.slot) };
  return { state: "ready", setup, sealingKey, audit };
}
