// Key setup for a threshold vault (docs section 18). Pure of React and the DOM.
//
// Every member runs the audited FROST key generation through `WasmDkg`; the relay only carries
// messages. Layout under the vault's relay mailbox, each item written by the member named in its key:
//   dkg/slot<i>/r1        round 1 package (public) and display name
//   dkg/slot<i>/to<j>     round 2 package for member j: a secret share, encrypted to j's address key
//   dkg/slot<i>/done      the key this member computed, signed with its address key
//   dkg/slot<i>/proof     proof of possession of its share over the threshold policy id
// A member's identifier in the key generation is its slot + 1, and its policy index is its slot.
//
// The relay cannot read a share (it is wrapped to the recipient's address) and cannot move anyone
// to a different key without being caught: every member signs the key it computed and every other
// member refuses unless all n signatures cover the same key.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { bytesToB64u, hexToBytes, importSecretKey, open, seal } from "./crypto";
import { POLICY_KIND, fingerprintOf, type Setup, type MemberInfo } from "./flow";
import { sign } from "./membership";
import type { VaultRelay } from "./relay";

type WasmModule = typeof Wasm;
type Wallet = InstanceType<WasmModule["WasmWallet"]>;
type SigJson = { nonceHex: string; signatureHex: string };

/** The key setup failed. `slots` are the members the evidence points at (may be empty). */
export class DkgError extends Error {
  constructor(message: string, public slots: number[] = []) {
    super(message);
  }
}

export interface DkgParams {
  wasm: WasmModule;
  wallet: Wallet;
  relay: VaultRelay;
  token: string;
  vid: string;
  network: string;
  m: number;
  n: number;
  slot: number;
  addresses: string[];
  label: string;
  /** The vault's audit public key, for a vault that has one (derived from the sealing key). */
  auditPublicHex?: string;
  /** Shares come from the members' seeds (WasmDkg.fromSeed), so a lost one can be rebuilt. */
  seeded?: boolean;
}

const r1Key = (s: number) => `dkg/slot${s}/r1`;
const toKey = (from: number, to: number) => `dkg/slot${from}/to${to}`;
const doneKey = (s: number) => `dkg/slot${s}/done`;
const proofKey = (s: number) => `dkg/slot${s}/proof`;
const wrapContext = (vid: string, from: number, to: number) => `vault:${vid}:dkg:${from}:to:${to}`;
const aesFromShared = (sharedHex: string) => importSecretKey(bytesToB64u(hexToBytes(sharedHex)));
const HEX = /^[0-9a-f]+$/;

interface DonePayload {
  groupKeyHex: string;
  sharesHex: string[];
  hash: string;
  sig: SigJson;
}

function resultHash(wasm: WasmModule, p: Pick<DkgParams, "vid" | "network" | "m" | "n">, groupKeyHex: string, sharesHex: string[]): string {
  const text = `outruna-vault-dkg-result-v1|${p.vid}|${p.network}|${p.m}|${p.n}|${groupKeyHex}|${sharesHex.join(",")}`;
  return wasm.blake2b256Hex(new TextEncoder().encode(text));
}

const doneMessage = (vid: string, hash: string) => `dkg-done:${vid}:${hash}`;

const missing = (n: number, has: (s: number) => boolean) => [...Array(n).keys()].filter((s) => !has(s));

function blamed(message: string, n: number): number[] {
  const hit = /member (\d+)/.exec(message);
  if (!hit) return [];
  const slot = Number(hit[1]) - 1;
  return slot >= 0 && slot < n ? [slot] : [];
}

export type DkgProgress = { stage: "round1" | "round2" | "confirm" | "proofs" | "done"; have: number; of: number; /** Members (slots) whose part is still missing. */ waitingOn: number[] };

type Dkg = InstanceType<WasmModule["WasmDkg"]>;
type Signer = InstanceType<WasmModule["WasmVaultSigner"]>;

type PostParams = Pick<DkgParams, "wasm" | "relay" | "token" | "vid" | "n" | "slot" | "addresses">;

/**
 * Posts my round 2 package to every member who does not have one from me yet. Each is checked on its own:
 * one failed write (an Ootle transaction that did not land) must not stop the rest from being retried, or
 * that member waits for my package forever.
 */
