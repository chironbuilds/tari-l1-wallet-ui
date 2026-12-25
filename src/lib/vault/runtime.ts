// Browser runtime for vaults: unlock state, relay config and the long-lived signer.
//
// A signer's in-flight round state (its secret nonces) lives only in memory, by design: it is
// never written to storage. So the unlocked context is cached for the page lifetime, and a reload
// mid-payment means the payment must be re-created. That is the safe failure.
import * as wasm from "@chironbuilder/tari-l1-wasm";
import { importSecretKey } from "./crypto";
import { DkgError, readThresholdSetup, resendRound2, stepDkg, stepProof, type DkgProgress } from "./dkg";
import { loadDkgState, loadShare, removeDkgState, roundStore, saveDkgState, saveShare, sentStore, spentStore } from "./shares";
import { bindSigner, deriveAudit, postMyProof, postMyPub, readSetup, type AuditKeys, type Setup, type VaultCtx } from "./flow";
import { bindMessage, claimMySlot, fetchVaultKey, publishVaultKey, sign, spendKeyOf } from "./membership";
import { loadKit, updateKit } from "./kit";
import { MovedVaultError, readMovedVault } from "./move";
import { DEFAULT_RELAY, VaultRelay, readVaultMeta, type VaultMeta } from "./relay";
import { OotleVaultRelay } from "./ootleBoard";
import { browserEntryCache } from "./boardCache";
import { definitionHash } from "./definition";
import { L1_NETWORK_BYTE, VAULT_BOARD_TEMPLATE, ootleBoardChain, readBoard } from "./ootleChain";
import { indexerUrlFor, toOotleNetwork, type NetworkName, type OotleAccount } from "@chironbuilder/ootle-sdk";
import { saveVault, type StoredVault } from "./storage";
import { WALLET_GONE_EVENT } from "../walletEvents";
import { getRpcNetwork, rpcOutputOnChain, rpcSubmit, rpcTip } from "../rpc";

const RELAY_KEY = "tari-l1-wallet/vault-relay";

