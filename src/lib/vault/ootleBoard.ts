// An Ootle contract as the vault's message carrier, in place of the relay server (docs section 19).
//
// The contract (contracts/vault-board) enforces who may write: a member binds the Ootle key it writes with to
// its slot by an L1 address-key signature over `ootle-bind:<board>:<slot>:<generation>:<key>`, only bound keys
// may write, and a key that names a slot (`.../slot<i>/...`) only from that slot. Each entry is a record
// numbered in order. This client checks all of it again rather than trusting the contract or the indexer:
//
//   * the board must be for this vault, this network and exactly these members' address keys;
//   * every binding's L1 signature is re-verified; a board with one that does not verify is refused outright;
//   * an entry is believed only if its slot is in range and any slot its key names is that slot;
//   * of several entries for one key the first by number wins.
//
// Everything on the board is also sealed under the vault key and verified by the vault protocol exactly as
// when it comes from the relay, so a wrong, hostile or unreachable board can stop a payment and cannot move
// funds.
import { VaultRelay, type VaultMeta } from "./relay";

export interface BoardBinding {
  /** The bound Ootle key, hex. */
  key: string;
  generation: number;
  nonceHex: string;
  signatureHex: string;
}

export interface BoardState {
  /** The board's component id (hex, without `component_`). */
  board: string;
  vaultId: string;
  meta: string;
  network: number;
  /** Address spend keys, hex, in slot order. */
  members: string[];
  bindings: (BoardBinding | null)[];
  count: number;
}

export interface BoardEntry {
  /** The board's own order, from 1. */
  seq: number;
  key: string;
  slot: number;
  value: string;
}

/** What the contract offers. The real implementation talks to Ootle; tests use an in-memory one. */
export interface BoardChain {
  /** The public key (hex) this client signs with. */
  readonly writer: string;
  state(): Promise<BoardState>;
  /** Entry `seq` (1..count). Entries never change. */
  entry(seq: number): Promise<BoardEntry>;
  /** Writes one entry as this client's key. Throws on any refusal. */
  put(key: string, value: string): Promise<void>;
  bind(slot: number, generation: number, nonceHex: string, signatureHex: string): Promise<void>;
}

export type VerifyMember = (address: string, purpose: "item" | "bind", message: string, nonceHex: string, signatureHex: string) => boolean;
export type SignBind = (message: string) => { nonceHex: string; signatureHex: string };

export const ootleBindMessage = (board: string, slot: number, generation: number, keyHex: string) => `ootle-bind:${board}:${slot}:${generation}:${keyHex}`;

/** The slot a key names, as the contract reads it: undefined for none, null if the key is not acceptable. */
export function namedSlot(key: string): number | null | undefined {
  let found: number | undefined;
  for (const seg of key.split("/")) {
    const m = /^slot(\d+)$/.exec(seg);
    if (!m) continue;
    if (m[1].length > 2 || (m[1].length > 1 && m[1].startsWith("0"))) return null;
    const n = Number(m[1]);
    if (found !== undefined && found !== n) return null;
    found = n;
  }
  return found;
}

export class BoardError extends Error {}

/**
 * Entries this device has already read, kept between visits. Entries never change once written, so a
 * cached one is as good as a fresh one; only the new ones are fetched. A cache that does not fit the board
 * (longer than it, or out of order) is ignored.
 */
export interface EntryCache {
  load(board: string): Promise<BoardEntry[]>;
  /** Adds entries that follow on from those already saved for this board. */
  append(board: string, entries: BoardEntry[]): Promise<void>;
}

const FETCH_PARALLEL = 16;

export class OotleVaultRelay extends VaultRelay {
  private entries: BoardEntry[] = [];
  private current: BoardState | null = null;
  private cacheLoaded = false;
  /** Refreshes run one at a time (several readers poll at once); a waiting one is shared. */
  private running: Promise<void> = Promise.resolve();
  private waiting: Promise<void> | null = null;
  /** Ootle cannot be reached: only the entries this device read before are served, and nothing is written. */
  private offline = false;

