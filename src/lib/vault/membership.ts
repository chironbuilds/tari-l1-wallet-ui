// Membership by address key. A vault member is identified by the wallet address the creator listed,
// never by a secret someone hands over:
//   * the relay write token is derived from the member's wallet seed and claimed by an address-key
//     signature, so a lost browser is recovered from the seed;
//   * the vault signing key is derived from the wallet seed and the vault id;
//   * the relay's sealing key is delivered to each member encrypted to that member's address;
//   * each member binds their signing key to their address with an address-key signature, which
//     every other member checks before accepting it.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { b64uToBytes, bytesToB64u, hexToBytes, importSecretKey, newSecretKey, open, seal } from "./crypto";
import { claimSlot, type VaultMeta, type VaultRelay } from "./relay";

type WasmModule = typeof Wasm;
type Wallet = InstanceType<WasmModule["WasmWallet"]>;
type SigJson = { nonceHex: string; signatureHex: string };

export const bindMessage = (vid: string, slot: number, publicKeyHex: string) => `bind:${vid}:${slot}:${publicKeyHex}`;

export function spendKeyOf(wasm: WasmModule, address: string): string | null {
  try {
    const a = wasm.WasmTariAddress.fromBase58(address);
    const key = a.spendKeyHex;
    a.free();
    return key;
  } catch {
    return null;
  }
}

/** The slot the wallet holds in this vault, or -1. */
export function mySlot(wasm: WasmModule, wallet: Wallet, meta: VaultMeta): number {
  const mine = wallet.publicSpendKeyHex;
  return meta.addresses.findIndex((a) => spendKeyOf(wasm, a) === mine);
}

export function sign(wallet: Wallet, purpose: "item" | "bind", message: string): SigJson {
  return JSON.parse(wallet.signVaultMember(purpose, message)) as SigJson;
}

/** Claims this wallet's slot (idempotent) and returns the derived relay token. */
export async function claimMySlot(base: string, vid: string, slot: number, wallet: Wallet): Promise<string> {
  const token = wallet.vaultRelayToken(vid);
  await claimSlot(base, vid, slot, token, (message) => sign(wallet, "item", message));
  return token;
}

const keyContext = (vid: string, slot: number) => `vault:${vid}:to:${slot}`;
/** Only the creator (slot 0) may write under this prefix: the relay refuses anyone else and the Ootle client ignores them. */
export const KEY_PREFIX = "keys/";
const keyItem = (slot: number) => `${KEY_PREFIX}to-${slot}`;
const aesFromShared = (sharedHex: string) => importSecretKey(bytesToB64u(hexToBytes(sharedHex)));

/**
 * The creator seals the vault key to every member's address (their own included, so a recovered
 * wallet can fetch it again). Nothing here is a link secret; only the addressed wallet can open its copy.
 */
export async function publishVaultKey(
  wasm: WasmModule,
  relay: VaultRelay,
  token: string,
  addresses: string[],
  vaultKey: string,
  onProgress?: (done: number, of: number) => void,
): Promise<void> {
  // Copies already there are left alone, so this resumes an interrupted publish. The creator's own copy goes
  // first: once it has landed, a reload can always recover the key and finish the rest.
  const present = new Set(Object.keys(await relay.rawItems(KEY_PREFIX).catch(() => ({}))));
  for (let slot = 0; slot < addresses.length; slot++) {
    onProgress?.(slot, addresses.length);
    if (present.has(keyItem(slot))) continue;
    const wrapped = JSON.parse(wasm.vaultWrapSecret(addresses[slot], keyContext(relay.vid, slot))) as { ephemeralPubHex: string; sharedHex: string };
    const blob = await seal(await aesFromShared(wrapped.sharedHex), `${relay.vid}|${keyItem(slot)}`, { k: vaultKey });
    await relay.putRaw(keyItem(slot), token, JSON.stringify({ e: wrapped.ephemeralPubHex, c: blob }));
  }
}

