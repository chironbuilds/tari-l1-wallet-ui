// The live side of the Ootle board (see ootleBoard.ts): reads a VaultBoard component and its entry records
// from an Ootle indexer and writes through the member's Ootle account.
//
// Everything read here comes from one indexer, which is trusted to report the chain faithfully: a lying
// indexer could withhold entries or invent a board, which OotleVaultRelay and the vault protocol then catch
// (bindings are re-verified, every item is sealed and signed), so the worst it can do is stall a payment.
// A board is believed only if its component was created from the published VaultBoard template.
import type { OotleAccount } from "@chironbuilder/ootle-sdk";
import type { BoardBinding, BoardChain, BoardEntry, BoardState } from "./ootleBoard";

/** VaultBoard template address per Ootle network ("" where it is not published). Never change a published
 *  address in place: boards made from it would no longer be recognised. Add a new one and keep the old. */
export const VAULT_BOARD_TEMPLATE: Record<string, string> = {
  esmeralda: "template_9034f5025a037bbc24b252547966456602566d580f1430ec8d23e3bf2443bb20",
  mainnet: "",
};

/** The L1 network byte each wallet signs its membership messages with (tari Network::as_byte). */
export const L1_NETWORK_BYTE: Record<string, number> = { mainnet: 0, esmeralda: 0x26 };

class Tagged {
  constructor(readonly tag: number, readonly value: unknown) {}
}

class Reader {
  off = 0;
  constructor(readonly b: Uint8Array) {}
  private uint(info: number): number | bigint {
    if (info < 24) return info;
    const n = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (!n) throw new Error("Unsupported CBOR length");
    let v = 0n;
    for (let i = 0; i < n; i++) {
      const byte = this.b[this.off++];
      if (byte === undefined) throw new Error("Truncated CBOR");
      v = (v << 8n) | BigInt(byte);
    }
    return v <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(v) : v;
  }
  read(depth = 0): unknown {
    if (depth > 64) throw new Error("CBOR nested too deeply");
    const first = this.b[this.off++];
    if (first === undefined) throw new Error("Truncated CBOR");
    const major = first >> 5;
    const info = first & 31;
    switch (major) {
      case 0:
        return this.uint(info);
      case 1: {
        const n = this.uint(info);
        return typeof n === "bigint" ? -1n - n : -1 - n;
      }
      case 2:
      case 3: {
        const n = Number(this.uint(info));
        if (this.off + n > this.b.length) throw new Error("Truncated CBOR");
        const s = this.b.slice(this.off, this.off + n);
        this.off += n;
        return major === 2 ? s : new TextDecoder().decode(s);
      }
      case 4: {
        const n = Number(this.uint(info));
        if (n > this.b.length) throw new Error("Bad CBOR length");
        return Array.from({ length: n }, () => this.read(depth + 1));
      }
      case 5: {
        const n = Number(this.uint(info));
        if (n > this.b.length) throw new Error("Bad CBOR length");
        const m = new Map<unknown, unknown>();
        for (let i = 0; i < n; i++) {
          const k = this.read(depth + 1);
          m.set(k, this.read(depth + 1));
        }
        return m;
      }
      case 6:
        return new Tagged(Number(this.uint(info)), this.read(depth + 1));
      default:
        if (info === 20) return false;
        if (info === 21) return true;
        if (info === 22 || info === 23) return null;
        throw new Error("Unsupported CBOR value");
    }
  }
}

const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

type Lit = string | number | Lit[];

