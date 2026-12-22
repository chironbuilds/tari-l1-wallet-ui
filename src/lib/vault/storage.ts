// Local list of vaults this browser knows about. It holds no secrets: the signing key and relay
// token are re-derived from the wallet seed, and the sealing key is re-fetched from the relay
// (it is delivered encrypted to the member's address). So clearing the browser loses nothing;
// open the vault link again with the same wallet.
export interface StoredVault {
  vid: string;
  label: string;
  network: string;
  m: number;
  n: number;
  slot: number;
  /** The member's own display name in this vault. */
  me: string;
  /** Which seed-derived backup number this vault's backup file uses (see backup.ts). */
  backupIndex?: number;
  /** A threshold vault (docs section 18): the signing key is a share from a key generation, kept sealed beside this entry. */
  threshold?: boolean;
  /** Set once the member has downloaded a backup that carries their share. A threshold vault stays closed to spending until then. */
  backedUp?: boolean;
  /** "ootle": the vault's messages go through a VaultBoard contract (component_<vid>) instead of the relay server. */
  backend?: "ootle";
  /** For an Ootle vault, the board's component address. The vault id is the vault's own and does not change if
   *  the vault moves to another board. */
  board?: string;
  /** Set once the vault has moved to the relay (its board could not be reached): its id there, which is a hash
   *  of the vault's description (move.ts). The vault id, keys and funds are unchanged. */
  relayId?: string;
  /** The board the vault moved from, kept for reference. */
  movedFrom?: string;
  createdAt: number;
}

const KEY = "tari-l1-wallet/vaults/v2";

export function loadVaults(): StoredVault[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as StoredVault[];
    return raw.filter((v) => /^[0-9a-f]{64}$/.test(v?.vid) && Number.isInteger(v.slot));
  } catch {
    return [];
  }
}

function persist(list: StoredVault[]): void {
  localStorage.setItem(KEY, JSON.stringify(list));
}

export function saveVault(vault: StoredVault): void {
  persist([...loadVaults().filter((v) => v.vid !== vault.vid), vault]);
}

export function removeVault(vid: string): void {
  persist(loadVaults().filter((v) => v.vid !== vid));
}
