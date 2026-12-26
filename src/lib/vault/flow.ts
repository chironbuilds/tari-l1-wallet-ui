// The vault protocol driver. Pure of React and of the DOM so it can be tested headlessly.
//
// Trust model: the relay is an untrusted mailbox. Nothing read from it is acted on until the WASM
// signer has verified it cryptographically (commitment signatures, DH proofs, the proposal against
// the session terms, the recipient's receipt). The only decisions the relay can influence are
// liveness ones: whether and when a step happens.
import type * as Wasm from "@chironbuilder/tari-l1-wasm";
import { b64uToBytes, importSecretKey, newSecretKey, randomHex, sha256OfHex } from "./crypto";
import type { VaultRelay } from "./relay";
import { bindMessage } from "./membership";

export type WasmModule = typeof Wasm;
export type Signer = InstanceType<WasmModule["WasmVaultSigner"]>;

export const POLICY_KIND = "outruna-tari-vault-policy-v1";

/** The vault's audit key pair (docs section 15.2). The secret reads amounts and can do nothing else. */
export interface AuditKeys {
  secretHex: string;
  publicHex: string;
}

/** Every member derives the same pair from the sealing key `K` (base64url) and the vault id. */
export function deriveAudit(wasm: WasmModule, network: string, vid: string, sealingKeyB64: string): AuditKeys {
  const keyHex = Array.from(b64uToBytes(sealingKeyB64), (b) => b.toString(16).padStart(2, "0")).join("");
  return JSON.parse(wasm.deriveVaultAudit(network, keyHex, vid)) as AuditKeys;
}

export interface MemberInfo {
  publicKeyHex: string;
  label: string;
  /** The relay slot (invite number) this member joined through. */
  slot: number;
  fingerprint: string;
}

export interface Setup {
  /** Members in protocol order: ascending public key. Index here is the policy member index. */
  members: MemberInfo[];
  joined: number;
  proofs: number;
  /** The full, proof-carrying policy record once every member has confirmed. */
  record: string | null;
  /** Slots whose enrolment proof is already published. */
  proofSlots: number[];
  /** True while the vault key has not reached this member yet (the creator publishes it). */
  waitingForKey?: boolean;
}

interface PubItem { publicKeyHex: string; label: string; bind?: SigJson }
type SigJson = { nonceHex: string; signatureHex: string };

const slotKey = (prefix: string, slot: number, leaf: string) => `${prefix}/slot${slot}/${leaf}`;

/**
 * `addresses` are the members the creator listed. A member's key is accepted only with a signature
 * from that member's own address key, so nobody (the creator included) can seat a key of their own
 * choosing in someone else's place.
 */
export async function readSetup(
  wasm: WasmModule,
  relay: VaultRelay,
  m: number,
  n: number,
  network: string,
  addresses: string[],
  auditPublicHex?: string,
): Promise<Setup> {
  const items = await relay.items("setup/");
  const pubs: { slot: number; pub: PubItem }[] = [];
  const proofs = new Map<number, SigJson>();
  for (const [key, value] of Object.entries(items)) {
    const match = /^setup\/slot(\d+)\/(pub|proof)$/.exec(key);
    if (!match) continue;
    const slot = Number(match[1]);
    if (slot >= n) continue;
    if (match[2] === "pub") {
      const pub = value as PubItem;
      if (typeof pub?.publicKeyHex === "string" && /^[0-9a-f]{64}$/.test(pub.publicKeyHex) && boundTo(wasm, relay.vid, addresses[slot], slot, pub)) {
        pubs.push({ slot, pub });
      }
    } else {
      proofs.set(slot, value as SigJson);
    }
  }
  pubs.sort((a, b) => (a.pub.publicKeyHex < b.pub.publicKeyHex ? -1 : 1));
  const members: MemberInfo[] = pubs.map(({ slot, pub }) => ({
    publicKeyHex: pub.publicKeyHex,
    label: String(pub.label ?? "").slice(0, 40),
    slot,
    fingerprint: fingerprintOf(wasm, pub.publicKeyHex),
  }));
  let record: string | null = null;
  const distinct = new Set(members.map((x) => x.publicKeyHex)).size === members.length;
  if (members.length === n && distinct && members.every((x) => proofs.has(x.slot))) {
    record = JSON.stringify({
      kind: POLICY_KIND,
      network,
      threshold: m,
      members: members.map((x) => ({ publicKeyHex: x.publicKeyHex })),
      ...(auditPublicHex ? { auditKeyHex: auditPublicHex } : {}),
      proofs: members.map((x) => proofs.get(x.slot)),
    });
  }
  return { members, joined: members.length, proofs: proofs.size, record, proofSlots: [...proofs.keys()] };
}

function boundTo(wasm: WasmModule, vid: string, address: string | undefined, slot: number, pub: PubItem): boolean {
  const b = pub.bind;
  if (!address || !b || !/^[0-9a-f]{64}$/.test(String(b.nonceHex)) || !/^[0-9a-f]{64}$/.test(String(b.signatureHex))) return false;
  try {
    return wasm.verifyVaultMember(address, "bind", bindMessage(vid, slot, pub.publicKeyHex), b.nonceHex, b.signatureHex);
  } catch {
    return false;
  }
}

/** A short, stable identifier for comparing keys out of band (matches the signer's own). */
export function fingerprintOf(_wasm: WasmModule, publicKeyHex: string): string {
  // Same construction as the signer's `fingerprint`: first 8 hex of blake2b-256(public key bytes).
  return _wasm.blake2b256Hex(hexBytes(publicKeyHex)).slice(0, 8);
}

function hexBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function postMyPub(
  relay: VaultRelay,
  token: string,
  slot: number,
  signer: Signer,
  label: string,
  bind: SigJson,
) {
  await relay.put(slotKey("setup", slot, "pub"), token, { publicKeyHex: signer.publicKeyHex, label: label.slice(0, 40), bind });
}

/** Published once every member's key has been checked against their address. */
export async function postMyProof(relay: VaultRelay, token: string, slot: number, signer: Signer, setup: Setup, m: number, auditPublicHex?: string) {
  const members = JSON.stringify(setup.members.map((x) => x.publicKeyHex));
  const proof = JSON.parse(
    auditPublicHex ? signer.enrollmentProofWithAudit(members, m, auditPublicHex) : signer.enrollmentProof(members, m),
  ) as SigJson;
  await relay.put(slotKey("setup", slot, "proof"), token, proof);
}

/** Verifies the finished record (every proof of possession) and binds the signer to its slot. */
export function bindSigner(signer: Signer, setup: Setup, auditSecretHex?: string): number {
  if (!setup.record) throw new Error("the group is not complete yet");
  const index = setup.members.findIndex((x) => x.publicKeyHex === signer.publicKeyHex);
  if (index < 0) throw new Error("your key is not part of this group");
  signer.bind(setup.record, index);
  // `bind` clears any earlier secret, so it is set after it. Without it this signer refuses any
  // payment that has change (fail closed).
  if (auditSecretHex) signer.setAuditSecret(auditSecretHex);
  return index;
}

// ---------------------------------------------------------------------------------------------
// Deposits

export interface Deposit {
  id: string;
  outputJson: string;
  inputMaskHex: string;
  valueMicro: string;
  fundedAt: number;
  /** The funding transaction's kernel signature or any note the funder wants to attach. */
  note?: string;
}

export async function postDeposit(relay: VaultRelay, token: string, deposit: Omit<Deposit, "id">): Promise<Deposit> {
  const id = randomHex(8);
  const full: Deposit = { id, ...deposit };
  await relay.put(`dep/${id}`, token, full);
  return full;
}

/** Deposits this member is funding whose records are not on the mailbox yet. Kept in this browser, sealed (shares.ts). */
export interface FundingStore {
  list(): Promise<Deposit[]>;
  save(d: Deposit): Promise<void>;
  remove(id: string): Promise<void>;
}

const FUNDING_KEEP_MS = 30 * 24 * 3600_000;

/**
 * Sends money to the vault without ever holding the only copy of its record in memory. The record (without it a
 * vault that has no audit key cannot spend the deposit) is saved before `send` runs. An accepted deposit is posted
 * at once. After any other outcome the record stays: a lost answer, or a refusal from a second endpoint after a
 * first one took the transaction, does not prove the money did not move. `settleFundings` posts it once it is mined.
 */