function cborItem(v: Lit, out: number[] = []): number[] {
  const head = (major: number, n: number) => {
    const m = major << 5;
    if (n < 24) out.push(m | n);
    else if (n < 0x100) out.push(m | 24, n);
    else if (n < 0x10000) out.push(m | 25, n >> 8, n & 0xff);
    else out.push(m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  };
  if (typeof v === "number") {
    if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new Error("bad integer argument");
    head(0, v);
  } else if (Array.isArray(v)) {
    head(4, v.length);
    for (const x of v) cborItem(x, out);
  } else {
    const b = new TextEncoder().encode(v);
    head(3, b.length);
    for (const x of b) out.push(x);
  }
  return out;
}

/** A transaction `Literal` argument: the CBOR of the value, hex encoded. */
const lit = (v: Lit) => ({ Literal: toHex(Uint8Array.from(cborItem(v))) });

/** 32 bytes, however the encoding wraps them (a byte string, possibly inside a tag or a one-element array). */
function bytes32(v: unknown): string | null {
  if (v instanceof Uint8Array) return v.length === 32 ? toHex(v) : null;
  if (v instanceof Tagged) return bytes32(v.value);
  if (Array.isArray(v) && v.length === 1) return bytes32(v[0]);
  return null;
}

/** An Option: None as null or [], Some(x) as x or [x]. */
function option(v: unknown): unknown | null {
  if (v === null || v === undefined) return null;
  if (Array.isArray(v) && v.length === 0) return null;
  if (Array.isArray(v) && v.length === 1 && Array.isArray(v[0])) return v[0];
  return v;
}

const num = (v: unknown): number => {
  const n = typeof v === "bigint" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new Error("not a VaultBoard");
  return n;
};

/**
 * The board from its decoded component substate: [template, ...header] then the state, whose fields are the
 * struct's in declaration order: meta, vault_id, network, members, bindings, records, badge, vault, vault_count,
 * full_vaults, count, per_slot.
 */
export function boardFromSubstate(substate: unknown, board: string): BoardState & { template: string; records: string } {
  const inner = ((substate as unknown[])[1] as unknown[])[0] as unknown[];
  const template = bytes32((inner[0] as unknown[])[0]);
  const st = (inner[1] as unknown[])[0] as unknown[];
  if (!template || !Array.isArray(st) || st.length !== 12) throw new Error("not a VaultBoard");
  const [meta, vaultId, network, members, bindings, records, , , , , count] = st;
  if (typeof meta !== "string" || typeof vaultId !== "string" || !Array.isArray(members) || !Array.isArray(bindings)) throw new Error("not a VaultBoard");
  const memberKeys = members.map(bytes32);
  if (memberKeys.some((k) => !k) || bindings.length !== members.length) throw new Error("not a VaultBoard");
  const bound: (BoardBinding | null)[] = bindings.map((b) => {
    const o = option(b) as unknown[] | null;
    if (!o) return null;
    const [key, generation, nonce, sig] = o;
    const k = bytes32(key), n = bytes32(nonce), s = bytes32(sig);
    if (!k || !n || !s) throw new Error("not a VaultBoard");
    return { key: k, generation: num(generation), nonceHex: n, signatureHex: s };
  });
  const res = bytes32(records);
  if (!res) throw new Error("not a VaultBoard");
  return { board, template: `template_${template}`, records: res, vaultId, meta, network: num(network), members: memberKeys as string[], bindings: bound, count: num(count) };
}

/** An entry record's data: (key, slot, value). */
export function entryFromSubstate(substate: unknown, seq: number): BoardEntry {
  const inner = ((substate as unknown[])[1] as unknown[])[0] as unknown[];
  const data = inner[0] as unknown[];
  if (!Array.isArray(data) || data.length !== 3 || typeof data[0] !== "string" || typeof data[2] !== "string") throw new Error("not a board entry");
  return { seq, key: data[0], slot: num(data[1]), value: data[2] };
}

async function fetchSubstate(indexer: string, id: string): Promise<unknown | null> {
  const r = await fetch(`${indexer}/substates/${id}`, { signal: AbortSignal.timeout(20_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`The Ootle indexer answered ${r.status}`);
  const up = (await r.json())?.state?.up?.substate;
  if (typeof up !== "string") return null;
  return new Reader(Uint8Array.from(atob(up), (c) => c.charCodeAt(0))).read();
}

const boardHex = (component: string) => {
  const m = /^component_([0-9a-f]{64})$/.exec(component);
  if (!m) throw new Error("not a board address");
  return m[1];
};

/** Reads a board and refuses it unless it was made from `template`. */
export async function readBoard(indexer: string, component: string, template: string) {
  const v = await fetchSubstate(indexer, component);
  if (!v) throw new Error("That vault board does not exist on this network.");
  const st = boardFromSubstate(v, boardHex(component));
  if (!template || st.template !== template) throw new Error("That is not a vault board made by this wallet's contract.");
  return st;
}

/** The record id of entry `seq`, as the contract makes it: seq big-endian in 32 bytes. */
export const entryId = (seq: number) => seq.toString(16).padStart(64, "0");

/** Fees are capped per call; measured costs are well under these. TARI has 6 decimals. */
const MAX_FEE_WRITE = 500_000n;
const MAX_FEE_CREATE = 1_000_000n;

/** A BoardChain backed by a real VaultBoard component. Entry records never change, so each is fetched once. */
export async function ootleBoardChain(account: OotleAccount, indexer: string, component: string, template: string): Promise<BoardChain> {
  const writer = toHex(await account.getPublicKey());
  let records: string | null = null;
  const call = async (method: string, args: Lit[]) => {
    await account.execute([{ CallMethod: { call: { Address: component }, method, args: args.map(lit) } }] as never, { maxFee: MAX_FEE_WRITE });
  };
  return {
    writer,
    async state() {
      const st = await readBoard(indexer, component, template);
      records = st.records;
      return st;
    },
    async entry(seq: number) {
      if (!records) records = (await readBoard(indexer, component, template)).records;
      const v = await fetchSubstate(indexer, `nft_${records}_uuid_${entryId(seq)}`);
      if (!v) throw new Error("A board entry is not available from the indexer yet.");
      return entryFromSubstate(v, seq);
    },
    put: (key, value) => call("put", [key, value]),
    bind: (slot, generation, nonceHex, signatureHex) => call("bind", [slot, generation, nonceHex, signatureHex]),
  };
}

/** Creates a board for vault `vaultId`. Returns its component address once the indexer serves it. */
export async function createBoard(
  account: OotleAccount,
  indexer: string,
  template: string,
  p: { vaultId: string; meta: string; network: number; members: string[] },
): Promise<string> {
  const instructions = [{ CallFunction: { address: template.replace(/^template_/, ""), function: "new", args: [lit(p.vaultId), lit(p.meta), lit(p.network), lit(p.members)] } }];
  const out = (await account.execute(instructions as never, { maxFee: MAX_FEE_CREATE })) as unknown;
  const found = new Set(JSON.stringify(out, (_, v) => (typeof v === "bigint" ? v.toString() : v)).match(/component_[0-9a-f]{64}/g) ?? []);
  found.delete(await account.getComponentAddress());
  // The result names the new board among others: take the one made from the template for this vault.
  for (let attempt = 0; attempt < 10; attempt++) {
    for (const c of found) {
      try {
        const st = await readBoard(indexer, c, template);
        if (st.vaultId === p.vaultId && st.meta === p.meta) return c;
      } catch {
        /* not a board, or not indexed yet */
      }
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  throw new Error("The board was created but could not be found yet. Try again in a minute.");
}
