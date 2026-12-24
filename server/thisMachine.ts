// thisMachine.ts — does a host name this machine, however it is spelled? The remote folder rule (F-1) and Full
// control's launch guards use it, so `LocalHost` or the Mac's own LAN address is never an SSH way round them.
import { hostname, networkInterfaces } from 'node:os';

function ownNames(): Set<string> {
  const names = ['localhost', '127.0.0.1', '::1', '0.0.0.0'];
  try {
    const h = hostname();
    names.push(h, `${h}.local`); // macOS mDNS
    for (const addrs of Object.values(networkInterfaces())) for (const addr of addrs ?? []) names.push(addr.address);
  } catch { /* the fixed names are enough */ }
  return new Set(names.map((n) => n.toLowerCase()));
}

const OWN_NAMES = ownNames();

/** Case, a trailing dot, any 127.x and a mapped IPv4 all count; no host is this machine. */
export function isThisMachineHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '').replace(/^::ffff:/, '');
  return !h || OWN_NAMES.has(h) || /^127\./.test(h);
}
