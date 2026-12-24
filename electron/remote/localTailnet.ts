/**
 * Is this computer on a tailnet right now (security review, Dec 24 2026)?
 *
 * An address in Tailscale's range (100.64.0.0/10, fd7a:115c:a1e0::/48) is reached in plain HTTP only inside WireGuard.
 * The range alone proves nothing: it is carrier-grade NAT space, and a hotel or mobile network can hand it out, so a
 * plain-HTTP request to it could go across someone else's network. It is dialled only when a local Tailscale interface
 * (macOS utunN, Linux tailscale0, Windows "Tailscale") holds a tailnet address. Node built-ins only (the Client editions
 * and the aasc CLI use it too).
 */
import { networkInterfaces, type NetworkInterfaceInfo } from 'os'

/** The names Tailscale's interface has: macOS utunN, Linux tailscaleN, Windows "Tailscale". */
const TAILSCALE_INTERFACE = /^(utun\d+|tailscale\d*)$/i

function isTailnetV4(address: string): boolean {
  const m = /^100\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address)
  if (!m) return false
  const second = Number(m[1])
  return second >= 64 && second <= 127
}

function isTailnetV6(address: string): boolean {
  return /^fd7a:115c:a1e0:/i.test(address)
}

/** True when an interface named like Tailscale's holds a tailnet address. */
export function hasLocalTailnet(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = safeInterfaces(),
): boolean {
  for (const [name, addresses] of Object.entries(interfaces)) {
    if (!TAILSCALE_INTERFACE.test(name) || !addresses) continue
    if (addresses.some((a) => !a.internal && (isTailnetV4(a.address) || isTailnetV6(a.address)))) return true
  }
  return false
}

function safeInterfaces(): NodeJS.Dict<NetworkInterfaceInfo[]> {
  try {
    return networkInterfaces()
  } catch {
    // Unreadable (a sandbox): no tailnet, so no plain HTTP.
    return {}
  }
}
