/**
 * How a signed-in session reached a paired computer, from the origin it was made at (peer control, Dec 8 2026).
 * Pure and Electron-free, so it is tested on its own.
 *
 * HTTPS (a hosted server) and Tailscale are encrypted; a private home-network address is plain HTTP inside the home;
 * anything else (a public address, a name this rule can't place) counts as `public`: plain HTTP across the Internet,
 * which peer control refuses.
 */
import { isPrivateLanAddress, isTailnetAddress } from './pairingLinkRules.js'

export type PeerVia = 'lan' | 'tailnet' | 'public' | 'https'

export function peerViaOf(origin: string): PeerVia {
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    return 'public'
  }
  if (url.protocol === 'https:') return 'https'
  if (url.protocol !== 'http:') return 'public'
  const host = url.hostname
  if (isTailnetAddress(host)) return 'tailnet'
  if (isPrivateLanAddress(host)) return 'lan'
  return 'public'
}