export async function fundVault(
  ctx: VaultCtx,
  store: FundingStore,
  built: Omit<Deposit, "id">,
  send: () => Promise<{ accepted: boolean; result: string }>,
): Promise<{ status: "recorded" | "unrecorded" | "refused" | "unknown"; detail: string }> {
  const d: Deposit = { id: randomHex(8), ...built };
  if (!ctx.setup.record || !depositValid(ctx.wasm, ctx.setup.record, d)) throw new Error("the deposit was not built correctly; nothing was sent");
  await store.save(d);
  let out: { accepted: boolean; result: string };
  try {
    out = await send();
  } catch (e) {
    return { status: "unknown", detail: e instanceof Error ? e.message : String(e) };
  }
  if (!out.accepted) return { status: "refused", detail: out.result };
  try {
    await ctx.relay.put(`dep/${d.id}`, ctx.token, d);
  } catch (e) {
    return { status: "unrecorded", detail: e instanceof Error ? e.message : String(e) };
  }
  await store.remove(d.id);
  return { status: "recorded", detail: "" };
}

/**
 * Posts the saved records of deposits that are on the chain, and forgets those the chain has not seen for 30 days.
 * One that fails is kept for the next run. Returns how many were posted. (`put` is write-once: a record that did
 * arrive the first time is not written twice.)
 */
export async function settleFundings(ctx: VaultCtx, store: FundingStore): Promise<number> {
  let n = 0;
  for (const d of await store.list()) {
    try {
      const mined = await depositMined(ctx, d);
      if (mined) {
        await ctx.relay.put(`dep/${d.id}`, ctx.token, d);
        await store.remove(d.id);
        n++;
      } else if (mined === false && Date.now() - d.fundedAt > FUNDING_KEEP_MS) {
        await store.remove(d.id);
      }
    } catch {
      /* kept; tried again on the next run */
    }
  }
  return n;
}

/**
 * Whether a deposit record is one this vault can spend: the right shape, stored under its own id when `key` is
 * given, and checked by the wasm (the output is under the vault's script and the mask opens its commitment to
 * exactly the stated value). Any member can write a deposit record, so nothing else is counted, shown, kept in a
 * recovery kit or backup, or carried to a new mailbox: a made-up record would inflate the balance, and one
 * reusing a real deposit's id would replace that deposit's mask in everyone's copies.
 */
export function depositValid(wasm: WasmModule, record: string, d: unknown, key?: string): d is Deposit {
  const x = d as Partial<Deposit> | null;
  if (!x || typeof x !== "object" || typeof x.id !== "string" || !/^(?:chg-)?[0-9a-f]{8,64}$/.test(x.id)) return false;
  if (key !== undefined && key !== `dep/${x.id}`) return false;
  if (typeof x.outputJson !== "string" || typeof x.inputMaskHex !== "string" || !/^[0-9a-f]{64}$/.test(x.inputMaskHex)) return false;
  if (typeof x.valueMicro !== "string" || !/^[1-9]\d{0,19}$/.test(x.valueMicro) || BigInt(x.valueMicro) > 0xffffffffffffffffn) return false;
  if (!Number.isFinite(x.fundedAt)) return false;
  try {
    return wasm.vaultDepositValid(record, x.outputJson, x.inputMaskHex, BigInt(x.valueMicro)) === true;
  } catch {
    return false;
  }
}

/** The vault's deposit records that pass `depositValid`, oldest first. */
export async function listDeposits(ctx: Pick<VaultCtx, "relay" | "wasm" | "setup">): Promise<Deposit[]> {
  const record = ctx.setup.record;
  if (!record) return [];
  const items = await ctx.relay.items("dep/");
  return Object.entries(items)
    .filter((entry): entry is [string, Deposit] => depositValid(ctx.wasm, record, entry[1], entry[0]))
    .map(([, d]) => d)
    .sort((a, b) => a.fundedAt - b.fundedAt);
}

// ---------------------------------------------------------------------------------------------
// Sweeps

export interface SweepMeta {
  sid: string;
  depositId: string;
  /** The session JSON every signer will be shown and sign; terms are read from here, nowhere else. */
  session: string;
  /** Secret assembler nonces: group secret, readable only with the vault key. */
  nonces: string;
  receiptKey: string;
  createdBy: number;
  createdAt: number;
}

export interface SessionTerms {
  recipient: string;
  amountMicro: bigint;
  feeMicro: bigint;
  /** Returned to the vault as a new deposit (0 when the whole deposit is paid out). */
  changeMicro: bigint;
  quorum: number[];
  attemptHex: string;
  network: string;
  /** The payment goes ahead without the recipient wallet's receipt (part of the signed session). */
  receiptWaived: boolean;
}

export function parseTerms(session: string): SessionTerms {
  const s = JSON.parse(session) as Record<string, unknown>;
  return {
    recipient: String(s.recipient),
    amountMicro: BigInt(String(s.amountMicro)),
    feeMicro: BigInt(String(s.feeMicro)),
    changeMicro: s.changeMicro === undefined ? 0n : BigInt(String(s.changeMicro)),
    quorum: (s.quorum as number[]).map(Number),
    attemptHex: String(s.attemptHex),
    network: String(s.network),
    receiptWaived: s.receiptWaived === true,
  };
}

export interface RecipientLink {
  vid: string;
  sid: string;
  /** Lets the recipient (and nobody else) write the receipt. */
  receiptToken: string;
  /** Decrypts the payment request the recipient is asked to confirm. */
  receiptKey: string;
}

export interface NewSweepParams {
  deposit: Deposit;
  recipient: string;
  amountMicro: bigint;
  feeMicro: bigint;
  /** Policy member indexes of the signers, any `m` of them, ascending. */
  quorum: number[];
}

export interface VaultCtx {
  wasm: WasmModule;
  relay: VaultRelay;
  vid: string;
  network: string;
  m: number;
  n: number;
  slot: number;
  token: string;
  signer: Signer;
  setup: Setup;
  myIndex: number;
  /** Present when the vault carries an audit key. */
  audit?: AuditKeys;
  tipHeight: () => Promise<number>;
  submit: (txJson: string) => Promise<{ accepted: boolean; result: string }>;
  /**
   * Whether the chain has an output with this hash (mined, spent or not). Throws if the node cannot
   * say. Used to tell a deposit that is not mined yet from one already spent, and a payment that is
   * already in a block from one the network refused.
   */
  onChain?: (outputHashHex: string) => Promise<boolean>;
  /**
   * Deposits this browser itself found spent by something else (its own send was refused and the
   * chain shows the payment's output is not there). Another member's record of it is not enough to
   * stop counting a deposit, so a member cannot hide one from the others.
   */
  spent?: { has: (depositId: string) => boolean; add: (depositId: string) => void };
  /**
   * Payments this browser itself knows were sent: its own send was accepted, or it found one of the final
   * transaction's outputs on chain. Any member can write a record saying the network accepted a payment, so
   * with chain access (`onChain`) such a record alone does not make a payment "published".
   */
  confirmed?: { has: (sid: string) => boolean; add: (sid: string) => void };
  /** The sweep the signer's in-memory round state belongs to. */
  activeSid?: string;
  /**
   * Where this member's signing progress for each payment is kept between visits (sealed). With it a
   * payment no longer needs every approver online at once. Without it the round lives in memory only.
   */
  rounds?: RoundStore;
}

/** A signer's saved round for one payment: `exportRound`'s record, and the partial once signed. */
export interface RoundRecord {
  round: string;
  partial?: string;
  /** The gate signatures this member is about to sign over, saved before signing (see step 6 of advanceSweep). */
  gates?: string;
}

export interface RoundStore {
  load(sid: string): Promise<RoundRecord | null>;
  save(sid: string, record: RoundRecord): Promise<void>;
  remove(sid: string): Promise<void>;
}

// One signing step at a time per vault: the signer object is shared by every payment of the vault, and
// another tab of the same wallet must not act on a round between this tab's loading and saving it.
const inTab = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(name: string, run: () => Promise<T>): Promise<T> {
  const before = inTab.get(name) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(() => {
    const locks = (globalThis as { navigator?: { locks?: { request: (n: string, f: () => Promise<T>) => Promise<T> } } }).navigator?.locks;
    return locks ? locks.request(name, run) : run();
  });
  inTab.set(name, mine);
  try {
    return await mine;
  } finally {
    if (inTab.get(name) === mine) inTab.delete(name);
  }
}

