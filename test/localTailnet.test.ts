// Is this computer on a tailnet right now (security review, Dec 24 2026)? An address in Tailscale's range is dialled in
// plain HTTP only when a local Tailscale interface holds a tailnet address: the range alone could be anyone's network.
import { describe, it, expect } from 'vitest';
import type { NetworkInterfaceInfo } from 'os';
import { hasLocalTailnet } from '../electron/remote/localTailnet.js';

const v4 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv4', netmask: '255.255.255.255', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/32` });
const v6 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv6', netmask: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', mac: '00:00:00:00:00:00', internal: false, cidr: `${address}/128`, scopeid: 0 });

describe('hasLocalTailnet', () => {
  it.each([
    ['macOS (utun)', { utun17: [v4('100.115.249.117')] }],
    ['Linux (tailscale0)', { tailscale0: [v4('100.64.0.1')] }],
    ['Windows (Tailscale)', { Tailscale: [v4('100.127.255.254')] }],
    ['IPv6 only', { utun3: [v6('fd7a:115c:a1e0::e701:f9f2')] }],
  ])('is true on %s', (_label, ifaces) => {
    expect(hasLocalTailnet(ifaces)).toBe(true);
  });

  it.each([
    ['no interfaces', {}],
    ['a tailnet-range address on an ordinary interface (a carrier NAT, a hotel network)', { en0: [v4('100.100.1.2')] }],
    ['a utun of another VPN', { utun2: [v4('10.8.0.2')] }],
    ['an address just outside 100.64/10', { utun4: [v4('100.128.0.1')], tailscale0: [v4('100.63.255.255')] }],
    ['an IPv6 address outside Tailscale’s /48', { utun5: [v6('fd7a:115c:a1e1::1')] }],
    ['a name that only starts like it', { utunnel0: [v4('100.64.0.1')] }],
  ])('is false with %s', (_label, ifaces) => {
    expect(hasLocalTailnet(ifaces)).toBe(false);
  });
});
