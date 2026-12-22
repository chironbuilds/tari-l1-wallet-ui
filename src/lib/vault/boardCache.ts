// Board entries this browser has read, kept in IndexedDB so reopening a vault fetches only what is new.
// Entries never change once written. The values are the same sealed strings the board holds, so the cache
// holds nothing the board does not already publish. If anything about the cache is off (no IndexedDB,
// quota, a gap), it is skipped and the board is read in full.
import type { BoardEntry, EntryCache } from "./ootleBoard";

const DB = "vault-board-cache";
const STORE = "entries";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      // key: [board, seq]. Created whenever it is missing, whatever version the database was left at.
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE, { keyPath: ["board", "seq"] });
    };
    req.onsuccess = () => {
      if (req.result.objectStoreNames.contains(STORE)) resolve(req.result);
      else { req.result.close(); reject(new Error("board cache store missing")); }
    };
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

let db: Promise<IDBDatabase> | null = null;
const getDb = () => (db ??= open().catch((e) => { db = null; throw e; }));

/** Only the leading run 1, 2, 3, ... is returned. */
async function load(board: string): Promise<BoardEntry[]> {
  const d = await getDb();
  const tx = d.transaction(STORE, "readonly");
  const range = IDBKeyRange.bound([board, 0], [board, Number.MAX_SAFE_INTEGER]);
  const rows: (BoardEntry & { board: string })[] = await new Promise((resolve, reject) => {
    const req = tx.objectStore(STORE).getAll(range);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const out: BoardEntry[] = [];
  for (const r of rows) {
    if (r.seq !== out.length + 1 || typeof r.key !== "string" || typeof r.value !== "string" || !Number.isInteger(r.slot)) break;
    out.push({ seq: r.seq, key: r.key, slot: r.slot, value: r.value });
  }
  return out;
}

async function append(board: string, entries: BoardEntry[]): Promise<void> {
  if (entries.length === 0) return;
  const d = await getDb();
  const tx = d.transaction(STORE, "readwrite");
  const store = tx.objectStore(STORE);
  for (const e of entries) store.put({ board, seq: e.seq, key: e.key, slot: e.slot, value: e.value });
  await done(tx);
}

/** The browser cache, or none where IndexedDB is unavailable (private windows in some browsers). */
export function browserEntryCache(): EntryCache | undefined {
  if (typeof indexedDB === "undefined") return undefined;
  return { load, append };
}

/** Forgets one board's entries, so the next open reads it all again from the indexer. */
export async function forgetBoard(board: string): Promise<void> {
  const d = await getDb();
  const tx = d.transaction(STORE, "readwrite");
  tx.objectStore(STORE).delete(IDBKeyRange.bound([board, 0], [board, Number.MAX_SAFE_INTEGER]));
  await done(tx);
}
