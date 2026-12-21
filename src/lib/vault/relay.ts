import { open, seal, sha256OfHex } from "./crypto";

export const DEFAULT_RELAY = "/api/vault";

export class RelayError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call(base: string, path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, init);
  } catch {
    throw new RelayError(0, "Cannot reach the vault relay. Check your connection and try again.");
  }
  return res;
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
  claimed: boolean[];
}

/** Registers a vault by its members' addresses. No member secret is created or sent. */
export async function createRelayVault(
  base: string,
  params: { m: number; n: number; network: string; addresses: string[]; audit?: boolean },
): Promise<string> {
  const res = await call(base, "/create", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(params),
  });
  return (await json<{ vid: string }>(res)).vid;
}

export async function readVaultMeta(base: string, vid: string): Promise<VaultMeta> {
  return json(await call(base, `/${vid}/meta`));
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
    return readVaultMeta(this.base, this.vid);
  }

  async getRawItem(key: string): Promise<string | null> {
    const res = await call(this.base, `/${this.vid}/item/${key}`);
    if (res.status === 404) return null;
    return (await json<{ value: string }>(res)).value;
  }

  /** Write-once. Returns false if the slot was already taken by a different value. */
  async put(key: string, token: string, value: unknown, sealKey: CryptoKey | null = null, aadVid = this.vid): Promise<boolean> {
    const sealed = await seal(sealKey ?? this.key, `${aadVid}|${key}`, value);
    return this.putRaw(key, token, sealed);
  }

  async putRaw(key: string, token: string, text: string): Promise<boolean> {
    const res = await call(this.base, `/${this.vid}/item/${key}`, { method: "PUT", headers: { "x-slot-token": token }, body: text });
    if (res.status === 409) return false;
    await json(res);
    return true;
  }

  async get<T>(key: string, sealKeyArg: CryptoKey | null = null): Promise<T | null> {
    const sealKey = sealKeyArg ?? this.key;
    const res = await call(this.base, `/${this.vid}/item/${key}`);
    if (res.status === 404) return null;
    const body = await json<{ value: string }>(res);
    return open<T>(sealKey, this.aad(key), body.value);
  }

  async rawItems(prefix: string): Promise<Record<string, string>> {
    const res = await call(this.base, `/${this.vid}/items?prefix=${encodeURIComponent(prefix)}`);
    return (await json<{ items: Record<string, string> }>(res)).items;
  }

  /** Like `items`, plus the relay's own arrival time (ms) for each key. */
  async itemsTimed(prefix: string, sealKeyArg: CryptoKey | null = null): Promise<{ items: Record<string, unknown>; times: Record<string, number> }> {
    const sealKey = sealKeyArg ?? this.key;
    const res = await call(this.base, `/${this.vid}/items?prefix=${encodeURIComponent(prefix)}`);
    const body = await json<{ items: Record<string, string>; times?: Record<string, number> }>(res);
    const items: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(body.items)) {
      try { items[k] = await open(sealKey, this.aad(k), v); } catch { /* wrong key or tampered: ignore */ }
    }
    return { items, times: body.times ?? {} };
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