async function postRound2(p: PostParams, items: Record<string, any>, out: Record<string, string>): Promise<void> {
  const { wasm, relay, slot } = p;
  for (const [idText, pkg] of Object.entries(out)) {
    const to = Number(idText) - 1;
    if (to === slot || to < 0 || to >= p.n || items[toKey(slot, to)]) continue;
    const wrapped = JSON.parse(wasm.vaultWrapSecret(p.addresses[to], wrapContext(p.vid, slot, to))) as { ephemeralPubHex: string; sharedHex: string };
    const c = await seal(await aesFromShared(wrapped.sharedHex), `${p.vid}|${toKey(slot, to)}`, { pkg });
    await relay.put(toKey(slot, to), p.token, { e: wrapped.ephemeralPubHex, c });
  }
}

/**
 * For a member who already has its share: posts any of my round 2 packages still missing from the board, so a
 * member whose copy never landed can finish. `dkg` is my saved key-setup state (or, for a seed-share vault, the
 * one rebuilt from the seed). Does nothing once every member has mine.
 */
export async function resendRound2(p: PostParams, dkg: Dkg): Promise<void> {
  const items = (await p.relay.items("dkg/")) as Record<string, any>;
  const lacking = [...Array(p.n).keys()].filter((s) => s !== p.slot && !items[toKey(p.slot, s)]);
  if (lacking.length === 0) return;
  // My own round 1 package on the board must be this state's, or the packages would not fit the key.
  if (items[r1Key(p.slot)]?.pkg !== dkg.round1Package()) return;
  const othersR1: Record<string, string> = {};
  for (let s = 0; s < p.n; s++) {
    if (s === p.slot) continue;
    const pkg = items[r1Key(s)]?.pkg;
    if (typeof pkg !== "string" || !HEX.test(pkg) || pkg.length >= 4096) return;
    othersR1[String(s + 1)] = pkg;
  }
  const out = JSON.parse(dkg.round2Output() || dkg.round2(JSON.stringify(othersR1))) as Record<string, string>;
  await postRound2(p, items, out);
}

/**
 * Advances this member's side of the key setup as far as the relay's state allows. Safe to call
 * repeatedly. `dkg` is this page's `WasmDkg`, restored from its saved state after a reload. For a vault
 * whose shares come from the seed (`p.seeded`), a `WasmDkg.fromSeed` rebuilt on any device reproduces the
 * same round 1 package, so this same function also rebuilds a lost share from what is on the board, and
 * refuses unless the result is exactly the key this member vouched for before. The member's share signer
 * is placed in `shareSigner.current` once the key is computed.
 */
