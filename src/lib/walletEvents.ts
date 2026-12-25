/**
 * Fired on window just before the wallet's keys are freed (lock, forget). Anything holding secrets derived
 * from the wallet drops them on this, e.g. unlocked vaults (vault/runtime.ts).
 */
export const WALLET_GONE_EVENT = "tari-l1-wallet:wallet-gone";

export function announceWalletGone(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(WALLET_GONE_EVENT));
}