/** Builds the signing session for a payment and its secret nonces, without writing anything. */
function buildSession(ctx: VaultCtx, p: NewSweepParams, sid: string, receiptKey: string, waiveReceipt = false): SweepMeta {
  if (!ctx.setup.record) throw new Error("the group is not complete yet");
  const attempt = randomHex(32);
  const deposit = BigInt(p.deposit.valueMicro);
  if (p.amountMicro <= 0n || p.feeMicro <= 0n || p.amountMicro + p.feeMicro > deposit) {
    throw new Error("the payment and fee are larger than the deposit");
  }
  const changeMicro = deposit - p.amountMicro - p.feeMicro;
  const assembler = ctx.wasm.WasmVaultAssembler.withChange(
    ctx.setup.record,
    JSON.stringify(p.quorum),
    attempt,
    p.deposit.outputJson,
    p.recipient,
    p.amountMicro,
    p.feeMicro,
    changeMicro,
  );
  let session: string;
  let nonces: string;
  try {
    if (waiveReceipt) assembler.waiveReceipt();
    session = assembler.sessionJson();
    nonces = assembler.exportNonces();
  } finally {
    assembler.free();
  }
  return { sid, depositId: p.deposit.id, session, nonces, receiptKey, createdBy: ctx.slot, createdAt: Date.now() };
}

export async function createSweep(ctx: VaultCtx, p: NewSweepParams): Promise<{ sid: string; link: RecipientLink }> {
  const sid = randomHex(8);
  const receiptToken = randomHex(32);
  const receiptKey = newSecretKey();
  const meta = buildSession(ctx, p, sid, receiptKey);
  // The receipt authority is registered first so the recipient can answer as soon as a proposal exists.
  await ctx.relay.putRaw(`r/${sid}/auth`, ctx.token, await sha256OfHex(receiptToken));
  await ctx.relay.put(`sweep/${sid}/meta`, ctx.token, meta);
  return { sid, link: { vid: ctx.vid, sid, receiptToken, receiptKey } };
}

export type Phase =
  | "collecting"
  | "revealing"
  | "proposing"
  | "awaiting-receipt"
  | "review"
  | "signing"
  | "assembling"
  | "ready"
  | "published"
  | "cancelled";

/**
 * One attempt to send a payment's final transaction, as a member's wallet recorded it.
 * `depositSpent`: the network refused it because the deposit is already spent, and the payment's own
 * output is not on chain, so something else spent it (an older copy of the vault's records, such as a
 * stale backup, can offer a deposit that is gone). `depositNotMined`: the chain has never seen the deposit.
 */
export interface SendRecord {
  accepted: boolean;
  result: string;
  at: number;
  depositSpent?: boolean;
  depositNotMined?: boolean;
}

export interface SweepView {
  sid: string;
  meta: SweepMeta;
  terms: SessionTerms;
  phase: Phase;
  /** Per quorum position, in quorum order. */
  commits: (string | null)[];
  reveals: (string | null)[];
  gates: (string | null)[];
  partials: (string | null)[];
  proposal: string | null;
  receipt: string | null;
  finalTx: string | null;
  /** The send record to show: an accepted one if any member reported one, else the newest refusal. An accepted
   *  record is a member's report; `phase` is "published" only once this browser confirmed it (see VaultCtx.confirmed). */
  published: SendRecord | null;
  /** The newest refused send, if any (shown even while a member's "accepted" report is pending). */
  refused: SendRecord | null;
  /** When any member last tried to send the final transaction (ms), 0 if never. */
  lastSendAt: number;
  /** Position of this member in the quorum, or null if it is not a signer for this sweep. */
  myPosition: number | null;
  mine: { committed: boolean; revealed: boolean; approved: boolean; signed: boolean };
  /** True when this browser holds the signer's in-memory round state for the sweep. */
  live: boolean;
}

const asString = (v: unknown): string | null => (typeof v === "string" ? v : v == null ? null : JSON.stringify(v));

/** Items are stored as parsed JSON; the wasm API takes JSON text. */
const text = (v: unknown): string | null => (v == null ? null : typeof v === "string" ? v : JSON.stringify(v));

export async function listSweepIds(relay: VaultRelay): Promise<string[]> {
  const raw = await relay.rawItems("sweep/");
  const ids = new Set<string>();
  for (const key of Object.keys(raw)) {
    const match = /^sweep\/([0-9a-f]{16})\/meta$/.exec(key);
    if (match) ids.add(match[1]);
  }
  return [...ids];
}

/** Slots whose cancel record counts: the member who asked for the payment and the members signing it. */
function cancelAuthority(ctx: VaultCtx, requesterSlot: number, quorum: number[] | null): Set<number> {
  const allowed = new Set<number>([requesterSlot]);
  for (const index of quorum ?? []) {
    const member = ctx.setup.members[index];
    if (member) allowed.add(member.slot);
  }
  return allowed;
}

function cancelledBy(items: Record<string, unknown>, sid: string, allowed: Set<number>): boolean {
  for (const slot of allowed) if (items[`sweep/${sid}/slot${slot}/cancel`]) return true;
  return false;
}

// Payments confirmed sent in this page's lifetime, for contexts without a `confirmed` store; and when each
// unconfirmed report was last checked against the chain, so open pages do not ask the node on every read.
const sentHere = new Set<string>();
const lastSentCheck = new Map<string, number>();
// Per confirmed-sent store (one per browser and vault), so the throttle belongs to the browser that keeps it.
const lastSentCheckBy = new WeakMap<object, Map<string, number>>();
function sentChecks(ctx: VaultCtx): Map<string, number> {
  if (!ctx.confirmed) return lastSentCheck;
  let m = lastSentCheckBy.get(ctx.confirmed);
  if (!m) lastSentCheckBy.set(ctx.confirmed, (m = new Map()));
  return m;
}
// When this page first read each send record. A record's time is the earlier of this and the writer's `at`: the
// writer can make it earlier, never later, so a time in the future cannot hold back automatic sending.
const firstSeen = new Map<string, number>();
function seenAt(ctx: VaultCtx, key: string): number {
  const k = `${ctx.vid}/${key}`;
  let t = firstSeen.get(k);
  if (t === undefined) {
    t = Date.now();
    firstSeen.set(k, t);
  }
  return t;
}
const SENT_CHECK_MS = 20_000;
/** How long an unconfirmed "accepted" report pauses automatic sending (the payment may be waiting for a block). */
export const REPORTED_SEND_PAUSE_MS = 10 * 60_000;

function knownSent(ctx: VaultCtx, sid: string): boolean {
  return ctx.confirmed ? ctx.confirmed.has(sid) : sentHere.has(`${ctx.vid}/${sid}`);
}

function markSent(ctx: VaultCtx, sid: string): void {
  if (ctx.confirmed) ctx.confirmed.add(sid);
  else sentHere.add(`${ctx.vid}/${sid}`);
}

/** Whether one of the final transaction's outputs is on chain: true, false, or null if the node could not say. */
async function finalOnChain(ctx: VaultCtx, finalTx: string): Promise<boolean | null> {
  if (!ctx.onChain) return null;
  try {
    const outputs = (JSON.parse(finalTx) as { body?: { outputs?: unknown[] } }).body?.outputs;
    if (!Array.isArray(outputs) || outputs.length === 0) return null;
    for (const o of outputs) if (await ctx.onChain(ctx.wasm.vaultOutputHash(ctx.network, JSON.stringify(o)))) return true;
    return false;
  } catch {
    return null;
  }
}

