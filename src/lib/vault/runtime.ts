// Browser runtime for vaults: unlock state, relay config and the long-lived signer.
//
// A signer's in-flight round state (its secret nonces) lives only in memory, by design: it is
// never written to storage. So the unlocked context is cached for the page lifetime, and a reload
// mid-payment means the payment must be re-created. That is the safe failure.
import * as wasm from "@chironbuilder/tari-l1-wasm";
import { importSecretKey } from "./crypto";
import { bindSigner, deriveAudit, postMyProof, postMyPub, readSetup, type AuditKeys, type Setup, type VaultCtx } from "./flow";
import { bindMessage, claimMySlot, fetchVaultKey, sign } from "./membership";
import { DEFAULT_RELAY, VaultRelay } from "./relay";
import type { StoredVault } from "./storage";
import { rpcSubmit, rpcTip } from "../rpc";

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
}

const unlocked = new Map<string, Unlocked>();

export function getUnlocked(vid: string): Unlocked | undefined {
  return unlocked.get(vid);
}

/**
 * Opens a vault with the member's wallet: the signing key and relay token come from the seed, and the
 * sealing key is opened with the wallet's address key (it may not have arrived yet; see refreshSetup).
 */
export async function unlockVault(vault: StoredVault, wallet: Wallet): Promise<Unlocked> {
  const old = unlocked.get(vault.vid);
  old?.signer.free();
  const token = await claimMySlot(relayBase(), vault.vid, vault.slot, wallet);
  const signer = wasm.WasmVaultSigner.fromWallet(wallet, vault.vid);
  const relay = new VaultRelay(relayBase(), vault.vid, null);
  const entry: Unlocked = { vault, token, wallet, signer, relay, audit: null, sealingKey: null, ctx: null };
  const key = await fetchVaultKey(wallet, relay, vault.slot);
  if (key) {
    relay.setKey(await importSecretKey(key));
    entry.sealingKey = key;
  }
  unlocked.set(vault.vid, entry);
  return entry;
}

export function lockAllVaults(): void {
  for (const u of unlocked.values()) u.signer.free();
  unlocked.clear();
}

export { wasm };

/** Reads the group; once complete, verifies every proof and binds the signer exactly once. */
export async function refreshSetup(entry: Unlocked): Promise<Setup> {
  const { vault } = entry;
  if (!entry.relay.hasKey) {
    const key = await fetchVaultKey(entry.wallet, entry.relay, vault.slot);
    if (!key) return { members: [], joined: 0, proofs: 0, record: null, proofSlots: [], waitingForKey: true };
    entry.relay.setKey(await importSecretKey(key));
    entry.sealingKey = key;
  }
  const meta = await entry.relay.meta();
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
      tipHeight: async () => (await rpcTip()).height,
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