  constructor(
    private chain: BoardChain,
    vid: string,
    key: CryptoKey | null,
    private cfg: { meta: VaultMeta; memberKeys: string[]; network: number; slot: number; verify: VerifyMember; sign: SignBind | null; cache?: EntryCache },
  ) {
    super("ootle:", vid, key);
  }

  override async meta(): Promise<VaultMeta> {
    return this.cfg.meta;
  }

  /** The board as last read, after checking. */
  get state(): BoardState | null {
    return this.current;
  }

  /** Refuses a board that is not exactly this vault's, or whose bindings do not verify. */
  private check(st: BoardState): void {
    const { meta, memberKeys, network } = this.cfg;
    if (st.vaultId !== this.vid) throw new BoardError("This board belongs to another vault.");
    if (st.network !== network) throw new BoardError("This board is for another network.");
    if (st.members.length !== meta.n || memberKeys.length !== meta.n || st.members.some((k, i) => k !== memberKeys[i])) {
      throw new BoardError("This board lists different members from the vault.");
    }
    if (st.bindings.length !== meta.n) throw new BoardError("This board is not valid.");
    const keys = new Set<string>();
    st.bindings.forEach((b, i) => {
      if (!b) return;
      if (keys.has(b.key)) throw new BoardError("This board is not valid: one key holds two places.");
      keys.add(b.key);
      if (!this.cfg.verify(meta.addresses[i], "bind", ootleBindMessage(st.board, i, b.generation, b.key), b.nonceHex, b.signatureHex)) {
        throw new BoardError(`This board is not valid: member ${i + 1}'s binding does not verify.`);
      }
    });
    if (!Number.isSafeInteger(st.count) || st.count < this.entries.length) throw new BoardError("This board went backwards.");
  }

  /**
   * Reads the board and whatever entries are new. Calls never overlap: two at once would both append the
   * same entries and the count would drift past the board's, skipping entries for good. A call made while
   * another runs waits for it and then reads again, so it always sees writes made before it was called.
   */
  refresh(): Promise<void> {
    if (this.waiting) return this.waiting;
    const next = this.running.catch(() => undefined).then(() => {
      if (this.waiting === next) this.waiting = null;
      return this.readNew();
    });
    this.waiting = next;
    this.running = next;
    return next;
  }

  /**
   * For when Ootle cannot be reached (an outage, a network reset): serves the entries this device read and
   * checked on earlier visits, from its cache, and refuses every write. Those entries are exactly what the board
   * held then, so everything built on them (the vault key copy, the setup, deposit records) is checked again as
   * usual by whoever reads it. Returns how many entries there are.
   */
  async loadOffline(board: string): Promise<number> {
    if (!this.cfg.cache) throw new BoardError("This browser keeps no copy of the board.");
    const cached = await this.cfg.cache.load(board);
    if (!cached.every((e, i) => e.seq === i + 1)) throw new BoardError("This browser's copy of the board is damaged.");
    this.entries = cached;
    this.offline = true;
    this.cacheLoaded = true;
    return cached.length;
  }

  private async readNew(): Promise<void> {
    if (this.offline) return;
    const st = await this.chain.state();
    this.check(st);
    this.current = st;
    if (!this.cacheLoaded && this.cfg.cache) {
      this.cacheLoaded = true;
      const cached = await this.cfg.cache.load(st.board).catch(() => [] as BoardEntry[]);
      const fits = this.entries.length === 0 && cached.length <= st.count && cached.every((e, i) => e.seq === i + 1);
      if (fits) this.entries = cached;
    }
    const fresh: BoardEntry[] = [];
    for (let from = this.entries.length + 1; from <= st.count; from += FETCH_PARALLEL) {
      const seqs = Array.from({ length: Math.min(FETCH_PARALLEL, st.count - from + 1) }, (_, i) => from + i);
      const got = await Promise.all(seqs.map((s) => this.chain.entry(s)));
      got.forEach((e, i) => {
        if (e.seq !== seqs[i] || e.seq !== this.entries.length + 1) throw new BoardError("The board returned an entry out of order.");
        this.entries.push(e);
        fresh.push(e);
      });
    }
    if (fresh.length && this.cfg.cache) await this.cfg.cache.append(st.board, fresh).catch(() => undefined);
  }

