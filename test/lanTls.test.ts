/**
 * Home-network HTTPS on the same port (server/lanTls.ts, server/lanTlsCert.ts; Nov 28 2026).
 * Real sockets on 127.0.0.1 and a throwaway folder; touches no real data dir.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, X509Certificate } from 'node:crypto';
import { createServer, request as httpRequest, type Server } from 'node:http';
import { request as httpsRequest, Agent } from 'node:https';
import { mkdtempSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, type AddressInfo } from 'node:net';
import type { TLSSocket, PeerCertificate } from 'node:tls';
import { WebSocketServer, WebSocket } from 'ws';
import { createSelfSignedCertificate } from '../server/lanTlsCert.js';
import {
  acceptTlsOnSamePort,
  fingerprintOf,
  loadOrCreateLanTlsIdentity,
  LAN_TLS_CERT_FILE,
  LAN_TLS_KEY_FILE,
  FINGERPRINT_RE,
  FIRST_BYTE_TIMEOUT_MS,
  type LanTlsIdentity,
} from '../server/lanTls.js';

describe('createSelfSignedCertificate', () => {
  it('makes a v3 server certificate Node can parse, matching its key, with the IPs given', () => {
    const made = createSelfSignedCertificate({ commonName: 'AASC test', ipAddresses: ['192.168.4.20', '010.1.1.1'] });
    const cert = new X509Certificate(made.certPem);
    expect(cert.subject).toBe('CN=AASC test');
    expect(cert.issuer).toBe('CN=AASC test');
    expect(cert.subjectAltName).toBe('DNS:localhost, IP Address:192.168.4.20'); // the padded address is dropped
    expect(cert.keyUsage).toEqual(['1.3.6.1.5.5.7.3.1']); // Node reports the extended key usage here: serverAuth
    expect(cert.ca).toBe(false);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(Buffer.compare(cert.raw, made.der)).toBe(0);
    const years = (new Date(cert.validTo).getTime() - Date.now()) / (365 * 86_400_000);
    expect(years).toBeGreaterThan(9.9);
  });

  it('writes GeneralizedTime for dates from 2050', () => {
    const made = createSelfSignedCertificate({ commonName: 'x', now: new Date('2045-01-01T00:00:00Z'), validDays: 3650 });
    expect(new Date(new X509Certificate(made.certPem).validTo).getUTCFullYear()).toBe(2054);
  });
});

describe('loadOrCreateLanTlsIdentity', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'lantls-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps one identity across starts, with the key readable by its owner only', () => {
    const first = loadOrCreateLanTlsIdentity(dir, { name: 'mac' });
    expect(first.fingerprint).toMatch(FINGERPRINT_RE);
    expect(first.fingerprint).toBe(createHash('sha256').update(new X509Certificate(first.certPem).raw).digest('hex'));
    expect(loadOrCreateLanTlsIdentity(dir).fingerprint).toBe(first.fingerprint);
    if (process.platform !== 'win32') expect(statSync(join(dir, LAN_TLS_KEY_FILE)).mode & 0o777).toBe(0o600);
  });

  it('replaces a damaged pair and one about to end', () => {
    const first = loadOrCreateLanTlsIdentity(dir);
    writeFileSync(join(dir, LAN_TLS_KEY_FILE), 'not a key');
    const second = loadOrCreateLanTlsIdentity(dir);
    expect(second.fingerprint).not.toBe(first.fingerprint);
    expect(fingerprintOf(readFileSync(join(dir, LAN_TLS_CERT_FILE), 'utf8'))).toBe(second.fingerprint);
    const late = loadOrCreateLanTlsIdentity(dir, { now: new Date(Date.now() + 3640 * 86_400_000) });
    expect(late.fingerprint).not.toBe(second.fingerprint);
  });
});

describe('acceptTlsOnSamePort', () => {
  let server: Server;
  let port: number;
  let identity: LanTlsIdentity;
  let dir: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'lantls-'));
    identity = loadOrCreateLanTlsIdentity(dir, { ipAddresses: ['127.0.0.1'] });
    server = createServer((req, res) => {
      const encrypted = (req.socket as TLSSocket).encrypted === true;
      res.end(JSON.stringify({ encrypted, peer: req.socket.remoteAddress, url: req.url }));
    });
    acceptTlsOnSamePort(server, identity);
    const wss = new WebSocketServer({ server });
    wss.on('connection', (ws, req) => {
      ws.on('message', (d) => ws.send(`${(req.socket as TLSSocket).encrypted === true ? 'tls' : 'plain'}:${String(d)}`));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  /** A client that accepts the certificate only when its SHA-256 is `pin`, as the phone does. */
  // Node calls checkServerIdentity only for a chain it trusts, so the certificate is also the client's anchor;
  // with `rejectUnauthorized: false` the check would never run and every pin would "pass".
  let pinChecks = 0;
  function pinned(pin: string) {
    return {
      agent: false, // a fresh connection: a kept-alive one was verified before and would skip the check
      ca: identity.certPem,
      checkServerIdentity: (_host: string, cert: PeerCertificate) => {
        pinChecks++;
        return createHash('sha256').update(cert.raw).digest('hex') === pin ? undefined : new Error('pin mismatch');
      },
    };
  }

  function get(kind: 'http' | 'https', path: string, extra: object = {}): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const send = kind === 'https' ? httpsRequest : httpRequest;
      const req = send({ host: '127.0.0.1', port, path, ...extra }, (res) => {
        let text = '';
        res.on('data', (c) => (text += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end();
    });
  }

  it('answers plain HTTP as before', async () => {
    const res = await get('http', '/api/auth/status');
    expect(res.body).toEqual({ encrypted: false, peer: '127.0.0.1', url: '/api/auth/status' });
  });

  it('answers HTTPS on the same port, with the peer address intact', async () => {
    const before = pinChecks;
    const res = await get('https', '/x', pinned(identity.fingerprint));
    expect(res.body).toEqual({ encrypted: true, peer: '127.0.0.1', url: '/x' });
    expect(pinChecks).toBe(before + 1); // the pin was really checked
  });

  it('keeps HTTPS connections alive across requests', async () => {
    const { agent: _fresh, ...pin } = pinned(identity.fingerprint);
    const agent = new Agent({ keepAlive: true, maxSockets: 1, ...pin });
    const a = await get('https', '/1', { agent });
    const b = await get('https', '/2', { agent });
    agent.destroy();
    expect([a.body.url, b.body.url]).toEqual(['/1', '/2']);
  });

  it('refuses a client pinning another certificate, and closes that connection', async () => {
    await expect(get('https', '/x', pinned('0'.repeat(64)))).rejects.toThrow(/pin mismatch/);
    expect((await get('http', '/still-up', { agent: false })).body.url).toBe('/still-up');
    // Every connection is counted down again: server.close() must not wait on the refused one (it did, once).
    await new Promise((r) => setTimeout(r, 100));
    const open = await new Promise<number>((resolve) => server.getConnections((_e, n) => resolve(n)));
    expect(open).toBe(0);
  });

  it('lets server.close() finish with HTTPS connections kept alive', async () => {
    const { agent: _fresh, ...pin } = pinned(identity.fingerprint);
    const agent = new Agent({ keepAlive: true, ...pin });
    await get('https', '/1', { agent });
    const closed = new Promise<boolean>((resolve) => {
      server.close(() => resolve(true));
      setTimeout(() => resolve(false), 2000);
    });
    server.closeAllConnections();
    expect(await closed).toBe(true);
    agent.destroy();
    server.listen(0, '127.0.0.1'); // afterEach closes it again
  });

  it('closes a connection that never sends a byte', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sock = connect(port, '127.0.0.1');
      const closed = new Promise<void>((resolve) => sock.on('close', () => resolve()));
      await new Promise((r) => sock.once('connect', r));
      await vi.waitFor(async () => {
        const n = await new Promise<number>((resolve) => server.getConnections((_e, c) => resolve(c)));
        expect(n).toBe(1);
      });
      vi.advanceTimersByTime(FIRST_BYTE_TIMEOUT_MS + 1);
      await closed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a connection that opens a TLS handshake and never finishes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const sock = connect(port, '127.0.0.1');
      sock.on('error', () => undefined);
      const closed = new Promise<void>((resolve) => sock.on('close', () => resolve()));
      await new Promise((r) => sock.once('connect', r));
      sock.write(Buffer.from([0x16])); // the first byte of a ClientHello, and nothing more
      await vi.waitFor(async () => {
        const n = await new Promise<number>((resolve) => server.getConnections((_e, c) => resolve(c)));
        expect(n).toBe(1);
      });
      await new Promise((r) => setImmediate(r)); // the sniffer has read the byte and started TLS
      vi.advanceTimersByTime(FIRST_BYTE_TIMEOUT_MS + 1);
      await closed;
    } finally {
      vi.useRealTimers();
    }
  });

  it('carries WebSockets over both ws and wss', async () => {
    const echo = (url: string, opts: object): Promise<string> =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(url, opts);
        ws.on('open', () => ws.send('hi'));
        ws.on('message', (d) => {
          resolve(String(d));
          ws.close();
        });
        ws.on('error', reject);
      });
    expect(await echo(`ws://127.0.0.1:${port}/ws`, {})).toBe('plain:hi');
    expect(await echo(`wss://127.0.0.1:${port}/ws`, pinned(identity.fingerprint))).toBe('tls:hi');
  });
});