export function relayBase(): string {
  try {
    const override = localStorage.getItem(RELAY_KEY);
    if (override && /^https?:\/\//.test(override)) return override.replace(/\/+$/, "");
  } catch {
    /* default */
  }
  return DEFAULT_RELAY;
}

export function setRelayBase(url: string | null): void {
  if (url) localStorage.setItem(RELAY_KEY, url);
  else localStorage.removeItem(RELAY_KEY);
}

type Wallet = InstanceType<typeof wasm.WasmWallet>;

export interface Unlocked {
  vault: StoredVault;
  /** Derived from the wallet seed and the vault id; never stored and never handed out. */
  token: string;
  wallet: Wallet;
  signer: InstanceType<typeof wasm.WasmVaultSigner>;
  relay: VaultRelay;
  /** The vault's audit key pair, when the vault has one. Derived from the sealing key; never stored. */
  audit: AuditKeys | null;
  /** The sealing key (base64url), kept in memory only so the audit key can be derived. */
  sealingKey: string | null;
  /** Present once the group is complete and the signer is bound. */
  ctx: VaultCtx | null;
  /** Threshold vaults only: this page's key generation (its secrets live in memory), and how far it has got. */
  dkg?: InstanceType<typeof wasm.WasmDkg>;
  progress?: DkgProgress;
  /** Threshold vaults: members whose page is running the multisig setup, so is probably an older build. */
  staleSlots?: number[];
  /** The creator has checked that every member's copy of the vault key is published (this session). */
  keysPublished?: boolean;
  /** Set when key generation failed; the vault must not be used. */
  failed?: { message: string; slots: number[] };
}

const unlocked = new Map<string, Unlocked>();

export function getUnlocked(vid: string): Unlocked | undefined {
  return unlocked.get(vid);
}

/**
 * Opens a vault with the member's wallet: the signing key and relay token come from the seed, and the
 * sealing key is opened with the wallet's address key (it may not have arrived yet; see refreshSetup).
 */
/** The member's Ootle account, needed only for a vault whose messages go through an Ootle board. */
export type OotleSide = { account: OotleAccount } | null;

export async function unlockVault(stored: StoredVault, wallet: Wallet, ootle: OotleSide = null): Promise<Unlocked> {
  const old = unlocked.get(stored.vid);
  old?.signer.free();
  if (stored.backend === "ootle") return unlockBoardVault(stored, wallet, ootle);
  // A vault moved off its board lives on the relay under an id derived from its description (move.ts).
  const path = stored.relayId ?? stored.vid;
  const token = await claimMySlot(relayBase(), path, stored.slot, wallet);
  // The vault's kind is fixed by the relay's record. A copy saved by an older build (or one that never knew
  // about threshold vaults) must not keep using the multisig setup, or it would wait for members who are
  // running the key generation and the vault would never finish.
  let vault = stored;
  try {
    const meta = await readVaultMeta(relayBase(), path);
    if (meta.threshold === true && !stored.threshold) {
      vault = { ...stored, threshold: true };
      saveVault(vault);
    }
  } catch {
    /* the relay is unreachable; carry on with what is stored */
  }
  // A threshold vault signs with its stored share. Before the share exists (key setup under way) the
  // wallet-derived signer is a placeholder that is never bound to a policy.
  const share = vault.threshold ? await loadShare(wallet, vault.vid) : null;
  const signer = share ? wasm.WasmVaultSigner.fromSecretKeyHex(vault.network, share) : wasm.WasmVaultSigner.fromWallet(wallet, vault.vid);
  const relay = new VaultRelay(relayBase(), vault.vid, null, path);
  return finishUnlock(vault, wallet, token, signer, relay);
}

async function finishUnlock(vault: StoredVault, wallet: Wallet, token: string, signer: Unlocked["signer"], relay: VaultRelay): Promise<Unlocked> {
  const entry: Unlocked = { vault, token, wallet, signer, relay, audit: null, sealingKey: null, ctx: null };
  // The mailbox's copy first; this browser's recovery kit if the mailbox has none (a moved vault has no
  // creator copies, and a board may be out of reach).
  const key = (vault.relayId ? null : await fetchVaultKey(wallet, relay, vault.slot).catch(() => null)) ?? (await loadKit(wallet, vault.vid))?.sealingKey ?? null;
  if (key) {
    relay.setKey(await importSecretKey(key));
    entry.sealingKey = key;
  }
  unlocked.set(vault.vid, entry);
  return entry;
}

/** The vault description a board was created with. Refused unless it is complete and consistent. */
export function parseBoardMeta(text: string, network: string): VaultMeta {
  const v = JSON.parse(text) as Partial<VaultMeta> & { kind?: string };
  const n = Number(v.n), m = Number(v.m);
  if (v.kind !== "outruna-vault-board-v1" || !Number.isInteger(n) || !Number.isInteger(m) || m < 2 || m > n || n > 12) throw new Error("This is not a vault board.");
  if (v.network !== network || !Array.isArray(v.addresses) || v.addresses.length !== n || new Set(v.addresses).size !== n) throw new Error("This vault board is not valid.");
  if (v.seedShares !== undefined && typeof v.seedShares !== "boolean") throw new Error("This vault board is not valid.");
  if (v.seedShares && v.threshold !== true) throw new Error("This vault board is not valid.");
  return { m, n, network, addresses: v.addresses.map(String), audit: v.audit === true, threshold: v.threshold === true, seedShares: v.seedShares === true, claimed: [] };
}

export const boardMetaText = (p: { m: number; n: number; network: string; addresses: string[]; audit?: boolean; threshold?: boolean; seedShares?: boolean }) =>
  JSON.stringify({
    kind: "outruna-vault-board-v1", m: p.m, n: p.n, network: p.network, addresses: p.addresses, audit: !!p.audit, threshold: !!p.threshold,
    // Only written when on, so boards made before this option read exactly as they did.
    ...(p.seedShares ? { seedShares: true } : {}),
  });

/** Everything needed to talk to a vault's board, checked. */
export async function openBoard(stored: StoredVault, wallet: Wallet | null, ootle: { account: OotleAccount }) {
  const network = stored.network as NetworkName;
  const template = VAULT_BOARD_TEMPLATE[network] ?? "";
  if (!template) throw new Error("Ootle vaults are not available on this network yet.");
  if (!stored.board) throw new Error("This vault's board address is missing. Open it again from its invite link.");
  const indexer = indexerUrlFor(toOotleNetwork(network));
  const st = await readBoard(indexer, stored.board, template);
  const meta = parseBoardMeta(st.meta, stored.network);
  const memberKeys = meta.addresses.map((a) => spendKeyOf(wasm, a) ?? "");
  if (memberKeys.some((k) => !k)) throw new Error("This vault board lists an address that is not valid.");
  const chain = await ootleBoardChain(ootle.account, indexer, stored.board, template);
  const relay = new OotleVaultRelay(chain, stored.vid, null, {
    meta,
    memberKeys,
    network: L1_NETWORK_BYTE[network] ?? -1,
    slot: stored.slot,
    verify: (a, p, msg, nonce, sig) => wasm.verifyVaultMember(a, p, msg, nonce, sig),
    sign: wallet ? (message) => sign(wallet, "bind", message) : null,
    cache: browserEntryCache(),
  });
  await relay.refresh(); // refuses a board that is not exactly this vault's
  return { meta, relay };
}

async function unlockBoardVault(stored: StoredVault, wallet: Wallet, ootle: OotleSide): Promise<Unlocked> {
  if (!ootle) throw new Error("This vault runs on Ootle. Open the Ootle (L2) side of your wallet once, then open the vault again.");
  const { meta, relay } = await openBoard(stored, wallet, ootle);
  if (meta.m !== stored.m || meta.n !== stored.n || meta.addresses.findIndex((a) => spendKeyOf(wasm, a) === wallet.publicSpendKeyHex) !== stored.slot) {
    throw new Error("This vault board does not match the vault saved in this browser.");
  }
  const vault: StoredVault = meta.threshold && !stored.threshold ? { ...stored, threshold: true } : stored;
  if (vault !== stored) saveVault(vault);
  // Bind this wallet's Ootle key to its place (once, or again if the key changed). Until then the contract
  // refuses its writes.
  await relay.bindSlot((message) => sign(wallet, "bind", message));
  const share = vault.threshold ? await loadShare(wallet, vault.vid) : null;
  const signer = share ? wasm.WasmVaultSigner.fromSecretKeyHex(vault.network, share) : wasm.WasmVaultSigner.fromWallet(wallet, vault.vid);
  return finishUnlock(vault, wallet, "", signer, relay);
}

/** Drops every unlocked vault: its signer (a threshold vault's key share), token and sealing key. */
export function lockAllVaults(): void {
  for (const u of unlocked.values()) {
    u.signer.free();
    u.dkg?.free();
  }
  unlocked.clear();
}
// Locking or forgetting the wallet frees it; a vault opened with it must not outlive it (its secrets would stay in
// memory, and its round store would use the freed wallet).
if (typeof window !== "undefined") window.addEventListener(WALLET_GONE_EVENT, lockAllVaults);

export { wasm };

/** Reads the group; once complete, verifies every proof and binds the signer exactly once. */
export async function refreshSetup(entry: Unlocked): Promise<Setup> {
  const { vault } = entry;
  if (vault.relayId) return refreshMoved(entry);
  if (!entry.relay.hasKey) {
    const key = await fetchVaultKey(entry.wallet, entry.relay, vault.slot);
    if (!key) return { members: [], joined: 0, proofs: 0, record: null, proofSlots: [], waitingForKey: true };
    entry.relay.setKey(await importSecretKey(key));
    entry.sealingKey = key;
  }
  const meta = await entry.relay.meta();
  // The creator finishes handing out the vault key if creating the vault was interrupted part way (its own copy
  // is written first, which is how it got the key back). Copies already there are not touched.
  if (vault.slot === 0 && entry.sealingKey && !entry.keysPublished) {
    await publishVaultKey(wasm, entry.relay, entry.token, meta.addresses, entry.sealingKey);
    entry.keysPublished = true;
  }
  if (vault.threshold) {
    // As for a multisig vault, the audit key pair comes from the sealing key so every member computes the same one.
    if (meta.audit && !entry.audit && entry.sealingKey) entry.audit = deriveAudit(wasm, vault.network, vault.vid, entry.sealingKey);
    if (meta.audit && !entry.audit) throw new Error("the vault key has not reached this wallet yet");
    return refreshThreshold(entry, meta);
  }
  // An audit vault's key pair comes from the sealing key, so every member computes the same one.
  if (meta.audit && !entry.audit && entry.sealingKey) entry.audit = deriveAudit(wasm, vault.network, vault.vid, entry.sealingKey);
  if (meta.audit && !entry.audit) throw new Error("the vault key has not reached this wallet yet");
  const auditPub = entry.audit?.publicHex;
  let setup = await readSetup(wasm, entry.relay, vault.m, vault.n, vault.network, meta.addresses, auditPub);
  // Joining is automatic: publish my key bound to my address, then (once every member's key has
  // checked out against their own address) my proof. There is nothing for the member to confirm.
  if (!setup.members.some((x) => x.slot === vault.slot)) {
    const bind = sign(entry.wallet, "bind", bindMessage(vault.vid, vault.slot, entry.signer.publicKeyHex));
    await postMyPub(entry.relay, entry.token, vault.slot, entry.signer, vault.me, bind);
    setup = await readSetup(wasm, entry.relay, vault.m, vault.n, vault.network, meta.addresses, auditPub);
  }
  if (setup.joined === vault.n && !setup.proofSlots.includes(vault.slot)) {
    await postMyProof(entry.relay, entry.token, vault.slot, entry.signer, setup, vault.m, auditPub);
    setup = await readSetup(wasm, entry.relay, vault.m, vault.n, vault.network, meta.addresses, auditPub);
  }
  if (setup.record && !entry.ctx) {
    const myIndex = bindSigner(entry.signer, setup, entry.audit?.secretHex);
    await keepKit(entry, meta, setup);
    entry.ctx = {
      wasm,
      relay: entry.relay,
      vid: vault.vid,
      network: vault.network,
      m: vault.m,
      n: vault.n,
      slot: vault.slot,
      token: entry.token,
      signer: entry.signer,
      setup,
      myIndex,
      audit: entry.audit ?? undefined,
      rounds: roundStore(entry.wallet, vault.vid, vault.slot),
      tipHeight: async () => (await rpcTip()).height,
      onChain: (hash) => onVaultChain(vault.network, hash),
      spent: spentStore(vault.vid),
      confirmed: sentStore(vault.vid),
      submit: async (txJson) => {
        const out = await rpcSubmit(txJson);
        return { accepted: out.accepted, result: out.result };
      },
    };
  } else if (entry.ctx) {
    entry.ctx.setup = setup;
  }
  return setup;
}

/** Key setup and binding for a threshold vault (docs section 18). */
async function refreshThreshold(entry: Unlocked, meta: VaultMeta): Promise<Setup> {
  const addresses = meta.addresses;
  // Seed-derived shares only on a board: the derivation needs the board's checked description, and only a
  // board keeps the other members' packages for good (the relay drops idle vaults).
  const seeded = entry.vault.backend === "ootle" && meta.seedShares === true;
  const { vault } = entry;
  if (entry.failed) throw new Error(entry.failed.message);
  const common = { wasm, vid: vault.vid, network: vault.network, m: vault.m, n: vault.n, addresses, auditPublicHex: entry.audit?.publicHex, seeded };
  const haveShare = await loadShare(entry.wallet, vault.vid);
  const params = { ...common, relay: entry.relay, token: entry.token, slot: vault.slot };
  if (haveShare) {
    // Share already saved (a reload, a restore, or an earlier poll): only the proof step is left, plus
    // making sure every other member got my round 2 package (a write that failed earlier is retried here).
    if (entry.progress?.stage !== "done") {
      const saved = await loadDkgState(entry.wallet, vault.vid);
      let mine: InstanceType<typeof wasm.WasmDkg> | null = null;
      if (saved) {
        try { mine = wasm.WasmDkg.fromState(saved); } catch { mine = null; }
      }
      if (!mine && seeded) {
        const def = await definitionHash({ vid: vault.vid, network: meta.network, m: meta.m, n: meta.n, addresses, audit: !!meta.audit, threshold: true, seedShares: true });
        mine = wasm.WasmDkg.fromSeed(entry.wallet, vault.slot + 1, meta.n, meta.m, def);
      }
      if (mine) {
        try {
          await resendRound2({ wasm, relay: entry.relay, token: entry.token, vid: vault.vid, n: vault.n, slot: vault.slot, addresses }, mine);
        } catch {
          /* retried on the next poll */
        } finally {
          mine.free();
        }
      }
    }
    try {
      entry.progress = await stepProof(params, entry.signer);
      // Kept until setup is done: it is what lets me resend a package another member never got.
      if (entry.progress.stage === "done") removeDkgState(vault.vid);
    } catch (e) {
      if (e instanceof DkgError) entry.failed = { message: e.message, slots: e.slots };
      throw e;
    }
  } else {
    if (!entry.dkg) {
      // Carry on from a saved state after a reload; otherwise start the key generation.
      const saved = await loadDkgState(entry.wallet, vault.vid);
      let restored: InstanceType<typeof wasm.WasmDkg> | null = null;
      if (saved) {
        try { restored = wasm.WasmDkg.fromState(saved); } catch { restored = null; }
      }
      if (!restored && seeded) {
        const def = await definitionHash({ vid: vault.vid, network: meta.network, m: meta.m, n: meta.n, addresses, audit: !!meta.audit, threshold: true, seedShares: true });
        restored = wasm.WasmDkg.fromSeed(entry.wallet, vault.slot + 1, meta.n, meta.m, def);
      }
      entry.dkg = restored ?? new wasm.WasmDkg(vault.network, vault.slot + 1, vault.n, vault.m);
    }
    const dkgNow = entry.dkg;
    const holder: { current: typeof entry.signer | null } = { current: null };
    try {
      entry.progress = await stepDkg(
        { ...common, wallet: entry.wallet, relay: entry.relay, token: entry.token, slot: vault.slot, label: vault.me },
        dkgNow,
        holder,
        async () => { if (!holder.current) await saveDkgState(entry.wallet, vault.vid, dkgNow.exportState()); },
      );
    } catch (e) {
      if (e instanceof DkgError) entry.failed = { message: e.message, slots: e.slots };
      throw e;
    }
    // The share is saved the moment it exists, before anything else depends on it.
    if (holder.current) {
      await saveShare(entry.wallet, 0, vault.vid, holder.current.exportSecretKeyHex());
      entry.signer.free();
      entry.signer = holder.current;
      entry.dkg.free();
      entry.dkg = undefined;
    }
  }
  // A member whose page predates threshold vaults posts the multisig setup instead of joining the key
  // generation. Say so, rather than leave everyone waiting without a reason.
  if (entry.progress && entry.progress.waitingOn.length > 0) {
    try {
      const old = await entry.relay.items("setup/");
      entry.staleSlots = entry.progress.waitingOn.filter((s) => `setup/slot${s}/pub` in old);
    } catch {
      /* only a hint */
    }
  } else {
    entry.staleSlots = undefined;
  }
  const setup = await readThresholdSetup({ ...common, relay: entry.relay });
  if (setup.record && !entry.ctx) {
    const myIndex = bindSigner(entry.signer, setup, entry.audit?.secretHex);
    await keepKit(entry, meta, setup);
    entry.ctx = {
      wasm, relay: entry.relay, vid: vault.vid, network: vault.network, m: vault.m, n: vault.n, slot: vault.slot,
      token: entry.token, signer: entry.signer, setup, myIndex, audit: entry.audit ?? undefined,
      rounds: roundStore(entry.wallet, vault.vid, vault.slot),
      tipHeight: async () => (await rpcTip()).height,
      onChain: (hash) => onVaultChain(vault.network, hash),
      spent: spentStore(vault.vid),
      confirmed: sentStore(vault.vid),
      submit: async (txJson) => {
        const out = await rpcSubmit(txJson);
        return { accepted: out.accepted, result: out.result };
      },
    };
  } else if (entry.ctx) {
    entry.ctx.setup = setup;
  }
  return setup;
}

/** Keeps this browser's recovery kit (kit.ts) up to date once the vault's setup is known. */
async function keepKit(entry: Unlocked, meta: VaultMeta, setup: Setup): Promise<void> {
  if (!entry.sealingKey || !setup.record) return;
  try {
    await updateKit(
      entry.wallet,
      entry.vault.vid,
      { sealingKey: entry.sealingKey, addresses: meta.addresses, audit: !!meta.audit, threshold: !!entry.vault.threshold },
      { setup: { record: setup.record, members: setup.members } },
    );
  } catch {
    /* storage full or unavailable: the vault still works, only the offline copy is missing */
  }
}

/** Records the vault's unspent deposits in the recovery kit (called while the vault is open). */
/** The chain lookup for a vault, refused when the wallet's node is on another network than the vault. */
function onVaultChain(network: string, hash: string): Promise<boolean> {
  if (getRpcNetwork() !== network) return Promise.reject(new Error(`the wallet's node is not on ${network}`));
  return rpcOutputOnChain(hash);
}

export async function keepKitDeposits(entry: Unlocked, deposits: import("./flow").Deposit[]): Promise<void> {
  if (!entry.sealingKey || !entry.ctx) return;
  try {
    const meta = await entry.relay.meta();
    await updateKit(entry.wallet, entry.vault.vid, { sealingKey: entry.sealingKey, addresses: meta.addresses, audit: !!meta.audit, threshold: !!entry.vault.threshold }, { deposits });
  } catch {
    /* as above */
  }
}

/** A vault that moved off its board: the checks are in move.ts (readMovedVault). */
async function refreshMoved(entry: Unlocked): Promise<Setup> {
  const { vault } = entry;
  if (entry.failed) throw new Error(entry.failed.message);
  if (vault.threshold && !(await loadShare(entry.wallet, vault.vid))) {
    throw new Error("Your share of this vault's key is not in this browser. Restore it from your backup file. Without one, the other members can still pay from the vault as long as enough of them have theirs.");
  }
  let read;
  try {
    read = await readMovedVault({
      wasm, wallet: entry.wallet, relay: entry.relay, token: entry.token, vid: vault.vid, network: vault.network, slot: vault.slot,
      kit: await loadKit(entry.wallet, vault.vid), sealingKey: entry.sealingKey, sendKeys: !entry.keysPublished,
    });
  } catch (e) {
    if (e instanceof MovedVaultError) entry.failed = { message: e.message, slots: e.slots };
    throw e;
  }
  if (read.state === "waiting") return { members: [], joined: 0, proofs: 0, record: null, proofSlots: [], waitingForKey: read.forKey };
  entry.sealingKey = read.sealingKey;
  entry.audit = read.audit;
  entry.keysPublished = true;
  const setup = read.setup;
  if (!entry.ctx) {
    const myIndex = bindSigner(entry.signer, setup, entry.audit?.secretHex);
    await keepKit(entry, await entry.relay.meta(), setup);
    entry.ctx = {
      wasm, relay: entry.relay, vid: vault.vid, network: vault.network, m: vault.m, n: vault.n, slot: vault.slot,
      token: entry.token, signer: entry.signer, setup, myIndex, audit: entry.audit ?? undefined,
      rounds: roundStore(entry.wallet, vault.vid, vault.slot),
      tipHeight: async () => (await rpcTip()).height,
      onChain: (hash) => onVaultChain(vault.network, hash),
      spent: spentStore(vault.vid),
      confirmed: sentStore(vault.vid),
      submit: async (txJson) => {
        const out = await rpcSubmit(txJson);
        return { accepted: out.accepted, result: out.result };
      },
    };
  }
  return setup;
}