const sameList = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export async function readSweep(ctx: VaultCtx, sid: string): Promise<SweepView | null> {
  const { items, times } = await ctx.relay.itemsTimed(`sweep/${sid}/`);
  const meta = items[`sweep/${sid}/meta`] as SweepMeta | undefined;
  if (!meta || meta.sid !== sid) return null;
  const terms = parseTerms(meta.session);
  const slots = terms.quorum.map((index) => ctx.setup.members[index]?.slot);
  if (slots.some((s) => s === undefined)) return null;
  // A session that belongs to a payment request is only valid if its quorum is exactly the first m
  // members to join, by the relay's clock, and it spends the deposit the request named. Any member
  // can write the session item, so this is what stops one from choosing the quorum.
  const request = await loadRequest(ctx, sid);
  if (request) {
    const expected = expectedQuorum(request.joins, ctx.m);
    if (!expected || !sameList(terms.quorum, expected) || meta.depositId !== request.terms.depositId) return null;
    // Nor may it drop the recipient's receipt the request asked for, or take the receipt from anywhere else.
    if (terms.receiptWaived !== (request.terms.requireReceipt !== true) || meta.receiptKey !== request.terms.receiptKey) return null;
  }
  const requesterSlot = request ? request.terms.createdBy : meta.createdBy;
  const at = (leaf: string) => slots.map((slot) => text(items[`sweep/${sid}/slot${slot}/${leaf}`]));
  const commits = at("commit");
  const reveals = at("reveal");
  const gates = at("gate");
  const partials = at("partial");
  const proposal = text(items[`sweep/${sid}/proposal`]);
  const finalTx = text(items[`sweep/${sid}/final`]);

  const receiptCrypto = await importSecretKey(meta.receiptKey);
  const receipt = proposal ? text(await ctx.relay.get(`r/${sid}/receipt`, receiptCrypto)) : null;

  let published: SweepView["published"] = null;
  let refused: SendRecord | null = null;
  let lastSendAt = 0;
  for (const [key, value] of Object.entries(items)) {
    if (!key.startsWith(`sweep/${sid}/pub-`)) continue;
    const p = value as SendRecord;
    if (!p || typeof p !== "object") continue;
    // Nothing can have been sent before the final transaction existed: a record from then is noise. The order is
    // the relay's (or board's) own, not the writer's.
    if (!finalTx) continue;
    const finalOrder = times[`sweep/${sid}/final`];
    if (Number.isFinite(times[key]) && Number.isFinite(finalOrder) && times[key] < finalOrder) continue;
    const at = Math.min(Number.isFinite(p.at) ? p.at : 0, seenAt(ctx, key));
    lastSendAt = Math.max(lastSendAt, at);
    const rec: SendRecord = {
      accepted: p.accepted === true,
      result: typeof p.result === "string" ? p.result.slice(0, 200) : "",
      at,
      ...(p.depositSpent === true ? { depositSpent: true } : {}),
      ...(p.depositNotMined === true ? { depositNotMined: true } : {}),
    };
    // An accepted send wins; otherwise the newest refusal is the one to show.
    if (rec.accepted) {
      // The earliest report: later ones (from anyone) do not extend the pause on automatic sending.
      if (!published?.accepted || rec.at < published.at) published = rec;
    } else {
      if (!refused || rec.at >= refused.at) refused = rec;
      if (!published || (!published.accepted && rec.at >= published.at)) published = rec;
    }
  }

  // A member's "accepted" record is a claim. With chain access it counts once this browser has seen one of the
  // final transaction's outputs on chain (checked at most every SENT_CHECK_MS) or sent it itself.
  let sent = false;
  if (finalTx && published?.accepted) {
    sent = !ctx.onChain || knownSent(ctx, sid);
    const key = `${ctx.vid}/${sid}`;
    const checks = sentChecks(ctx);
    if (!sent && Date.now() - (checks.get(key) ?? 0) >= SENT_CHECK_MS) {
      checks.set(key, Date.now());
      if ((await finalOnChain(ctx, finalTx)) === true) {
        markSent(ctx, sid);
        sent = true;
      }
    }
  }

  const full = (xs: (string | null)[]) => xs.every((x) => x !== null);
  let phase: Phase = "collecting";
  if (sent) phase = "published";
  else if (finalTx) phase = "ready";
  else if (full(partials)) phase = "assembling";
  else if (full(gates)) phase = "signing";
  else if (proposal && (receipt || terms.receiptWaived)) phase = "review";
  else if (proposal) phase = "awaiting-receipt";
  else if (full(reveals)) phase = "proposing";
  else if (full(commits)) phase = "revealing";

  // A cancel record only counts while nothing irrevocable exists: once the fully signed transaction
  // has been assembled it could still be broadcast by anyone holding it, so it is not shown as cancelled.
  if (cancelledBy(items, sid, cancelAuthority(ctx, requesterSlot, terms.quorum)) && !finalTx) phase = "cancelled";

  const myPosition = terms.quorum.indexOf(ctx.myIndex);
  const pos = myPosition >= 0 ? myPosition : null;
  return {
    sid,
    meta,
    terms,
    phase,
    commits,
    reveals,
    gates,
    partials,
    proposal,
    receipt,
    finalTx,
    published,
    refused,
    lastSendAt,
    myPosition: pos,
    mine: {
      committed: pos !== null && commits[pos] !== null,
      revealed: pos !== null && reveals[pos] !== null,
      approved: pos !== null && gates[pos] !== null,
      signed: pos !== null && partials[pos] !== null,
    },
    live: ctx.activeSid === sid,
  };
}

export interface AdvanceOptions {
  /** The member pressed "join": start (or continue) signing this sweep. Never implied. */
  join?: boolean;
  /** The member read the reviewed terms and pressed "approve". Never implied. */
  approve?: boolean;
  /**
   * With `approve`: the terms the member agreed to. The signer's own review of the proposal must match
   * them exactly or nothing is approved; this is what lets "approve" be one click.
   */
  expect?: { recipient: string; amountMicro: bigint; feeMicro: bigint };
  /** Help finish the sweep: build the proposal, assemble the final transaction. */
  assemble?: boolean;
  /** Broadcast the finished transaction. */
  publish?: boolean | "auto";
}

/** A deposit by id: either recorded on the relay, or the change of an earlier published payment. */
export async function resolveDeposit(ctx: VaultCtx, depositId: string): Promise<Deposit | null> {
  const stored = async () => {
    const d = await ctx.relay.get<Deposit>(`dep/${depositId}`);
    return ctx.setup.record && depositValid(ctx.wasm, ctx.setup.record, d, `dep/${depositId}`) ? d : null;
  };
  if (!depositId.startsWith("chg-")) return stored();
  const parent = await readSweep(ctx, depositId.slice(4));
  const derived = parent ? changeDepositOf(ctx, parent) : null;
  if (derived) return derived;
  // The payment's records are gone (relay data lost, a new board): a backup restore puts the change back as
  // an ordinary deposit record. Like any deposit record it is checked against the chain when spent.
  const kept = await stored();
  if (!kept && parent?.phase === "ready" && parent.published?.accepted) {
    throw new Error("this payment spends the change of an earlier payment that this wallet has not yet seen in a block; it carries on once that payment is mined");
  }
  return kept;
}

/** The change of a payment as a new vault deposit; only once that payment was accepted by the network. */
export function changeDepositOf(ctx: VaultCtx, view: SweepView): Deposit | null {
  if (view.terms.changeMicro === 0n || view.phase !== "published" || !view.finalTx) return null;
  const asm = ctx.wasm.WasmVaultAssembler.restore(ctx.setup.record!, view.meta.session, view.meta.nonces);
  try {
    const out = asm.changeDeposit(view.finalTx);
    if (!out) return null;
    const parsed = JSON.parse(out) as { outputJson: string; inputMaskHex: string; valueMicro: string };
    return { id: `chg-${view.sid}`, outputJson: parsed.outputJson, inputMaskHex: parsed.inputMaskHex, valueMicro: parsed.valueMicro, fundedAt: view.published?.at ?? view.meta.createdAt, note: "change" };
  } finally {
    asm.free();
  }
}

async function depositFor(ctx: VaultCtx, view: SweepView): Promise<Deposit> {
  const dep = await resolveDeposit(ctx, view.meta.depositId);
  if (!dep) throw new Error("the deposit for this payment is missing");
  return dep;
}

/** Binds the signer afresh (clearing round state) and gives it the audit secret again, as `bind` clears it. */
function rebind(ctx: VaultCtx) {
  ctx.signer.bind(ctx.setup.record!, ctx.myIndex);
  if (ctx.audit) ctx.signer.setAuditSecret(ctx.audit.secretHex);
}

function restoreAssembler(ctx: VaultCtx, view: SweepView, dep: Deposit) {
  const asm = ctx.wasm.WasmVaultAssembler.restore(ctx.setup.record!, view.meta.session, view.meta.nonces);
  // Finalising re-runs the signers' review, which for an audit vault includes the change check.
  if (ctx.audit) asm.setAuditSecret(ctx.audit.secretHex);
  asm.importInputMask(dep.inputMaskHex);
  return asm;
}

/** The terms a signer is about to approve, as derived by the wasm from the proposal itself. */
export async function reviewTerms(ctx: VaultCtx, view: SweepView) {
  if (!view.proposal) return null;
  const dep = await depositFor(ctx, view);
  ctx.signer.importInputMask(dep.inputMaskHex);
  return JSON.parse(ctx.signer.review(view.meta.session, view.proposal)) as {
    recipient: string;
    amountMicro: string;
    feeMicro: string;
    quorum: number[];
    sessionIdHex: string;
    inputHashHex: string;
  };
}

/**
 * Performs every step this member is currently allowed to take and returns the refreshed view.
 * Idempotent: safe to call on a timer. Consent steps only run when the matching option is set.
 */
/** Marks a payment as cancelled for every member. Refused once the signed transaction exists. */
export async function cancelSweep(ctx: VaultCtx, sid: string): Promise<void> {
  const view = await readSweep(ctx, sid);
  if (!view && !(await readRequest(ctx, sid))) throw new Error("this payment does not exist in this vault");
  if (view && (view.finalTx || view.phase === "published")) throw new Error("this payment is already fully signed and cannot be cancelled");
  const request = await loadRequest(ctx, sid);
  const requesterSlot = request ? request.terms.createdBy : view?.meta.createdBy;
  if (requesterSlot === undefined || !cancelAuthority(ctx, requesterSlot, view ? view.terms.quorum : null).has(ctx.slot)) {
    throw new Error("only the member who asked for this payment, or a member signing it, can cancel it");
  }
  await ctx.relay.put(`sweep/${sid}/slot${ctx.slot}/cancel`, ctx.token, { at: Date.now() });
  if (ctx.activeSid === sid) {
    ctx.activeSid = undefined;
    rebind(ctx); // drops any in-flight round state and its nonces
  }
}

