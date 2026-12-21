// End-to-end encryption for everything the vault relay stores. The key lives only in URL
// fragments (never sent to a server) and in the member's own encrypted local storage.

export function bytesToB64u(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64uToBytes(text: string): Uint8Array {
  const b64 = text.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (text.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomHex(bytes: number): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function hexToBytes(hex: string): Uint8Array {
  if (!/^([0-9a-f]{2})*$/i.test(hex)) throw new Error("invalid hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** sha256 of the bytes that `hex` encodes, as lowercase hex (matches the relay's token check). */
export async function sha256OfHex(hex: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", hexToBytes(hex) as BufferSource);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newSecretKey(): string {
  return bytesToB64u(crypto.getRandomValues(new Uint8Array(32)));
}

export async function importSecretKey(b64u: string): Promise<CryptoKey> {
  const raw = b64uToBytes(b64u);
  if (raw.length !== 32) throw new Error("invalid key length");
  return crypto.subtle.importKey("raw", raw as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
}

const enc = new TextEncoder();

/**
 * AES-GCM seal with the item's location as associated data, so the relay cannot move a valid
 * ciphertext to a different key (for example another member's slot) and have it accepted.
 */
export async function seal(key: CryptoKey, aad: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: iv as BufferSource, additionalData: enc.encode(aad) as BufferSource },
      key,
      enc.encode(JSON.stringify(value)),
    ),
  );
  const out = new Uint8Array(iv.length + ct.length);
  out.set(iv);
  out.set(ct, iv.length);
  return `v1.${bytesToB64u(out)}`;
}

export async function open<T>(key: CryptoKey, aad: string, sealed: string): Promise<T> {
  if (!sealed.startsWith("v1.")) throw new Error("unknown vault item format");
  const raw = b64uToBytes(sealed.slice(3));
  if (raw.length < 13) throw new Error("vault item too short");
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: raw.slice(0, 12) as BufferSource, additionalData: enc.encode(aad) as BufferSource },
    key,
    raw.slice(12) as BufferSource,
  );
  return JSON.parse(new TextDecoder().decode(pt)) as T;
}
