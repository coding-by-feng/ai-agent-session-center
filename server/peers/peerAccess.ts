/**
 * How this server reaches the computers this app is paired with (peer control, Dec 8 2026,
 * docs/feature/server/peer-control.md).
 *
 * The pairing records, their device tokens (OS keychain) and the proved sign-in live in the desktop app's main
 * process (electron/remote/*). The server runs in that same process, so `startServer` is handed this narrow surface
 * instead: a list without secrets, and a signed-in session for one computer (its origin and a session token, held in
 * memory and shared with the in-window relay). The device token itself never reaches the server.
 *
 * A server started without it (the npm/headless server, a dev run) has no peers: every peer tool says so.
 */

/** How the session reached that computer. `public`: plain HTTP across the Internet. */
export type PeerVia = 'lan' | 'tailnet' | 'public' | 'https';

export interface PeerInfo {
  /** This app's record id for the computer (not its device id there). */
  id: string;
  name: string;
  /** `pending`: waiting for Allow there; `revoked`: removed there. */
  status: 'active' | 'pending' | 'revoked';
  /** How the pairing was made: a pairing link, or through the AASC Cloud account (proved on every use). */
  origin: 'link' | 'account' | 'team';
  lastSeenAt: number | null;
}

export type PeerSession =
  /**
   * `fp` (Dec 24 2026, encrypted-only access): that computer's TLS pin, for an https origin on its home-network or
   * public address (its same-port certificate is self-signed). peerClient.ts then checks the certificate against it.
   */
  | { ok: true; origin: string; token: string; via: PeerVia; fp?: string }
  | { ok: false; state: 'pending' | 'revoked' | 'offline' | 'error'; message: string };

export interface PeerAccess {
  list(): PeerInfo[];
  /** A signed-in session; `fresh` drops the held one first (that computer just refused it). */
  session(id: string, fresh: boolean): Promise<PeerSession>;
  /** This computer's name on the others, as pairing sent it. */
  selfName(): string;
}

let access: PeerAccess | null = null;

export function setPeerAccess(next: PeerAccess | null): void {
  access = next;
}

export function peerAccess(): PeerAccess | null {
  return access;
}