export async function stepDkg(
  p: DkgParams,
  dkg: Dkg,
  shareSigner: { current: Signer | null },
  /** Called to save `dkg.exportState()` before anything it produced is posted. */
  persist: () => Promise<void> = async () => {},
): Promise<DkgProgress> {
  const { wasm, relay, n, slot } = p;
  await persist();
  const items = (await relay.items("dkg/")) as Record<string, any>;

  // Round 1: publish mine, wait for everyone's.
  const interrupted = () =>
    new DkgError(p.seeded
      ? "Your part of this vault's key does not match this wallet's recovery phrase, so it cannot be rebuilt from it."
      : "This key setup was interrupted (the page was reloaded) and cannot be resumed. Create the vault again.");
  if (!items[r1Key(slot)]) {
    const ok = await relay.put(r1Key(slot), p.token, { pkg: dkg.round1Package(), label: p.label.slice(0, 40) });
    if (!ok) throw interrupted();
  } else if (items[r1Key(slot)].pkg !== dkg.round1Package()) {
    // Posted by an earlier page of mine whose secrets are gone.
    throw interrupted();
  }
  const r1: Record<number, string> = { [slot]: dkg.round1Package() };
  for (let s = 0; s < n; s++) {
    const item = items[r1Key(s)];
    if (s !== slot && item && typeof item.pkg === "string" && HEX.test(item.pkg) && item.pkg.length < 4096) r1[s] = item.pkg;
  }
  const haveR1 = Object.keys(r1).length;
  if (haveR1 < n) return { stage: "round1", have: haveR1, of: n, waitingOn: missing(n, (s) => s in r1) };

  // Round 2: one encrypted package for every other member.
  const othersR1 = Object.fromEntries(
    Object.entries(r1).filter(([s]) => Number(s) !== slot).map(([s, v]) => [String(Number(s) + 1), v]),
  );
  // Round 2 runs once per WasmDkg (a restored one remembers its output). It must run even when my packages
  // are already on the board (a share rebuilt from the seed), because finishing needs its secret.
  let out: Record<string, string>;
  try {
    const made = dkg.round2Output();
    out = JSON.parse(made || dkg.round2(JSON.stringify(othersR1)));
    if (!made) await persist();
  } catch (e) {
    const text = String((e as Error).message ?? e);
    throw new DkgError(text, blamed(text, n));
  }
  await postRound2(p, items, out);

  // Open what was sent to me.
  const inbox: Record<string, string> = {};
  for (let s = 0; s < n; s++) {
    if (s === slot) continue;
    const item = items[toKey(s, slot)];
    if (!item || typeof item.e !== "string" || !/^[0-9a-f]{64}$/.test(item.e) || typeof item.c !== "string") continue;
    try {
      const shared = p.wallet.vaultUnwrapSecret(item.e, wrapContext(p.vid, s, slot));
      const opened = await open<{ pkg: string }>(await aesFromShared(shared), `${p.vid}|${toKey(s, slot)}`, item.c);
      if (typeof opened.pkg !== "string" || !HEX.test(opened.pkg) || opened.pkg.length >= 4096) throw new Error("bad");
      inbox[String(s + 1)] = opened.pkg;
    } catch {
      throw new DkgError(`Member ${s + 1} sent you a share that could not be opened.`, [s]);
    }
  }
  if (Object.keys(inbox).length < n - 1) return { stage: "round2", have: Object.keys(inbox).length, of: n - 1, waitingOn: missing(n, (s) => s === slot || String(s + 1) in inbox) };

  // Round 3: check every share and proof, keep the result and sign it with the address key.
  if (!shareSigner.current) {
    let result: { groupKeyHex: string; sharesHex: string[] };
    try {
      result = JSON.parse(dkg.finish(JSON.stringify(othersR1), JSON.stringify(inbox)));
    } catch (e) {
      const text = String((e as Error).message ?? e);
      throw new DkgError(text, blamed(text, n));
    }
    // A share rebuilt from the seed must give exactly the key this member already vouched for.
    const earlier = items[doneKey(slot)] as DonePayload | undefined;
    if (earlier && (earlier.groupKeyHex !== result.groupKeyHex || JSON.stringify(earlier.sharesHex) !== JSON.stringify(result.sharesHex))) {
      throw new DkgError("The rebuilt key does not match the one this member confirmed. Do not use it.", [slot]);
    }
    shareSigner.current = wasm.WasmVaultSigner.fromSecretKeyHex(p.network, dkg.exportShare());
    if (!items[doneKey(slot)]) {
      const hash = resultHash(wasm, p, result.groupKeyHex, result.sharesHex);
      const payload: DonePayload = { groupKeyHex: result.groupKeyHex, sharesHex: result.sharesHex, hash, sig: sign(p.wallet, "bind", doneMessage(p.vid, hash)) };
      await relay.put(doneKey(slot), p.token, payload);
      items[doneKey(slot)] = payload;
    }
  }

  return stepProof(p, shareSigner.current);
}

/**
 * The last part of key setup, which needs only this member's share (so it also runs after a reload):
 * wait until every member has vouched for the same key, then publish my proof of possession.
 */
export async function stepProof(p: Omit<DkgParams, "label" | "wallet"> & { wallet?: Wallet }, signer: Signer): Promise<DkgProgress> {
  const { relay, n, slot } = p;
  const items = (await relay.items("dkg/")) as Record<string, any>;
  // Everyone must have computed the same key, each vouching with their own address key.
  const done = readDone(p, items);
  if (done.mismatch.length) throw new DkgError("Members did not end up with the same key. Do not use this vault.", done.mismatch);
  if (done.have < n) return { stage: "confirm", have: done.have, of: n, waitingOn: missing(n, (s) => !!items[doneKey(s)]) };
  // My share must be the one the agreed key lists for me.
  if (done.sharesHex[slot] !== signer.publicKeyHex) throw new DkgError("The agreed key does not list your share. Do not use this vault.", [slot]);

  // Proof of possession of my share, over the id that covers the key and every public share.
  if (!items[proofKey(slot)]) {
    const proof = JSON.parse(signer.enrollmentProofThreshold(JSON.stringify(done.sharesHex), p.m, done.groupKeyHex, p.auditPublicHex ?? "")) as SigJson;
    await relay.put(proofKey(slot), p.token, proof);
    items[proofKey(slot)] = proof;
  }
  const proofs = [...Array(n).keys()].filter((s) => items[proofKey(s)]).length;
  return proofs < n
    ? { stage: "proofs", have: proofs, of: n, waitingOn: missing(n, (s) => !!items[proofKey(s)]) }
    : { stage: "done", have: n, of: n, waitingOn: [] };
}