export async function advanceSweep(ctx: VaultCtx, sid: string, opts: AdvanceOptions = {}): Promise<SweepView> {
  return oneAtATime(`outruna-vault-round|${ctx.vid}|${ctx.slot}`, () => advanceLocked(ctx, sid, opts));
}

/** Stage order of a saved round record. */
const STAGES = ["committed", "revealed", "approved", "signed"];

async function advanceLocked(ctx: VaultCtx, sid: string, opts: AdvanceOptions): Promise<SweepView> {
  let view = await readSweep(ctx, sid);
  if (!view) throw new Error("this payment does not exist in this vault");
  if (view.phase === "cancelled" || view.phase === "published") {
    // Nothing of this round can be used again; its saved secrets go.
    if (ctx.rounds) await ctx.rounds.remove(sid);
    if (ctx.activeSid === sid) {
      ctx.activeSid = undefined;
      rebind(ctx);
    }
    return view;
  }
  const dep = await depositFor(ctx, view);
  const pos = view.myPosition;

  // My saved round for this payment (another visit, another tab). The saved copy is what counts: the
  // signer is loaded from it unless it already holds exactly that, so this tab never acts on a round
  // older than what was saved.
  let saved: RoundRecord | null = ctx.rounds ? await ctx.rounds.load(sid) : null;
  if (saved) {
    let held: string | null = null;
    if (ctx.activeSid === sid) {
      try { held = ctx.signer.exportRound(); } catch { held = null; }
    }
    if (held !== saved.round) {
      rebind(ctx);
      ctx.signer.importInputMask(dep.inputMaskHex);
      try {
        ctx.signer.importRound(saved.round);
        ctx.activeSid = sid;
      } catch {
        // Not usable (a different vault setup, or changed): treated as lost, like a reload used to be.
        rebind(ctx);
        if (ctx.activeSid === sid) ctx.activeSid = undefined;
        saved = null;
      }
    }
    view = (await readSweep(ctx, sid))!;
  }
  /** Saves the round, sealed, before anything it produced is posted. */
  const keep = async (partial?: string) => {
    saved = { round: ctx.signer.exportRound(), ...(partial ? { partial } : saved?.partial ? { partial: saved.partial } : {}) };
    if (ctx.rounds) await ctx.rounds.save(sid, saved);
  };
  /** Posts what the saved round has produced and the board does not show yet (a post that failed before). */
  const repost = async () => {
    if (!saved || pos === null) return;
    const rec = JSON.parse(saved.round) as { stage: string; commitment?: unknown; reveal?: unknown; approval?: { gate?: unknown } };
    const at = STAGES.indexOf(rec.stage);
    const key = (leaf: string) => slotKey(`sweep/${sid}`, ctx.slot, leaf);
    let posted = false;
    if (at >= 0 && rec.commitment && !view!.mine.committed) { await ctx.relay.put(key("commit"), ctx.token, rec.commitment); posted = true; }
    if (at >= 1 && rec.reveal && !view!.mine.revealed) { await ctx.relay.put(key("reveal"), ctx.token, rec.reveal); posted = true; }
    if (at >= 2 && rec.approval?.gate && !view!.mine.approved) { await ctx.relay.put(key("gate"), ctx.token, rec.approval.gate); posted = true; }
    if (at >= 3 && saved.partial && !view!.mine.signed) { await ctx.relay.put(key("partial"), ctx.token, JSON.parse(saved.partial)); posted = true; }
    if (posted) view = (await readSweep(ctx, sid))!;
  };
  // A signed round (after sign it holds no secrets) keeps the partial: from the record, never signed anew.
  if (saved && STAGES.indexOf((JSON.parse(saved.round) as { stage: string }).stage) === 3 && !saved.partial) saved = null;
  await repost();

  // 1. Join: commit to this round's nonces.
  if (opts.join && pos !== null && !view.mine.committed && !view.live) {
    rebind(ctx); // fresh, idle signer for a new round
    ctx.signer.importInputMask(dep.inputMaskHex);
    ctx.signer.beginRound(view.meta.session);
    ctx.activeSid = sid;
    await keep();
    await repost();
  }
  const live = ctx.activeSid === sid;

  // 2. Everyone committed: reveal.
  if (live && pos !== null && view.mine.committed && !view.mine.revealed && view.commits.every((c) => c !== null)) {
    ctx.signer.reveal(`[${view.commits.join(",")}]`);
    await keep();
    await repost();
  }

  // 3. Everyone revealed: any group member can build the single proposal (first writer wins).
  if (opts.assemble && !view.proposal && view.reveals.every((r) => r !== null)) {
    const asm = restoreAssembler(ctx, view, dep);
    try {
      const proposal = asm.propose(`[${view.reveals.join(",")}]`, `[${view.commits.join(",")}]`);
      await ctx.relay.put(`sweep/${sid}/proposal`, ctx.token, proposal);
    } finally {
      asm.free();
    }
    view = (await readSweep(ctx, sid))!;
  }

  // 4. A proposal exists: publish the payment request for the recipient, derived from it.
  if (opts.assemble && view.proposal && !view.terms.receiptWaived) {
    const receiptCrypto = await importSecretKey(view.meta.receiptKey);
    if (!(await ctx.relay.get(`sweep/${sid}/req`, receiptCrypto))) {
      const asm = restoreAssembler(ctx, view, dep);
      try {
        await ctx.relay.put(
          `sweep/${sid}/req`,
          ctx.token,
          {
            sessionIdHex: asm.reviewSessionId(view.proposal, dep.inputMaskHex),
            outputJson: asm.recipientOutput(view.proposal),
            recipient: view.terms.recipient,
            amountMicro: view.terms.amountMicro.toString(),
          },
          receiptCrypto,
        );
      } finally {
        asm.free();
      }
    }
  }

  // 5. Approve (explicit consent), once the recipient's receipt is in.
  const receiptOk = !!view.receipt || view.terms.receiptWaived;
  if (opts.approve && live && pos !== null && view.mine.revealed && !view.mine.approved && view.proposal && receiptOk) {
    if (opts.expect) {
      const seen = await reviewTerms(ctx, view);
      if (
        !seen ||
        seen.recipient !== opts.expect.recipient ||
        BigInt(seen.amountMicro) !== opts.expect.amountMicro ||
        BigInt(seen.feeMicro) !== opts.expect.feeMicro
      ) {
        throw new Error("This payment differs from what was requested, so it was not approved.");
      }
    }
    ctx.signer.importInputMask(dep.inputMaskHex);
    ctx.signer.approve(view.proposal, view.receipt ?? "", `[${view.reveals.join(",")}]`);
    await keep();
    await repost();
  }

  // 6. All gates in: contribute the partial signature. It is saved before it is posted, and a signed
  // round only ever posts that saved partial again.
  // The gates it signs over are saved first, and a round never signs over any others: signing twice with
  // the same one-time nonces over different gates would give away this member's key share. (Gates are
  // write-once and the partial is saved before it is posted; this holds even if those ever fail.)
  if (live && pos !== null && view.mine.approved && !view.mine.signed && !saved?.partial && view.gates.every((g) => g !== null)) {
    const gates = `[${view.gates.join(",")}]`;
    if (saved?.gates !== undefined && saved.gates !== gates) {
      throw new Error("this wallet already started signing this payment over different approvals and will not sign it again; cancel it and start a new payment");
    }
    if (ctx.rounds && saved?.gates !== gates) {
      saved = { ...(saved ?? { round: ctx.signer.exportRound() }), gates };
      await ctx.rounds.save(sid, saved);
    }
    const partial = ctx.signer.sign(gates);
    await keep(partial);
    await repost();
  }

  // 7. All partials in: anyone assembles the final transaction.
  if (opts.assemble && !view.finalTx && view.proposal && receiptOk && view.partials.every((p) => p !== null)) {
    const asm = restoreAssembler(ctx, view, dep);
    try {
      const args = [
        view.proposal,
        view.receipt ?? "",
        `[${view.gates.join(",")}]`,
        `[${view.partials.join(",")}]`,
        `[${view.reveals.join(",")}]`,
        `[${view.commits.join(",")}]`,
      ] as const;
      let tx: string;
      try {
        tx = asm.finalize(...args, BigInt(await ctx.tipHeight()));
      } catch (e) {
        // Say which member's signature did not check out, so the group can restart without them.
        throw blameFor(ctx, asm, args) ?? e;
      }
      await ctx.relay.put(`sweep/${sid}/final`, ctx.token, tx);
    } finally {
      asm.free();
    }
    view = (await readSweep(ctx, sid))!;
  }

  // 8. Broadcast. The wasm re-validates the transaction against the policy before it leaves. An automatic
  // send waits a minute after any member's earlier attempt, so open pages do not keep resending a
  // transaction the network refused; the member's own click sends at once.
  // A deposit that was not mined at the last attempt is sent again automatically once it is. A deposit
  // this browser itself found spent is not sent again by itself; another member's record that it is spent
  // is not taken on trust (any member can write one): this wallet sends once more and checks for itself.
  // A member's report that the network accepted the payment, not yet confirmed here, pauses automatic sending
  // for REPORTED_SEND_PAUSE_MS from the report, as this page first saw it (the payment may be waiting for a block); after that this wallet
  // sends again, so a false report cannot stop a payment for good. The member's own click always sends.
  const waited = Date.now() - view.lastSendAt > 60_000;
  const reportPending = !!view.published?.accepted && Date.now() - view.published.at < REPORTED_SEND_PAUSE_MS;
  const sendNow =
    opts.publish === true ||
    (opts.publish === "auto" && waited && !reportPending && !ctx.spent?.has(dep.id) &&
      (!view.published?.depositNotMined || (!!view.finalTx && (await depositMined(ctx, dep)) === true)));
  if (sendNow && view.finalTx && view.phase !== "published") {
    ctx.wasm.WasmVaultAssembler.validateFinal(ctx.setup.record!, view.finalTx, BigInt(await ctx.tipHeight()));
    const out = await ctx.submit(view.finalTx);
    const rec: SendRecord = { accepted: out.accepted, result: out.result, at: Date.now() };
    if (!out.accepted) Object.assign(rec, await whyRefused(ctx, view, dep, out.result));
    // Accepted by this wallet's own node, or found on chain: this browser knows it was sent.
    if (rec.accepted) markSent(ctx, sid);
    if (rec.depositSpent) ctx.spent?.add(dep.id);
    await ctx.relay.put(`sweep/${sid}/pub-${randomHex(4)}`, ctx.token, rec);
    view = (await readSweep(ctx, sid))!;
  }
  return view;
}

