/**
 * Encrypted-only network access (server/plainHttpGate.ts, Dec 24 2026): the main port refuses plain HTTP from any
 * peer that is neither this computer nor a verified Tailscale peer, at the connection, before Express or the
 * WebSocket upgrade. Real sockets on 127.0.0.1; the "LAN" and "Tailscale" peers come from the address seam.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { connect, type AddressInfo, type Socket } from 'node:net';
import type { PeerCertificate, TLSSocket } from 'node:tls';
import { WebSocketServer, WebSocket } from 'ws';
import { acceptTlsOnSamePort, loadOrCreateLanTlsIdentity, type LanTlsIdentity } from '../server/lanTls.js';
import {
  guardPlainHttp,
  mayUsePlainHttp,
  isTailscalePeerAddress,
  createOwnTailnetAddresses,
  credentialsIn,
  createExposedTokenHandler,
  plainLanAllowedByEnv,
  TLS_REQUIRED_RESPONSE,
  REFUSE_WAIT_MS,
} from '../server/plainHttpGate.js';
import type { TailscaleStatus } from '../src/types/remoteAccess.js';

const EXPECTED_BODY = '{"code":"TLS_REQUIRED","error":"This AASC accepts only encrypted connections. Pair again, or use Tailscale."}';
const EXPECTED_RESPONSE =
  'HTTP/1.1 426 Upgrade Required\r\nConnection: close\r\nContent-Type: application/json\r\n'
  + `Content-Length: ${Buffer.byteLength(EXPECTED_BODY)}\r\n\r\n${EXPECTED_BODY}`;

const OWN_TAILNET = '100.88.1.1';
const OWN_TAILNET_V6 = 'fd7a:115c:a1e0::1234';

type Peer = { remote: string; local: string } | null;

describe('the refusal', () => {
  it('is exactly the contract bytes', () => {
    expect(TLS_REQUIRED_RESPONSE).toBe(EXPECTED_RESPONSE);
  });
});

describe('isTailscalePeerAddress', () => {
  it('takes 100.64.0.0/10 and fd7a:115c:a1e0::/48, with mapped and upper-case forms', () => {
    for (const a of ['100.64.0.1', '100.127.255.254', '::ffff:100.100.1.2', 'fd7a:115c:a1e0::1', 'FD7A:115C:A1E0:ab12:4843:cd96:625e:1234']) {
      expect(isTailscalePeerAddress(a), a).toBe(true);
    }
  });
  it('refuses everything else', () => {
    for (const a of ['100.63.255.255', '100.128.0.1', '192.168.1.2', '127.0.0.1', 'fd7a:115c:a1e1::1', 'fd7a:115c::1', 'fd7b:115c:a1e0::1', '', 'garbage', '100.064.1.1']) {
      expect(isTailscalePeerAddress(a), a).toBe(false);
    }
  });
});

describe('mayUsePlainHttp', () => {
  const own = () => new Set([OWN_TAILNET, OWN_TAILNET_V6]);
  it('allows loopback, mapped or not, from anywhere in 127.0.0.0/8', () => {
    expect(mayUsePlainHttp('127.0.0.1', '127.0.0.1', own)).toBe(true);
    expect(mayUsePlainHttp('::ffff:127.0.0.1', '::ffff:127.0.0.1', own)).toBe(true);
    expect(mayUsePlainHttp('::1', '::1', own)).toBe(true);
    expect(mayUsePlainHttp('127.0.0.2', '127.0.0.1', own)).toBe(true);
  });
  it('allows a Tailscale peer only on this machine’s own Tailscale address', () => {
    expect(mayUsePlainHttp('100.101.2.3', OWN_TAILNET, own)).toBe(true);
    expect(mayUsePlainHttp('::ffff:100.101.2.3', `::ffff:${OWN_TAILNET}`, own)).toBe(true);
    expect(mayUsePlainHttp('fd7a:115c:a1e0::99', OWN_TAILNET_V6, own)).toBe(true);
    // A carrier-grade NAT neighbour reaching this machine's 100.64/10 lease on another interface.
    expect(mayUsePlainHttp('100.101.2.3', '100.70.0.5', own)).toBe(false);
    // A tailnet-looking peer reaching the LAN address.
    expect(mayUsePlainHttp('100.101.2.3', '192.168.1.5', own)).toBe(false);
  });
  it('allows this machine reaching itself on its own LAN address (a browser here opening http://<lan>:<port>)', () => {
    expect(mayUsePlainHttp('192.168.1.5', '192.168.1.5', own)).toBe(true);
    expect(mayUsePlainHttp('::ffff:192.168.1.5', '192.168.1.5', own)).toBe(true);
    expect(mayUsePlainHttp('192.168.1.6', '192.168.1.5', own)).toBe(false);
    expect(mayUsePlainHttp('', '', own)).toBe(false);
    expect(mayUsePlainHttp(undefined, undefined, own)).toBe(false);
  });

  it('refuses LAN, public, unknown and empty peers', () => {
    for (const remote of ['192.168.1.20', '::ffff:192.168.1.20', '10.0.0.2', '8.8.8.8', 'fe80::1', '', undefined]) {
      expect(mayUsePlainHttp(remote, '192.168.1.5', own), String(remote)).toBe(false);
    }
  });
});

describe('credentialsIn', () => {
  it('finds the session tokens an old client sends in clear: cookie, Bearer and ?token=', () => {
    const req = 'GET /ws?clientId=x&token=tok-query HTTP/1.1\r\nHost: 192.168.1.5:3333\r\n'
      + 'Cookie: theme=dark; auth_token=tok-cookie; other=1\r\nauthorization: Bearer tok-bearer\r\n\r\n';
    expect(credentialsIn(Buffer.from(req)).sort()).toEqual(['tok-bearer', 'tok-cookie', 'tok-query']);
  });

  it('finds nothing in a request without credentials, a non-HTTP chunk, or past the first 8 KB', () => {
    expect(credentialsIn(Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n'))).toEqual([]);
    expect(credentialsIn(Buffer.from([0x16, 0x03, 0x01, 0x00]))).toEqual([]);
    const late = `GET / HTTP/1.1\r\nX-Pad: ${'a'.repeat(9000)}\r\nAuthorization: Bearer late\r\n\r\n`;
    expect(credentialsIn(Buffer.from(late))).toEqual([]);
  });
});

describe('createExposedTokenHandler', () => {
  it('revokes every token it is handed and says so once at warn, never with a token in the text', () => {
    const revoked: string[] = [];
    const warn = vi.fn();
    const debug = vi.fn();
    const handle = createExposedTokenHandler({ revoke: (t) => { revoked.push(t); return t !== 'unknown-token'; }, warn, debug });
    handle(['secret-a', 'unknown-token'], '192.168.1.20');
    handle(['secret-b'], '192.168.1.21');
    expect(revoked).toEqual(['secret-a', 'unknown-token', 'secret-b']);
    expect(warn).toHaveBeenCalledTimes(1);
    const said = [...warn.mock.calls, ...debug.mock.calls].flat().join(' ');
    expect(said).not.toMatch(/secret-a|secret-b|unknown-token/);
    expect(said).toContain('192.168.1.20');
  });

  it('says nothing when none of the tokens was a live session', () => {
    const warn = vi.fn();
    createExposedTokenHandler({ revoke: () => false, warn, debug: vi.fn() })(['stale'], '192.168.1.20');
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('plainLanAllowedByEnv', () => {
  it('is on only for AASC_ALLOW_PLAIN_LAN=1', () => {
    expect(plainLanAllowedByEnv({ AASC_ALLOW_PLAIN_LAN: '1' })).toBe(true);
    expect(plainLanAllowedByEnv({ AASC_ALLOW_PLAIN_LAN: 'true' })).toBe(false);
    expect(plainLanAllowedByEnv({})).toBe(false);
  });
});

describe('guardPlainHttp on a real server', () => {
  let server: Server;
  let port: number;
  let dir: string;
  let identity: LanTlsIdentity;
  /** What the seam says about the next connection; null = the socket's real addresses (127.0.0.1). */
  let peer: Peer;
  let handled: number;
  let exposed: { tokens: string[]; remote: string }[];

  async function start(opts: { tls: boolean }): Promise<void> {
    handled = 0;
    exposed = [];
    server = createServer((req, res) => {
      handled++;
      const encrypted = (req.socket as TLSSocket).encrypted === true;
      res.end(JSON.stringify({ encrypted, url: req.url }));
    });
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws) => ws.on('message', (d) => ws.send(`echo:${String(d)}`)));
    // The order index.ts uses: the gate first, so the TLS sniffer hands it the decrypted socket.
    guardPlainHttp(server, {
      ownTailnetAddresses: () => new Set([OWN_TAILNET, OWN_TAILNET_V6]),
      addressesOf: (socket: Socket) => peer ?? { remote: socket.remoteAddress ?? '', local: socket.localAddress ?? '' },
      onCredentials: (tokens, remote) => exposed.push({ tokens, remote }),
    });
    if (opts.tls) acceptTlsOnSamePort(server, identity);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'plaingate-'));
    identity = loadOrCreateLanTlsIdentity(dir, { ipAddresses: ['127.0.0.1'] });
    peer = null;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  /** Send a raw request and collect every byte until the server closes. */
  function raw(request: string): Promise<{ text: string; closed: boolean }> {
    return new Promise((resolve, reject) => {
      const sock = connect(port, '127.0.0.1');
      let text = '';
      sock.on('data', (c) => (text += c.toString('utf8')));
      sock.on('end', () => {
        sock.end();
        resolve({ text, closed: true });
      });
      sock.on('error', reject);
      sock.on('connect', () => sock.write(request));
    });
  }

  function get(kind: 'http' | 'https', path: string, extra: object = {}): Promise<{ status: number; text: string }> {
    return new Promise((resolve, reject) => {
      const send = kind === 'https' ? httpsRequest : httpRequest;
      const req = send({ host: '127.0.0.1', port, path, agent: false, ...extra }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  let pinChecks = 0;
  const pinned = (pin: string) => ({
    ca: identity.certPem,
    checkServerIdentity: (_host: string, cert: PeerCertificate) => {
      pinChecks++;
      return createHash('sha256').update(cert.raw).digest('hex') === pin ? undefined : new Error('pin mismatch');
    },
  });

  for (const tls of [true, false]) {
    describe(tls ? 'with HTTPS on the same port' : 'with HTTPS off (AASC_LAN_TLS=0 or a failed setup)', () => {
      beforeEach(() => start({ tls }));

      it('answers a plain request from a LAN peer with exactly the 426 bytes, then closes; the app never sees it', async () => {
        peer = { remote: '192.168.1.20', local: '192.168.1.5' };
        const res = await raw('GET /api/auth/status HTTP/1.1\r\nHost: 192.168.1.5\r\n\r\n');
        expect(res.text).toBe(EXPECTED_RESPONSE);
        expect(res.closed).toBe(true);
        expect(handled).toBe(0);
      });

      it('hands over the session tokens a refused request carried in clear, and still refuses it', async () => {
        peer = { remote: '192.168.1.20', local: '192.168.1.5' };
        const res = await raw('GET /api/sessions?token=q1 HTTP/1.1\r\nHost: 192.168.1.5\r\nCookie: auth_token=c1\r\nAuthorization: Bearer b1\r\n\r\n');
        expect(res.text).toBe(EXPECTED_RESPONSE);
        expect(exposed).toHaveLength(1);
        expect(exposed[0].remote).toBe('192.168.1.20');
        expect(exposed[0].tokens.sort()).toEqual(['b1', 'c1', 'q1']);
        expect(handled).toBe(0);
      });

      it('serves this machine reaching its own LAN address', async () => {
        peer = { remote: '192.168.1.5', local: '192.168.1.5' };
        expect((await get('http', '/self')).status).toBe(200);
        expect(exposed).toEqual([]);
      });

      it('refuses a public peer and an IPv4-mapped LAN peer the same way', async () => {
        for (const remote of ['203.0.113.9', '::ffff:192.168.1.20']) {
          peer = { remote, local: '::ffff:192.168.1.5' };
          const res = await get('http', '/x');
          expect(res.status).toBe(426);
          expect(JSON.parse(res.text)).toEqual({ code: 'TLS_REQUIRED', error: 'This AASC accepts only encrypted connections. Pair again, or use Tailscale.' });
        }
        expect(handled).toBe(0);
      });

      it('refuses a WebSocket upgrade from a LAN peer with the same 426', async () => {
        peer = { remote: '192.168.1.20', local: '192.168.1.5' };
        const status = await new Promise<number>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
          ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
          ws.on('open', () => reject(new Error('upgraded')));
          ws.on('error', () => undefined);
        });
        expect(status).toBe(426);
      });

      it('serves plain HTTP and WebSockets from this computer', async () => {
        const res = await get('http', '/local');
        expect(res.status).toBe(200);
        expect(JSON.parse(res.text)).toEqual({ encrypted: false, url: '/local' });
        const echoed = await new Promise<string>((resolve, reject) => {
          const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
          ws.on('open', () => ws.send('hi'));
          ws.on('message', (d) => {
            resolve(String(d));
            ws.close();
          });
          ws.on('error', reject);
        });
        expect(echoed).toBe('echo:hi');
      });

      it('serves plain HTTP from a verified Tailscale peer (IPv4 and IPv6), not from a 100.64/10 peer on another address', async () => {
        peer = { remote: '100.101.2.3', local: OWN_TAILNET };
        expect((await get('http', '/ts')).status).toBe(200);
        peer = { remote: 'fd7a:115c:a1e0::99', local: OWN_TAILNET_V6 };
        expect((await get('http', '/ts6')).status).toBe(200);
        peer = { remote: '100.101.2.3', local: '100.70.0.5' };
        expect((await get('http', '/cgnat')).status).toBe(426);
        expect(handled).toBe(2);
      });

      it('closes a refused connection that never sends a byte', async () => {
        peer = { remote: '192.168.1.20', local: '192.168.1.5' };
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        try {
          const sock = connect(port, '127.0.0.1');
          const closed = new Promise<void>((resolve) => sock.on('close', () => resolve()));
          sock.on('error', () => undefined);
          await new Promise((r) => sock.once('connect', r));
          await vi.waitFor(async () => {
            const n = await new Promise<number>((resolve) => server.getConnections((_e, c) => resolve(c)));
            expect(n).toBe(1);
          });
          vi.advanceTimersByTime(Math.max(REFUSE_WAIT_MS, 30_000) + 1);
          await closed;
        } finally {
          vi.useRealTimers();
        }
      });
    });
  }

  describe('TLS from anywhere', () => {
    beforeEach(() => start({ tls: true }));

    it('serves a pinned HTTPS client from a LAN peer while plain from that peer stays refused', async () => {
      peer = { remote: '192.168.1.20', local: '192.168.1.5' };
      const before = pinChecks;
      const res = await get('https', '/secure', pinned(identity.fingerprint));
      expect(pinChecks).toBe(before + 1);
      expect(res.status).toBe(200);
      expect(JSON.parse(res.text)).toEqual({ encrypted: true, url: '/secure' });
      expect((await get('http', '/plain')).status).toBe(426);
    });

    it('carries wss from a LAN peer', async () => {
      peer = { remote: '192.168.1.20', local: '192.168.1.5' };
      const echoed = await new Promise<string>((resolve, reject) => {
        const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, pinned(identity.fingerprint));
        ws.on('open', () => ws.send('hi'));
        ws.on('message', (d) => {
          resolve(String(d));
          ws.close();
        });
        ws.on('error', reject);
      });
      expect(echoed).toBe('echo:hi');
    });
  });

  it('without HTTPS, a TLS hello from a LAN peer gets no service', async () => {
    await start({ tls: false });
    peer = { remote: '192.168.1.20', local: '192.168.1.5' };
    await expect(get('https', '/x', pinned(identity.fingerprint))).rejects.toThrow();
    expect(handled).toBe(0);
  });

  it('gives the old listeners back when undone', async () => {
    const s = createServer();
    const before = s.listeners('connection');
    const undo = guardPlainHttp(s, { ownTailnetAddresses: () => new Set() });
    expect(s.listeners('connection')).not.toEqual(before);
    undo();
    expect(s.listeners('connection')).toEqual(before);
    // afterEach closes `server`: give it one.
    await start({ tls: false });
  });
});