/** Opens this member's copy of the vault key. Null until the creator has published it. */
export async function fetchVaultKey(wallet: Wallet, relay: VaultRelay, slot: number): Promise<string | null> {
  const text = await relay.getRawItem(keyItem(slot));
  if (!text) return null;
  try {
    const item = JSON.parse(text) as { e: string; c: string };
    if (!/^[0-9a-f]{64}$/.test(item.e)) return null;
    const shared = wallet.vaultUnwrapSecret(item.e, keyContext(relay.vid, slot));
    const opened = await open<{ k: string }>(await aesFromShared(shared), `${relay.vid}|${keyItem(slot)}`, item.c);
    return typeof opened.k === "string" && b64uToBytes(opened.k).length === 32 ? opened.k : null;
  } catch {
    return null;
  }
}

export { newSecretKey };

// A vault moved to a new mailbox (see move.ts) has no creator there: any member who holds the vault key sends
// copies, each in its own name (keys/slot<from>/to-<to>, which only member `from` can write). A member who lost
// the key opens the copies sent to it. A member could send a wrong key; the caller checks the key it gets
// against the vault's audit key when there is one, and here all the copies must agree.
const adoptedKeyItem = (from: number, to: number) => `${KEY_PREFIX}slot${from}/to-${to}`;
const adoptedKeyContext = (vid: string, from: number, to: number) => `vault:${vid}:from:${from}:to:${to}`;

/** Sends this member's copies of the vault key to the others. Copies already there are left alone. */
export async function sendVaultKeyCopies(wasm: WasmModule, relay: VaultRelay, token: string, addresses: string[], from: number, vaultKey: string): Promise<void> {
  const present = new Set(Object.keys(await relay.rawItems(`${KEY_PREFIX}slot${from}/`).catch(() => ({}))));
  for (let to = 0; to < addresses.length; to++) {
    if (to === from || present.has(adoptedKeyItem(from, to))) continue;
    const wrapped = JSON.parse(wasm.vaultWrapSecret(addresses[to], adoptedKeyContext(relay.vid, from, to))) as { ephemeralPubHex: string; sharedHex: string };
    const blob = await seal(await aesFromShared(wrapped.sharedHex), `${relay.vid}|${adoptedKeyItem(from, to)}`, { k: vaultKey });
    await relay.putRaw(adoptedKeyItem(from, to), token, JSON.stringify({ e: wrapped.ephemeralPubHex, c: blob }));
  }
}

/**
 * The vault key from the copies other members sent to this one. `accept` is the caller's check of a candidate
 * (the audit key, when the vault has one); without it every copy must agree. Null if there is none yet.
 */
export async function fetchVaultKeyCopies(
  wallet: Wallet,
  relay: VaultRelay,
  slot: number,
  n: number,
  accept?: (key: string) => boolean,
): Promise<{ key: string | null; disagree: number[] }> {
  const raw = await relay.rawItems(KEY_PREFIX);
  const found: { from: number; key: string }[] = [];
  for (let from = 0; from < n; from++) {
    const text = raw[adoptedKeyItem(from, slot)];
    if (from === slot || !text) continue;
    try {
      const item = JSON.parse(text) as { e: string; c: string };
      if (!/^[0-9a-f]{64}$/.test(item.e)) continue;
      const shared = wallet.vaultUnwrapSecret(item.e, adoptedKeyContext(relay.vid, from, slot));
      const opened = await open<{ k: string }>(await aesFromShared(shared), `${relay.vid}|${adoptedKeyItem(from, slot)}`, item.c);
      if (typeof opened.k === "string" && b64uToBytes(opened.k).length === 32) found.push({ from, key: opened.k });
    } catch {
      /* not for this wallet, or damaged */
    }
  }
  if (accept) {
    const good = found.find((f) => accept(f.key));
    return { key: good?.key ?? null, disagree: found.filter((f) => !accept(f.key)).map((f) => f.from) };
  }
  if (!found.length) return { key: null, disagree: [] };
  const disagree = found.filter((f) => f.key !== found[0].key).map((f) => f.from);
  return disagree.length ? { key: null, disagree: [found[0].from, ...disagree] } : { key: found[0].key, disagree: [] };
}