  /** The entries a member may believe, first by number per key. */
  private accepted(): Map<string, BoardEntry> {
    const out = new Map<string, BoardEntry>();
    for (const e of this.entries) {
      if (!Number.isInteger(e.slot) || e.slot < 0 || e.slot >= this.cfg.meta.n) continue;
      const named = namedSlot(e.key);
      if (named === null || (named !== undefined && named !== e.slot)) continue;
      // Sealed copies of the vault key come from the creator only; another member could otherwise hand someone a
      // different key first (the contract cannot tell, since these keys name no slot).
      if (e.key.startsWith("keys/") && e.slot !== 0) continue;
      if (!out.has(e.key)) out.set(e.key, e);
    }
    return out;
  }

  protected override async transportGet(key: string): Promise<string | null> {
    await this.refresh();
    return this.accepted().get(key)?.value ?? null;
  }

  protected override async transportList(prefix: string): Promise<{ items: Record<string, string>; times: Record<string, number> }> {
    await this.refresh();
    const items: Record<string, string> = {};
    const times: Record<string, number> = {};
    for (const [key, e] of this.accepted()) {
      if (!key.startsWith(prefix)) continue;
      items[key] = e.value;
      times[key] = e.seq;
    }
    return { items, times };
  }

  /** My own earlier entry for `key`, if any. */
  private mine(key: string): BoardEntry | undefined {
    return this.entries.find((e) => e.key === key && e.slot === this.cfg.slot);
  }

  /**
   * Writes once. If an earlier attempt landed (a timeout that was in fact a success), that entry is the answer
   * and nothing is written again, so retrying is always safe. The token is a relay concept and is ignored.
   */
  protected override async transportPut(key: string, _token: string, text: string): Promise<boolean> {
    if (this.offline) throw new BoardError("Ootle cannot be reached, so nothing can be written to this vault's board.");
    await this.refresh();
    const before = this.mine(key);
    if (before) return before.value === text;
    await this.ensureBound();
    try {
      await this.chain.put(key, text);
    } catch (e) {
      await this.refresh().catch(() => undefined);
      const landed = this.mine(key);
      if (landed) return landed.value === text;
      throw e;
    }
    await this.refresh();
    return true;
  }

  private async ensureBound(): Promise<void> {
    if (this.current?.bindings[this.cfg.slot]?.key === this.chain.writer) return;
    if (!this.cfg.sign) throw new BoardError("This wallet is not bound to its place on the board.");
    await this.bindSlot(this.cfg.sign);
  }

  /**
   * Binds this client's Ootle key to its slot, replacing an earlier key (the next generation) if there is
   * one. `sign` is the member's L1 address-key signer for the "bind" purpose.
   */
  async bindSlot(sign: SignBind): Promise<void> {
    await this.refresh();
    const st = this.current!;
    const slot = this.cfg.slot;
    const cur = st.bindings[slot];
    if (cur?.key === this.chain.writer) return;
    const generation = cur ? cur.generation + 1 : 0;
    const sig = sign(ootleBindMessage(st.board, slot, generation, this.chain.writer));
    try {
      await this.chain.bind(slot, generation, sig.nonceHex, sig.signatureHex);
    } catch (e) {
      await this.refresh().catch(() => undefined);
      if (this.current?.bindings[slot]?.key === this.chain.writer) return;
      throw e;
    }
    await this.refresh();
    if (this.current?.bindings[slot]?.key !== this.chain.writer) throw new BoardError("The binding was not recorded.");
  }
}
