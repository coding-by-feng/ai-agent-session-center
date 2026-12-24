// thisMachine.ts — does a host name this machine, however it is spelled? The remote folder rule (F-1) and Full
// control's launch guards use it, so `LocalHost` or the Mac's own LAN address is never an SSH way round them.
import { hostname, networkInterfaces } from 'node:os';

/** Read on each call: the Mac's address changes with its network. */
function ownNames(): Set<string> {
  const names = ['localhost', 'localhost.localdomain', '127.0.0.1', '::1', '::', '0.0.0.0'];
  try {
    const h = hostname();
    names.push(h, `${h}.local`); // macOS mDNS
    for (const addrs of Object.values(networkInterfaces())) for (const addr of addrs ?? []) names.push(addr.address);
  } catch { /* the fixed names are enough */ }
  return new Set(names.map((n) => n.toLowerCase()));
}

/** `0`, `2130706433` and `0x7f.1` are IPv4 addresses to ssh too: written the usual way. */
function plainAddress(h: string): string {
  if (!/^[0-9a-fx.]+$/.test(h)) return h;
  try { return new URL(`http://${h}/`).hostname; } catch { return h; }
}

/**
 * Case, a trailing dot, an IPv6 zone, any 127.x, a mapped IPv4 and a number for an address all count; no host is this
 * machine. Not found: another DNS name or an ssh alias that leads back here, since nothing is looked up.
 */
export function isThisMachineHost(host: string): boolean {
  const h = plainAddress(host.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '').replace(/%.*$/, '').replace(/^::ffff:/, ''));
  return !h || ownNames().has(h) || /^127\./.test(h);
}
