import { open, seal, sha256OfHex } from "./crypto";

export const DEFAULT_RELAY = "/api/vault";

export class RelayError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const TIMEOUT_MS = 15_000;

/**
 * One request to the relay, with a time limit so a stalled connection cannot hang the page. A read is
 * repeated (twice more, with a short pause) on a network failure or a 5xx answer; a write is never
 * repeated here, because a write that did arrive would then be refused as already taken.
 */
async function call(base: string, path: string, init?: RequestInit): Promise<Response> {
  const isRead = !init?.method || init.method === "GET";
  const attempts = isRead ? 3 : 1;
  let failure: unknown = null;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetch(`${base}${path}`, { ...init, signal: controller.signal });
      if (res.status >= 500 && attempt + 1 < attempts) { failure = res.status; continue; }
      return res;
    } catch (e) {
      failure = e;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new RelayError(0, "Cannot reach the vault relay. Check your connection and try again.");
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new RelayError(res.status, body.error ?? `relay error ${res.status}`);
  return body;
}

export interface VaultMeta {
  m: number;
  n: number;
  network: string;
  /** Member addresses in slot order, as the creator listed them. */
  addresses: string[];
  /** True when the vault carries an audit key (derived by the members from the sealing key). */
  audit?: boolean;
  /** True for a threshold vault: its key comes from a distributed key generation (docs section 18). */
  threshold?: boolean;
  /** Threshold vaults on an Ootle board only: each member's share can be rebuilt from their seed (docs 19.5). */
  seedShares?: boolean;
  claimed: boolean[];
  /** For a vault the relay adopted from a board (move.ts): the vault's own id. */
  adoptedFrom?: string;
}