/**
 * Reads the chain to explain a refused send. The node calls a spent input ALREADY_MINED (or a double
 * spend) and an unknown one ORPHAN, and both also happen when this very payment is already in a block
 * (another member sent it and their record did not reach the board). The final transaction's outputs
 * are new and unique to it (fresh masks), so if one of them is on chain the payment went through. They
 * are read from the final transaction itself: the proposal's copy of an output lacks its finished
 * metadata signature, which is part of the hash a block records. Otherwise a spent deposit was spent by
 * something else, and an ORPHAN deposit is either not mined yet or spent. (A deposit whose funding is
 * still in the node's mempool is not refused: the node chains the payment on it, as seen on LocalNet.)
 * Any doubt (no node, a node error, an unreadable transaction) leaves the refusal as it was.
 */
async function whyRefused(ctx: VaultCtx, view: SweepView, dep: Deposit, result: string): Promise<Partial<SendRecord>> {
  if (!ctx.onChain || !view.finalTx) return {};
  const spentLike = /MINED|SPENT|DOUBLE/i.test(result);
  if (!spentLike && !/ORPHAN/i.test(result)) return {};
  try {
    const mined = await finalOnChain(ctx, view.finalTx);
    if (mined === null) return {};
    if (mined) return { accepted: true, result: "ALREADY_MINED" };
    // A member reported this payment accepted: it may be waiting in the mempool, where it conflicts with this
    // send. Do not conclude the deposit was spent by something else; the next check of the chain will tell.
    if (view.published?.accepted) return {};
    if (spentLike) return { depositSpent: true };
    return (await ctx.onChain(ctx.wasm.vaultOutputHash(ctx.network, dep.outputJson))) ? { depositSpent: true } : { depositNotMined: true };
  } catch {
    return {};
  }
}

