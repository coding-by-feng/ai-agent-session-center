/**
 * How a signed-in session reached a paired computer, from the origin it was made at (peer control, Dec 8 2026).
 * Pure and Electron-free, so it is tested on its own.
 *
 * HTTPS and Tailscale are encrypted. Since Dec 24 2026 a home-network or public address is reached only over HTTPS by
 * the computer's pin, so an https origin is `https` whatever its host; a plain-http private address (never dialled by
 * this app any more) is `lan`; anything else (a name this rule can't place) counts as `public`, which peer control
 * refuses.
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