function readDone(p: Pick<DkgParams, "wasm" | "vid" | "network" | "m" | "n" | "addresses">, items: Record<string, any>) {
  const { wasm, n } = p;
  let have = 0;
  const mismatch: number[] = [];
  let groupKeyHex = "";
  let sharesHex: string[] = [];
  let hash = "";
  for (let s = 0; s < n; s++) {
    const d = items[doneKey(s)] as DonePayload | undefined;
    if (!d || typeof d.hash !== "string" || !Array.isArray(d.sharesHex) || d.sharesHex.length !== n || typeof d.groupKeyHex !== "string") continue;
    let genuine = false;
    try {
      genuine =
        d.hash === resultHash(wasm, p, d.groupKeyHex, d.sharesHex) &&
        wasm.verifyVaultMember(p.addresses[s], "bind", doneMessage(p.vid, d.hash), d.sig.nonceHex, d.sig.signatureHex);
    } catch {
      genuine = false;
    }
    if (!genuine) { mismatch.push(s); continue; }
    if (!hash) { hash = d.hash; groupKeyHex = d.groupKeyHex; sharesHex = d.sharesHex; }
    else if (d.hash !== hash) mismatch.push(s);
    have++;
  }
  return { have, mismatch, groupKeyHex, sharesHex };
}

/**
 * Reads the finished setup without the key generation object, so it also works after a reload.
 * `record` is set only once all n confirmations agree and all n proofs are there.
 */
export async function readThresholdSetup(p: Pick<DkgParams, "wasm" | "relay" | "vid" | "network" | "m" | "n" | "addresses" | "auditPublicHex">): Promise<Setup> {
  const { wasm, relay, n, m } = p;
  const items = (await relay.items("dkg/")) as Record<string, any>;
  const done = readDone(p, items);
  const proofSlots = [...Array(n).keys()].filter((s) => items[proofKey(s)]);
  const agreed = done.sharesHex.length === n && done.mismatch.length === 0 && done.have === n;
  const members: MemberInfo[] = agreed
    ? done.sharesHex.map((publicKeyHex, s) => ({
        publicKeyHex,
        label: String(items[r1Key(s)]?.label ?? "").slice(0, 40),
        slot: s,
        fingerprint: fingerprintOf(wasm, publicKeyHex),
      }))
    : [];
  let record: string | null = null;
  if (members.length === n && proofSlots.length === n) {
    record = JSON.stringify({
      kind: POLICY_KIND,
      network: p.network,
      threshold: m,
      members: members.map((x) => ({ publicKeyHex: x.publicKeyHex })),
      groupKeyHex: done.groupKeyHex,
      ...(p.auditPublicHex ? { auditKeyHex: p.auditPublicHex } : {}),
      proofs: members.map((x) => items[proofKey(x.slot)]),
    });
  }
  return { members, joined: members.length, proofs: proofSlots.length, record, proofSlots };
}

/**
 * On a new mailbox for a vault whose key already exists (the vault moved off its board), confirms that key
 * again: the same group key and public shares, signed again with the address key, exactly as at the end of
 * key setup. Nothing is generated. Refused unless this member's own share is the one listed for it, so a
 * member never vouches for a key it cannot sign for. The proof of possession follows through `stepProof`.
 */
export async function vouchForKnownKey(
  p: Pick<DkgParams, "wasm" | "wallet" | "relay" | "token" | "vid" | "network" | "m" | "n" | "slot">,
  signer: Signer,
  known: { groupKeyHex: string; sharesHex: string[] },
): Promise<void> {
  if (known.sharesHex.length !== p.n || known.sharesHex[p.slot] !== signer.publicKeyHex) {
    throw new DkgError("Your share does not belong to this vault's key, so you cannot confirm it.", [p.slot]);
  }
  const items = (await p.relay.items("dkg/")) as Record<string, any>;
  if (items[doneKey(p.slot)]) return;
  const hash = resultHash(p.wasm, p, known.groupKeyHex, known.sharesHex);
  const payload: DonePayload = { groupKeyHex: known.groupKeyHex, sharesHex: known.sharesHex, hash, sig: sign(p.wallet, "bind", doneMessage(p.vid, hash)) };
  await p.relay.put(doneKey(p.slot), p.token, payload);
}