/** Whether a deposit is in a block: true, false, or null when the node could not say. */
export async function depositMined(ctx: VaultCtx, dep: Deposit): Promise<boolean | null> {
  if (!ctx.onChain) return null;
  try {
    return await ctx.onChain(ctx.wasm.vaultOutputHash(ctx.network, dep.outputJson));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// Payment requests: "any m of n". A member proposes a payment; every member who agrees joins; the
// first m to join become the signing group. No one has to guess who will sign in advance.

export interface PaymentTerms {
  pid: string;
  depositId: string;
  recipient: string;
  amountMicro: string;
  feeMicro: string;
  receiptKey: string;
  /** Only set when the requester wants the recipient wallet to confirm first (off by default). */
  requireReceipt?: boolean;
  /** Slots that may not join this payment (members who stalled an earlier attempt). */
  exclude?: number[];
  createdBy: number;
  createdAt: number;
}

export interface RequestView {
  pid: string;
  terms: PaymentTerms;
  /** Members who joined, earliest first. Their join order decides who signs. */
  joins: { index: number; slot: number; at: number }[];
  cancelled: boolean;
  hasSession: boolean;
  iJoined: boolean;
}

export async function createPaymentRequest(
  ctx: VaultCtx,
  p: { deposit: Deposit; recipient: string; amountMicro: bigint; feeMicro: bigint; requireReceipt?: boolean; exclude?: number[] },
): Promise<{ pid: string; link: RecipientLink }> {
  const exclude = [...new Set(p.exclude ?? [])].sort((a, b) => a - b);
  if (exclude.some((x) => !Number.isInteger(x) || x < 0 || x >= ctx.n)) throw new Error("invalid member to exclude");
  if (exclude.includes(ctx.slot)) throw new Error("you cannot exclude yourself");
  if (ctx.n - exclude.length < ctx.m) throw new Error("too many members excluded: the payment could never reach the number of approvals it needs");
  const deposit = BigInt(p.deposit.valueMicro);
  if (p.amountMicro <= 0n || p.feeMicro <= 0n || p.amountMicro + p.feeMicro > deposit) {
    throw new Error("the payment and fee are larger than the deposit");
  }
  const pid = randomHex(8);
  const receiptToken = randomHex(32);
  const receiptKey = newSecretKey();
  const terms: PaymentTerms = {
    pid,
    depositId: p.deposit.id,
    recipient: p.recipient,
    amountMicro: p.amountMicro.toString(),
    feeMicro: p.feeMicro.toString(),
    receiptKey,
    ...(p.requireReceipt ? { requireReceipt: true } : {}),
    ...(exclude.length ? { exclude } : {}),
    createdBy: ctx.slot,
    createdAt: Date.now(),
  };
  await ctx.relay.putRaw(`r/${pid}/auth`, ctx.token, await sha256OfHex(receiptToken));
  await ctx.relay.put(`pay/${pid}/terms`, ctx.token, terms);
  return { pid, link: { vid: ctx.vid, sid: pid, receiptToken, receiptKey } };
}

/** The request's terms and its eligible joiners in the relay's arrival order (earliest first). */
async function loadRequest(ctx: VaultCtx, pid: string): Promise<{ terms: PaymentTerms; joins: RequestView["joins"] } | null> {
  const { items, times } = await ctx.relay.itemsTimed(`pay/${pid}/`);
  const terms = items[`pay/${pid}/terms`] as PaymentTerms | undefined;
  if (!terms || terms.pid !== pid) return null;
  const excluded = new Set(terms.exclude ?? []);
  const joins: RequestView["joins"] = [];
  for (const key of Object.keys(items)) {
    const match = /^pay\/[0-9a-f]{16}\/join\/slot(\d+)$/.exec(key);
    if (!match) continue;
    const slot = Number(match[1]);
    if (excluded.has(slot)) continue;
    const index = ctx.setup.members.findIndex((m) => m.slot === slot);
    if (index < 0) continue;
    // The joiner's own timestamp is ignored: a member could write 0 to always come first.
    joins.push({ index, slot, at: Number(times[key] ?? Number.MAX_SAFE_INTEGER) });
  }
  joins.sort((a, b) => a.at - b.at || a.slot - b.slot);
  return { terms, joins };
}

/** Policy indexes of the first m joiners, ascending, or null while fewer than m have joined. */
function expectedQuorum(joins: RequestView["joins"], m: number): number[] | null {
  return joins.length < m ? null : joins.slice(0, m).map((j) => j.index).sort((a, b) => a - b);
}

export async function readRequest(ctx: VaultCtx, pid: string): Promise<RequestView | null> {
  const request = await loadRequest(ctx, pid);
  if (!request) return null;
  const { terms, joins } = request;
  const swept = await ctx.relay.items(`sweep/${pid}/`);
  const session = swept[`sweep/${pid}/meta`] as SweepMeta | undefined;
  let quorum: number[] | null = null;
  let sessionInvalid = false;
  if (session) {
    try {
      quorum = parseTerms(session.session).quorum;
      const expected = expectedQuorum(joins, ctx.m);
      sessionInvalid = !expected || !sameList(quorum, expected) || session.depositId !== terms.depositId;
    } catch {
      sessionInvalid = true;
    }
  }
  return {
    pid,
    terms,
    joins,
    // A session with the wrong quorum can never be finished, so it is treated as cancelled and the
    // requester starts again.
    cancelled: sessionInvalid || cancelledBy(swept, pid, cancelAuthority(ctx, terms.createdBy, sessionInvalid ? null : quorum)),
    hasSession: !!session,
    iJoined: joins.some((j) => j.slot === ctx.slot),
  };
}

/** The member agrees to take part in signing this payment. This is not approval of the terms. */
export async function joinPayment(ctx: VaultCtx, pid: string): Promise<void> {
  const request = await loadRequest(ctx, pid);
  if (!request) throw new Error("this payment does not exist in this vault");
  if ((request.terms.exclude ?? []).includes(ctx.slot)) throw new Error("you were left out of this payment because an earlier attempt did not finish");
  await ctx.relay.put(`pay/${pid}/join/slot${ctx.slot}`, ctx.token, { at: Date.now() });
}

/**
 * Once m members have joined, creates the signing session for the first m of them. Any member's
 * client may do this; the session is stored write-once under the payment id, so concurrent attempts
 * collapse to a single winner. Returns true if this call created it.
 */
export async function ensureSession(ctx: VaultCtx, pid: string): Promise<boolean> {
  const req = await readRequest(ctx, pid);
  if (!req || req.cancelled || req.hasSession || req.joins.length < ctx.m) return false;
  const deposit = await resolveDeposit(ctx, req.terms.depositId);
  if (!deposit) throw new Error("the deposit for this payment is missing");
  const quorum = expectedQuorum(req.joins, ctx.m);
  if (!quorum) return false;
  const meta = buildSession(
    ctx,
    {
      deposit,
      recipient: req.terms.recipient,
      amountMicro: BigInt(req.terms.amountMicro),
      feeMicro: BigInt(req.terms.feeMicro),
      quorum,
    },
    pid,
    req.terms.receiptKey,
    req.terms.requireReceipt !== true,
  );
  return ctx.relay.put(`sweep/${pid}/meta`, ctx.token, meta);
}

/**
 * Takes every step this member has agreed to on one payment: creates the signing session once enough
 * members approved, then advances the signing round. Run when a payment is open and, for payments this
 * member already approved, in the background whenever the vault is open: with the round saved between
 * visits, approvers do not need to be online at the same time.
 *
 * Consent is never implied: `join` and `approve` only come from the member's own clicks, except that
 * approving a payment request is the consent (the wallet still refuses unless its own review of the
 * proposal matches the request exactly). A fully signed payment request is sent by whichever approver's
 * wallet gets there first; every approver agreed to it.
 */
export async function continuePayment(
  ctx: VaultCtx,
  sid: string,
  opts: { join?: boolean; approve?: boolean; publish?: boolean } = {},
): Promise<{ summary: PaymentSummary; view: SweepView | null }> {
  let current = await readPayment(ctx, sid);
  if (!current) throw new Error("this payment does not exist in this vault");
  if (!current.sweep && current.request && !current.request.cancelled && current.request.joins.length >= ctx.m) {
    await ensureSession(ctx, sid);
    current = (await readPayment(ctx, sid)) ?? current;
  }
  if (!current.sweep) return { summary: current, view: null };
  const req = current.request;
  const iJoined = !!opts.join || !!req?.iJoined;
  const view = await advanceSweep(ctx, sid, {
    assemble: true,
    join: iJoined,
    approve: req ? iJoined : !!opts.approve,
    expect: req ? { recipient: req.terms.recipient, amountMicro: BigInt(req.terms.amountMicro), feeMicro: BigInt(req.terms.feeMicro) } : undefined,
    publish: opts.publish ? true : req && iJoined ? "auto" : false,
  });
  return { summary: current, view };
}

/**
 * Deletes this member's saved signing rounds for payments that are finished: sent, or cancelled. A
 * member's own steps delete them as they go, but a payment another member sends or cancels while this
 * one is away is never stepped again here, and a round saved before its reveal still holds that
 * round's one-time secrets. They are never used again; this keeps them from staying on the device.
 * Returns how many finished payments it cleared.
 */
export async function forgetFinishedRounds(ctx: VaultCtx, payments: PaymentSummary[]): Promise<number> {
  if (!ctx.rounds) return 0;
  let n = 0;
  for (const p of payments) {
    if (!p.sweep || (p.phase !== "published" && p.phase !== "cancelled")) continue;
    try {
      await ctx.rounds.remove(p.sweep.sid); // also a record that no longer opens
      n++;
    } catch {
      /* retried on the next visit */
    }
  }
  return n;
}

export interface PaymentSummary {
  id: string;
  depositId: string;
  recipient: string;
  amountMicro: bigint;
  feeMicro: bigint;
  changeMicro: bigint;
  createdAt: number;
  phase: Phase | "gathering";
  sweep: SweepView | null;
  request: RequestView | null;
}

export async function listPaymentIds(relay: VaultRelay): Promise<string[]> {
  const raw = await relay.rawItems("");
  const ids = new Set<string>();
  for (const key of Object.keys(raw)) {
    const match = /^(?:pay\/([0-9a-f]{16})\/terms|sweep\/([0-9a-f]{16})\/meta)$/.exec(key);
    if (match) ids.add(match[1] ?? match[2]);
  }
  return [...ids];
}

export async function readPayment(ctx: VaultCtx, id: string): Promise<PaymentSummary | null> {
  const [request, sweep] = await Promise.all([readRequest(ctx, id), readSweep(ctx, id)]);
  if (sweep) {
    return {
      id,
      depositId: sweep.meta.depositId,
      recipient: sweep.terms.recipient,
      amountMicro: sweep.terms.amountMicro,
      feeMicro: sweep.terms.feeMicro,
      changeMicro: sweep.terms.changeMicro,
      createdAt: sweep.meta.createdAt,
      phase: sweep.phase,
      sweep,
      request,
    };
  }
  if (!request) return null;
  const deposit = await resolveDeposit(ctx, request.terms.depositId);
  const amount = BigInt(request.terms.amountMicro);
  const fee = BigInt(request.terms.feeMicro);
  return {
    id,
    depositId: request.terms.depositId,
    recipient: request.terms.recipient,
    amountMicro: amount,
    feeMicro: fee,
    changeMicro: deposit ? BigInt(deposit.valueMicro) - amount - fee : 0n,
    createdAt: request.terms.createdAt,
    phase: request.cancelled ? "cancelled" : "gathering",
    sweep: null,
    request,
  };
}

// ---------------------------------------------------------------------------------------------
// Recipient side

export interface PaymentRequest {
  sessionIdHex: string;
  outputJson: string;
  recipient: string;
  amountMicro: string;
}

export async function readPaymentRequest(
  relay: VaultRelay,
  link: RecipientLink,
): Promise<{ request: PaymentRequest | null; confirmed: boolean }> {
  const key = await importSecretKey(link.receiptKey);
  const request = await relay.get<PaymentRequest>(`sweep/${link.sid}/req`, key);
  const confirmed = (await relay.get(`r/${link.sid}/receipt`, key)) !== null;
  return { request, confirmed };
}

/** The recipient's wallet signs the receipt. `confirm` is `WasmWallet.confirmVaultRecipient`. */
export async function confirmPayment(
  relay: VaultRelay,
  link: RecipientLink,
  request: PaymentRequest,
  confirm: (sessionIdHex: string, recipient: string, outputJson: string, amountMicro: bigint) => string,
): Promise<void> {
  const key = await importSecretKey(link.receiptKey);
  const receipt = JSON.parse(confirm(request.sessionIdHex, request.recipient, request.outputJson, BigInt(request.amountMicro)));
  await relay.put(`r/${link.sid}/receipt`, link.receiptToken, receipt, key);
}

// Re-exports used by the UI.
export { asString };

/** A payment failed because these members' signatures did not verify. `slots` are relay slots. */
export class BadPartialError extends Error {
  constructor(readonly slots: number[], names: string[]) {
    super(`The signature from ${names.join(" and ")} did not check out, so the payment cannot be finished. Start it again without them.`);
    this.name = "BadPartialError";
  }
}

function blameFor(ctx: VaultCtx, asm: { badPartials: (...a: string[]) => string }, args: readonly string[]): BadPartialError | null {
  try {
    const bad = JSON.parse(asm.badPartials(...args)) as number[];
    if (bad.length === 0) return null;
    const members = bad.map((i) => ctx.setup.members[i]).filter(Boolean);
    return members.length ? new BadPartialError(members.map((m) => m.slot), members.map((m) => m.label || m.fingerprint)) : null;
  } catch {
    return null; // the round itself did not verify: no one can be blamed
  }
}

/**
 * Slots of quorum members that have not done the step an unfinished payment is waiting on. A
 * requester restarts the payment without them (`createPaymentRequest` with `exclude`).
 */
export function stalledSlots(ctx: VaultCtx, view: SweepView): number[] {
  const waitingOn: Record<string, (string | null)[] | undefined> = {
    collecting: view.commits,
    revealing: view.reveals,
    "awaiting-receipt": undefined,
    review: view.gates,
    signing: view.partials,
  };
  const column = waitingOn[view.phase];
  if (!column) return [];
  const out: number[] = [];
  column.forEach((value, position) => {
    const member = ctx.setup.members[view.terms.quorum[position]];
    if (value === null && member) out.push(member.slot);
  });
  return out;
}

/**
 * The vault's deposits (change of accepted payments included) and payments, as the vault page shows them.
 * A change record put back from a backup (dep/chg-<sid>) is the same deposit as the change computed from its
 * payment; the computed one wins whenever the payment is still readable.
 */
export async function readBook(ctx: VaultCtx): Promise<{ deposits: Deposit[]; payments: PaymentSummary[] }> {
  const [d, ids] = await Promise.all([listDeposits(ctx), listPaymentIds(ctx.relay)]);
  const payments = (await Promise.all(ids.map((id) => readPayment(ctx, id)))).filter((v): v is PaymentSummary => !!v);
  payments.sort((a, b) => b.createdAt - a.createdAt);
  const changes = payments.map((p) => (p.sweep ? changeDepositOf(ctx, p.sweep) : null)).filter((x): x is Deposit => !!x);
  const byId = new Map<string, Deposit>();
  for (const x of [...d, ...changes]) byId.set(x.id, x);
  return { deposits: onePerOutput(ctx, [...byId.values()], payments), payments };
}

/**
 * Rebuilds deposit records from the chain with the audit key, for outputs the vault's records no longer
 * cover (a lost relay or board, no kit, no backup). `hashes` are unspent vault outputs from an audit scan;
 * `fetchOutput` returns an output's full JSON by hash, or null. Each output is opened with the audit
 * secret, which also checks the vault's script, then passes `depositValid` like any record before it is
 * posted. Outputs any record already names are skipped. Returns the records added.
 */
export async function recoverFromChain(ctx: VaultCtx, hashes: string[], fetchOutput: (hash: string) => Promise<string | null>): Promise<Deposit[]> {
  const record = ctx.setup.record;
  if (!record || !ctx.audit) throw new Error("this vault has no audit key, so its deposits cannot be read from the chain");
  const book = await readBook(ctx);
  const have = new Set<string>();
  for (const d of book.deposits) {
    try { have.add(ctx.wasm.vaultOutputHash(ctx.network, d.outputJson)); } catch { /* unreadable: not a match */ }
  }
  const added: Deposit[] = [];
  for (const hash of new Set(hashes.map((h) => h.toLowerCase()))) {
    if (!/^[0-9a-f]{64}$/.test(hash) || have.has(hash)) continue;
    const json = await fetchOutput(hash);
    if (!json) continue;
    let opened: { valueMicro: string; maskHex: string } | null;
    try {
      if (ctx.wasm.vaultOutputHash(ctx.network, json) !== hash) continue;
      opened = JSON.parse(ctx.wasm.vaultAuditOpen(record, ctx.audit.secretHex, json)) as typeof opened;
    } catch {
      continue;
    }
    if (!opened) continue;
    // The id comes from the hash; records are write-once, so if another member took that id with something
    // else, the next part of the hash is used.
    for (const at of [0, 16, 32, 48]) {
      const dep: Deposit = { id: hash.slice(at, at + 16), outputJson: json, inputMaskHex: opened.maskHex, valueMicro: opened.valueMicro, fundedAt: Date.now(), note: "found on the chain" };
      if (!depositValid(ctx.wasm, record, dep, `dep/${dep.id}`)) break;
      let posted = false;
      try { posted = await ctx.relay.put(`dep/${dep.id}`, ctx.token, dep); } catch { posted = false; }
      if (posted) {
        added.push(dep);
        have.add(hash);
        break;
      }
    }
  }
  return added;
}

/** The output hash of every deposit this wallet counts (for a chain scan to watch), with the records naming it. */
/** Output hashes every deposit record names, used or not: an unspent vault output outside it is missing from the records. */
export async function recordedOutputs(ctx: VaultCtx): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of (await readBook(ctx)).deposits) {
    try { out.add(ctx.wasm.vaultOutputHash(ctx.network, d.outputJson)); } catch { /* unreadable: names nothing */ }
  }
  return out;
}