/** Registers a vault by its members' addresses. No member secret is created or sent. */
export async function createRelayVault(
  base: string,
  params: { m: number; n: number; network: string; addresses: string[]; audit?: boolean; threshold?: boolean },
): Promise<string> {
  const res = await call(base, "/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  return (await json<{ vid: string }>(res)).vid;
}

/** The description of a vault the relay is asked to adopt. */
export interface AdoptedVault {
  vault: string;
  m: number;
  n: number;
  network: string;
  addresses: string[];
  audit: boolean;
  threshold: boolean;
}

/** The relay id of an adopted vault: a hash of its whole description, so every member arrives at the same one. */
export async function adoptedRelayId(d: AdoptedVault): Promise<string> {
  const text = JSON.stringify(["outruna-vault-relay-adopt-v1", d.vault, d.network, d.m, d.n, d.addresses, d.audit, d.threshold]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Gives a vault that lives elsewhere (an Ootle board that cannot be reached) a mailbox on the relay. Safe to
 * call by every member: they all arrive at the same id. The relay's answer is checked against the id
 * computed here, so a relay cannot send members to a vault with another description.
 */
export async function adoptRelayVault(base: string, d: AdoptedVault): Promise<string> {
  const res = await call(base, "/adopt", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(d) });
  const { vid } = await json<{ vid: string }>(res);
  if (vid !== (await adoptedRelayId(d))) throw new Error("The relay answered with the wrong vault.");
  const meta = await readVaultMeta(base, vid);
  if (meta.m !== d.m || meta.n !== d.n || meta.network !== d.network || JSON.stringify(meta.addresses) !== JSON.stringify(d.addresses) || !!meta.audit !== d.audit || !!meta.threshold !== d.threshold) {
    throw new Error("The relay's copy of this vault does not match it.");
  }
  return vid;
}

export async function readVaultMeta(base: string, vid: string): Promise<VaultMeta> {
  const m = await json<VaultMeta>(await call(base, `/${vid}/meta`));
  // Anything that is not a whole vault description (a proxy's error page, a relay of another kind) is refused
  // here rather than shown as a vault.
  const ok = !!m && Number.isInteger(m.m) && Number.isInteger(m.n) && m.m >= 2 && m.m <= m.n && typeof m.network === "string" &&
    Array.isArray(m.addresses) && m.addresses.length === m.n && m.addresses.every((a) => typeof a === "string") &&
    Array.isArray(m.claimed) && m.claimed.length === m.n;
  if (!ok) throw new RelayError(502, "The relay's answer is not a vault description.");
  return m;
}

/** Claims a slot with a token only the member's wallet can re-create; `sig` is the wallet's address-key signature. */
export async function claimSlot(
  base: string,
  vid: string,
  slot: number,
  token: string,
  sign: (message: string) => { nonceHex: string; signatureHex: string },
): Promise<void> {
  const tokenHash = await sha256OfHex(token);
  const { nonceHex, signatureHex } = sign(`claim:${vid}:${slot}:${tokenHash}`);
  const res = await call(base, `/${vid}/claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slot, tokenHash, nonceHex, signatureHex }),
  });
  await json(res);
}

/** A relay mailbox for one vault, with encryption applied on the way in and out. */
export class VaultRelay {
  /** The vault's sealing key. It is delivered to each member encrypted to their own address, so it is absent until then. */
  private sealing: CryptoKey | null;
  constructor(
    private base: string,
    readonly vid: string,
    key: CryptoKey | null,
    /** Where the vault lives on the relay, if not under its own id (a vault adopted from a board: see adoptRelayVault).
     *  Only the address changes: everything is still sealed and signed for the vault id. */
    readonly path: string = vid,
  ) {
    this.sealing = key;
  }

  get hasKey(): boolean {
    return this.sealing !== null;
  }

  setKey(key: CryptoKey): void {
    this.sealing = key;
  }

  private get key(): CryptoKey {
    if (!this.sealing) throw new Error("The vault key has not arrived yet.");
    return this.sealing;
  }

  get relayBase(): string {
    return this.base;
  }

  private aad(key: string): string {
    return `${this.vid}|${key}`;
  }

  async meta(): Promise<VaultMeta> {
    return readVaultMeta(this.base, this.path);
  }

  // The three transport operations. Everything above them (sealing, authentication of items, ordering) is
  // the same whatever carries the messages, so a different carrier (see ootleBoard.ts) overrides only these.
  protected async transportGet(key: string): Promise<string | null> {
    const res = await call(this.base, `/${this.path}/item/${key}`);
    if (res.status === 404) return null;
    return (await json<{ value: string }>(res)).value;
  }

  /** Write once. False if the place was already taken by a different value. */
  protected async transportPut(key: string, token: string, text: string): Promise<boolean> {
    const res = await call(this.base, `/${this.path}/item/${key}`, { method: "PUT", headers: { "x-slot-token": token }, body: text });
    if (res.status === 409) return false;
    await json(res);
    return true;
  }

  protected async transportList(prefix: string): Promise<{ items: Record<string, string>; times: Record<string, number> }> {
    const res = await call(this.base, `/${this.path}/items?prefix=${encodeURIComponent(prefix)}`);
    const body = await json<{ items: Record<string, string>; times?: Record<string, number> }>(res);
    return { items: body.items, times: body.times ?? {} };
  }

  async getRawItem(key: string): Promise<string | null> {
    return this.transportGet(key);
  }

  /** Write-once. Returns false if the slot was already taken by a different value. */
  async put(key: string, token: string, value: unknown, sealKey: CryptoKey | null = null, aadVid = this.vid): Promise<boolean> {
    const sealed = await seal(sealKey ?? this.key, `${aadVid}|${key}`, value);
    return this.putRaw(key, token, sealed);
  }

  async putRaw(key: string, token: string, text: string): Promise<boolean> {
    return this.transportPut(key, token, text);
  }

  async get<T>(key: string, sealKeyArg: CryptoKey | null = null): Promise<T | null> {
    const sealKey = sealKeyArg ?? this.key;
    const text = await this.transportGet(key);
    if (text === null) return null;
    return open<T>(sealKey, this.aad(key), text);
  }

  async rawItems(prefix: string): Promise<Record<string, string>> {
    return (await this.transportList(prefix)).items;
  }

  /** Like `items`, plus the relay's own arrival time (ms) for each key. */
  async itemsTimed(prefix: string, sealKeyArg: CryptoKey | null = null): Promise<{ items: Record<string, unknown>; times: Record<string, number> }> {
    const sealKey = sealKeyArg ?? this.key;
    const body = await this.transportList(prefix);
    const items: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body.items)) {
      try { items[k] = await open(sealKey, this.aad(k), v); } catch { /* wrong key or tampered: ignore */ }
    }
    return { items, times: body.times };
  }

  /** Decrypts every item under `prefix`. Items that fail authentication are dropped, never trusted. */
  async items(prefix: string, sealKeyArg: CryptoKey | null = null): Promise<Record<string, unknown>> {
    const sealKey = sealKeyArg ?? this.key;
    const raw = await this.rawItems(prefix);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      try {
        out[k] = await open(sealKey, this.aad(k), v);
      } catch {
        /* wrong key or tampered: ignore */
      }
    }
    return out;
  }
}