describe('createOwnTailnetAddresses', () => {
  const v4 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv4', internal: false, netmask: '', mac: '', cidr: null }) as NetworkInterfaceInfo;
  const v6 = (address: string): NetworkInterfaceInfo => ({ address, family: 'IPv6', internal: false, netmask: '', mac: '', cidr: null, scopeid: 0 }) as NetworkInterfaceInfo;
  const status = (state: TailscaleStatus['state'], address: string | null): TailscaleStatus =>
    ({ state, address, account: null, tailnet: null, dnsName: null });

  it('before the probe answers counts only an IPv4 on an interface that is clearly Tailscale’s, then takes the probe’s', async () => {
    let resolveProbe: (s: TailscaleStatus) => void = () => undefined;
    const probe = { status: vi.fn(() => new Promise<TailscaleStatus>((r) => (resolveProbe = r))) };
    const own = createOwnTailnetAddresses({
      probe,
      // en0's 100.70.0.5 is a carrier-grade NAT lease; utun7's 100.96.0.2 could be Cloudflare WARP (100.96.0.0/12):
      // neither is this machine's Tailscale address. A macOS utun can't be told apart, so its IPv4 waits for the probe.
      interfaces: () => ({
        en0: [v4('100.70.0.5')], utun7: [v4('100.96.0.2')], utun4: [v4(OWN_TAILNET), v6(OWN_TAILNET_V6)],
        tailscale0: [v4('100.99.0.1')],
      }),
    });
    // Before the probe answers: never a blocking call.
    expect([...own()].sort()).toEqual(['100.99.0.1', OWN_TAILNET_V6].sort());
    expect(probe.status).toHaveBeenCalledTimes(1);
    resolveProbe(status('connected', OWN_TAILNET));
    await vi.waitFor(() => expect([...own()].sort()).toEqual([OWN_TAILNET, OWN_TAILNET_V6].sort()));
  });

  it('holds no IPv4 while Tailscale is not connected, and keeps Tailscale’s own IPv6 prefix only', async () => {
    const probe = { status: vi.fn(async () => status('stopped', null)) };
    const own = createOwnTailnetAddresses({
      probe,
      // Tailscale's IPv6 prefix counts on a tunnel interface only, never on a real NIC.
      interfaces: () => ({ en0: [v4('100.70.0.5'), v6('fd00::1'), v6('fd7a:115c:a1e0::5')], utun4: [v6(OWN_TAILNET_V6)] }),
    });
    own();
    await vi.waitFor(() => expect([...own()]).toEqual([OWN_TAILNET_V6]));
  });

  it('asks the probe at most once per max age, and again once that passes', async () => {
    let t = 0;
    const probe = { status: vi.fn(async () => status('connected', OWN_TAILNET)) };
    const own = createOwnTailnetAddresses({ probe, interfaces: () => ({}), now: () => t, maxAgeMs: 30_000 });
    own();
    await new Promise((r) => setTimeout(r, 0)); // the probe's answer is in
    for (let i = 0; i < 50; i++) own();
    expect(probe.status).toHaveBeenCalledTimes(1);
    t = 30_001;
    own();
    expect(probe.status).toHaveBeenCalledTimes(2);
  });

  it('survives a probe that throws and interfaces that cannot be read', async () => {
    const own = createOwnTailnetAddresses({
      probe: { status: () => Promise.reject(new Error('boom')) },
      interfaces: () => {
        throw new Error('no ifaddrs');
      },
    });
    expect([...own()]).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    expect([...own()]).toEqual([]);
  });
});