export async function depositsByOutput(ctx: VaultCtx): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const book = await readBook(ctx);
  // A deposit a payment (not cancelled) uses is not counted in the balance, and the vault's own payment
  // spending it is normal: watching it would report it as a counted deposit already spent.
  const used = new Set(book.payments.filter((p) => p.phase !== "cancelled").map((p) => p.depositId));
  for (const d of book.deposits) {
    if (used.has(d.id)) continue;
    let hash: string;
    try { hash = ctx.wasm.vaultOutputHash(ctx.network, d.outputJson); } catch { continue; }
    out.set(hash, [...(out.get(hash) ?? []), d.id]);
  }
  return out;
}

/**
 * Deposits a chain scan saw spent: this browser stops counting them (`ctx.spent`, as when its own send finds a
 * deposit spent). An old backup or kit can list a deposit spent long ago; without this its balance shows too
 * high until a payment from it is refused. Only this browser's own reading of the chain counts, never another
 * member's record. Returns how many deposits were marked.
 */
export function markSpentFromChain(ctx: VaultCtx, byOutput: Map<string, string[]>, spentHashes: string[]): number {
  if (!ctx.spent) return 0;
  let n = 0;
  for (const h of new Set(spentHashes)) {
    const ids = byOutput.get(h);
    if (!ids) continue;
    for (const id of ids) ctx.spent.add(id);
    n++;
  }
  return n;
}

/**
 * One record per chain output. Any member can post a valid copy of a real deposit under a new id; counted
 * twice it would show money the vault does not have. Kept from each group: the records a payment (not
 * cancelled) uses, else one change record (it comes from a sent payment), else the oldest. A group with a
 * record this browser found spent is dropped whole: it is one output.
 */
function onePerOutput(ctx: Pick<VaultCtx, "wasm" | "network" | "spent">, deposits: Deposit[], payments: PaymentSummary[]): Deposit[] {
  const used = new Set(payments.filter((p) => p.phase !== "cancelled").map((p) => p.depositId));
  const groups = new Map<string, Deposit[]>();
  for (const x of deposits) {
    let key: string;
    try {
      key = ctx.wasm.vaultOutputHash(ctx.network, x.outputJson);
    } catch {
      key = `unreadable:${x.id}`;
    }
    const g = groups.get(key);
    if (g) g.push(x);
    else groups.set(key, [x]);
  }
  const out: Deposit[] = [];
  for (const g of groups.values()) {
    if (g.some((x) => ctx.spent?.has(x.id))) continue;
    const inUse = g.filter((x) => used.has(x.id));
    if (inUse.length) {
      out.push(...inUse);
      continue;
    }
    const oldest = [...g].sort((a, b) => Number(b.id.startsWith("chg-")) - Number(a.id.startsWith("chg-")) || a.fundedAt - b.fundedAt || (a.id < b.id ? -1 : 1));
    out.push(oldest[0]);
  }
  return out.sort((a, b) => a.fundedAt - b.fundedAt);
}

/** Deposits no payment of `phases` uses. The vault page counts every payment that is not cancelled. */
export function unusedDeposits(book: { deposits: Deposit[]; payments: PaymentSummary[] }, using: (p: PaymentSummary) => boolean): Deposit[] {
  const used = new Set(book.payments.filter(using).map((p) => p.depositId));
  return book.deposits.filter((d) => !used.has(d.id));
}
