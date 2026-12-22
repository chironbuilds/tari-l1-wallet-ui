// Share links. An invite carries only the vault id: no member secret exists. Receipt links still
// carry the one-off recipient token in the fragment, which browsers never send to a server.
import { b64uToBytes, bytesToB64u } from "./crypto";

export type VaultLink =
  | { t: "invite"; vid: string; label?: string; board?: string; relay?: string }
  | { t: "receipt"; vid: string; sid: string; rtoken: string; rkey: string }
  | { t: "sweep"; vid: string; sid: string };

const HEX = /^[0-9a-f]+$/;
const KEY = /^[A-Za-z0-9_-]{43}$/;

export function encodeLink(link: VaultLink): string {
  return `#vault=${bytesToB64u(new TextEncoder().encode(JSON.stringify(link)))}`;
}

export function linkUrl(origin: string, link: VaultLink): string {
  return `${origin}/${encodeLink(link)}`;
}

/** Parses and strictly validates a link; returns null for anything malformed. */
export function parseLink(input: string): VaultLink | null {
  const match = /#vault=([A-Za-z0-9_-]+)/.exec(input);
  if (!match) return null;
  try {
    const v = JSON.parse(new TextDecoder().decode(b64uToBytes(match[1]))) as Record<string, unknown>;
    const vid = String(v.vid);
    if (!/^[0-9a-f]{64}$/.test(vid)) return null;
    if (v.t === "invite") {
      const board = typeof v.board === "string" && /^component_[0-9a-f]{64}$/.test(v.board) ? v.board : undefined;
      if (v.board !== undefined && !board) return null;
      // A vault that moved to the relay (move.ts): its id there.
      const relay = typeof v.relay === "string" && /^[0-9a-f]{64}$/.test(v.relay) ? v.relay : undefined;
      if (v.relay !== undefined && !relay) return null;
      if (board && relay) return null;
      return { t: "invite", vid, label: typeof v.label === "string" ? v.label.slice(0, 40) : undefined, ...(board ? { board } : {}), ...(relay ? { relay } : {}) };
    }
    if (v.t === "receipt") {
      if (!/^[0-9a-f]{16}$/.test(String(v.sid)) || !/^[0-9a-f]{64}$/.test(String(v.rtoken)) || !KEY.test(String(v.rkey))) return null;
      return { t: "receipt", vid, sid: String(v.sid), rtoken: String(v.rtoken), rkey: String(v.rkey) };
    }
    if (v.t === "sweep") {
      if (!/^[0-9a-f]{16}$/.test(String(v.sid))) return null;
      return { t: "sweep", vid, sid: String(v.sid) };
    }
  } catch {
    /* fall through */
  }
  return null;
}

/** The invite for a stored vault: wherever its members' messages go now (its board, or its place on the relay). */
export function inviteFor(vault: { vid: string; backend?: "ootle"; board?: string; relayId?: string }): VaultLink {
  if (vault.relayId) return { t: "invite", vid: vault.vid, relay: vault.relayId };
  if (vault.backend === "ootle" && vault.board) return { t: "invite", vid: vault.vid, board: vault.board };
  return { t: "invite", vid: vault.vid };
}

/**
 * Whether an invite points at this stored vault (the same vault, where it lives now or where it moved from).
 * A plain invite (no board, no relay place) always does: it names a vault the relay created, and the relay
 * picks those ids at random, so nobody can make one with the id of a vault this wallet has. Such a link is an
 * older link to this same vault (vault pages left the board out before 23 December 2026). An invite naming
 * another board or relay place does not: that is the copy-the-id attack.
 */
export function inviteMatches(vault: { backend?: "ootle"; board?: string; relayId?: string; movedFrom?: string }, link: { board?: string; relay?: string }): boolean {
  if (!link.board && !link.relay) return true;
  if (vault.relayId) return link.relay === vault.relayId || (!!link.board && link.board === vault.movedFrom);
  if (vault.backend === "ootle") return !link.relay && link.board === vault.board;
  return false;
}

export { HEX };
