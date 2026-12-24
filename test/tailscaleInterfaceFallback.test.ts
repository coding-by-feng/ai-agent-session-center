// The Tailscale probe without a usable CLI answer (Dec 24 2026 security review): the interface may stand in only when
// it is clearly Tailscale's. A carrier-grade NAT lease on the LAN (or another VPN's 100.64/10 address) must never be
// reported as this machine's Tailscale address: the plain-HTTP gate, the pairing link's ts=, /paths and the account
// directory all read it. The real (mocked) interface list; no CLI is installed.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { NetworkInterfaceInfo } from 'os';

const mockNetworkInterfaces = vi.fn();
vi.mock('os', async (importOriginal) => ({ ...(await importOriginal<typeof import('os')>()), networkInterfaces: () => mockNetworkInterfaces() }));

const v4 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null }) as NetworkInterfaceInfo;

let createTailscaleProbe: typeof import('../server/tailscaleStatus.js').createTailscaleProbe;
beforeEach(async () => {
  vi.resetModules();
  ({ createTailscaleProbe } = await import('../server/tailscaleStatus.js'));
});

const noCli = { exists: async () => false };

describe('the probe with no Tailscale CLI', () => {
  it('reports no address for a carrier-grade NAT lease on en0', async () => {
    mockNetworkInterfaces.mockReturnValue({ en0: [v4('100.70.0.5')] });
    expect(await createTailscaleProbe(noCli).status()).toMatchObject({ state: 'not-installed', address: null });
  });

  it('reports no address for a macOS utun (Cloudflare WARP sits in 100.96.0.0/12)', async () => {
    mockNetworkInterfaces.mockReturnValue({ utun4: [v4('100.96.0.2')] });
    expect(await createTailscaleProbe(noCli).status()).toMatchObject({ state: 'not-installed', address: null });
  });

  it('takes tailscale0’s address (a tailscaled whose CLI lives elsewhere)', async () => {
    mockNetworkInterfaces.mockReturnValue({ en0: [v4('100.70.0.5')], tailscale0: [v4('100.99.0.1')] });
    expect(await createTailscaleProbe(noCli).status()).toMatchObject({ state: 'connected', address: '100.99.0.1' });
  });
});
