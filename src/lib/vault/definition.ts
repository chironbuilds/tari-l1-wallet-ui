// The hash of a vault's whole definition. Anything derived from a member's seed for one vault (today: a
// seed-recoverable threshold share) is bound to this, never to the vault id alone. Someone can copy a
// vault's id into a fake vault with other members; if the derivation only saw the id, the victim's wallet
// would hand those members values of the same secret polynomial it uses in the real vault, and with enough
// of them they could rebuild it. Every field that makes the vault what it is goes in, in a fixed order.

export interface VaultDefinition {
  vid: string;
  network: string;
  m: number;
  n: number;
  /** Member addresses in slot order. */
  addresses: string[];
  audit: boolean;
  threshold: boolean;
  seedShares: boolean;
}

export function definitionText(d: VaultDefinition): string {
  if (!/^[0-9a-f]{64}$/.test(d.vid)) throw new Error("invalid vault id");
  if (!Number.isInteger(d.m) || !Number.isInteger(d.n) || d.m < 2 || d.m > d.n || d.addresses.length !== d.n) throw new Error("invalid vault definition");
  return JSON.stringify(["outruna-vault-definition-v1", d.vid, d.network, d.m, d.n, d.addresses, !!d.audit, !!d.threshold, !!d.seedShares]);
}

/** SHA-256 of the definition, hex. */
export async function definitionHash(d: VaultDefinition): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(definitionText(d)));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
