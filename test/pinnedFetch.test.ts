// Encrypted-only access (Dec 24 2026): this computer's own requests to a paired computer's same-port HTTPS, trusted by
// its pin (server/peers/pinnedFetch.ts), and peer control choosing it for a pinned session (peerClient.ts). A real TLS
// server on 127.0.0.1 with a throwaway certificate; no real pairing record or token.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer as createTcpServer, type AddressInfo, type Socket } from 'node:net';
import { acceptTlsOnSamePort, loadOrCreateLanTlsIdentity, type LanTlsIdentity } from '../server/lanTls.js';
import { pinnedFetch } from '../server/peers/pinnedFetch.js';
import { peerGet } from '../server/peers/peerClient.js';
import type { PeerAccess, PeerInfo, PeerSession } from '../server/peers/peerAccess.js';

let server: Server;
let port: number;
let dir: string;
let identity: LanTlsIdentity;
let seen: { url: string; auth: string | undefined; encrypted: boolean; body: string }[];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pinnedfetch-'));
  identity = loadOrCreateLanTlsIdentity(dir, { ipAddresses: ['127.0.0.1'] });
  seen = [];
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url ?? '', auth: req.headers.authorization, encrypted: (req.socket as { encrypted?: boolean }).encrypted === true, body });
      if (req.url === '/redirect') {
        res.writeHead(302, { location: '/elsewhere' }).end();
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ success: true, data: { url: req.url } }));
    });
  });
  acceptTlsOnSamePort(server, identity);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dir, { recursive: true, force: true });
});

describe('pinnedFetch', () => {
  it('talks to a server whose certificate matches the pin, with headers and a body', async () => {
    const res = await pinnedFetch(identity.fingerprint)(`https://127.0.0.1:${port}/x?y=1`, {
      method: 'POST',
      headers: { Authorization: 'Bearer t', 'Content-Type': 'application/json' },
      body: JSON.stringify({ a: 1 }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ success: true, data: { url: '/x?y=1' } });
    expect(seen).toEqual([{ url: '/x?y=1', auth: 'Bearer t', encrypted: true, body: '{"a":1}' }]);
  });

  it('refuses another certificate before a single request byte (the Bearer never leaves)', async () => {
    await expect(pinnedFetch('0'.repeat(64))(`https://127.0.0.1:${port}/x`, { headers: { Authorization: 'Bearer t' } }))
      .rejects.toThrow(/pin/i);
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toEqual([]);
  });

  it('refuses a plain http URL and a malformed pin without connecting', async () => {
    await expect(pinnedFetch(identity.fingerprint)(`http://127.0.0.1:${port}/x`, {})).rejects.toThrow();
    await expect(pinnedFetch('not-a-pin')(`https://127.0.0.1:${port}/x`, {})).rejects.toThrow();
    expect(seen).toEqual([]);
  });

  it('never follows a redirect', async () => {
    await expect(pinnedFetch(identity.fingerprint)(`https://127.0.0.1:${port}/redirect`, { redirect: 'error' })).rejects.toThrow(/redirect/i);
  });

  it('gives up when its signal ends', async () => {
    const quiet = createServer(() => undefined); // never answers
    acceptTlsOnSamePort(quiet, identity);
    await new Promise<void>((resolve) => quiet.listen(0, '127.0.0.1', resolve));
    const quietPort = (quiet.address() as AddressInfo).port;
    try {
      await expect(pinnedFetch(identity.fingerprint)(`https://127.0.0.1:${quietPort}/x`, { signal: AbortSignal.timeout(100) }))
        .rejects.toMatchObject({ name: expect.stringMatching(/TimeoutError|AbortError/) });
    } finally {
      quiet.closeAllConnections();
      await new Promise<void>((resolve) => quiet.close(() => resolve()));
    }
  });
});

describe('pinnedFetch against a peer that stalls before TLS', () => {
  it('closes its connection when its signal ends mid-handshake', async () => {
    const held: Socket[] = [];
    const closedOnServer: Promise<void>[] = [];
    const stall = createTcpServer((s) => {
      held.push(s);
      closedOnServer.push(new Promise((resolve) => s.on('close', () => resolve())));
      s.on('error', () => undefined);
      s.resume(); // read (and drop) the ClientHello, so the client's hang-up is seen
    });
    await new Promise<void>((resolve) => stall.listen(0, '127.0.0.1', resolve));
    const stallPort = (stall.address() as AddressInfo).port;
    try {
      await expect(pinnedFetch(identity.fingerprint)(`https://127.0.0.1:${stallPort}/x`, { signal: AbortSignal.timeout(100) }))
        .rejects.toMatchObject({ name: expect.stringMatching(/TimeoutError|AbortError/) });
      expect(held).toHaveLength(1);
      await Promise.race([
        closedOnServer[0],
        new Promise((_r, reject) => setTimeout(() => reject(new Error('the stalled connection was left open')), 1000)),
      ]);
    } finally {
      for (const s of held) s.destroy();
      await new Promise<void>((resolve) => stall.close(() => resolve()));
    }
  });
});

describe('peer control over a pinned https origin', () => {
  const air: PeerInfo = { id: 'rec-air-1', name: 'MacBook-Air', status: 'active', origin: 'account', lastSeenAt: 1 };
  const access = (session: PeerSession): PeerAccess => ({ list: () => [air], selfName: () => 'Pro', session: async () => session });

  it('reads through the pin when the session carries one', async () => {
    const r = await peerGet({ access: access({ ok: true, origin: `https://127.0.0.1:${port}`, token: 't1', via: 'https', fp: identity.fingerprint }) }, air, '/sessions', 'c');
    expect(r).toEqual({ ok: true, data: { url: '/api/peer-control/sessions' } });
    expect(seen[0]).toMatchObject({ auth: 'Bearer t1', encrypted: true });
  });

  it('answers offline, sending nothing, when the certificate is not the pinned one', async () => {
    const r = await peerGet({ access: access({ ok: true, origin: `https://127.0.0.1:${port}`, token: 't1', via: 'https', fp: 'ab'.repeat(32) }) }, air, '/sessions', 'c');
    expect(r).toMatchObject({ ok: false, reason: 'offline' });
    expect(seen).toEqual([]);
  });
});
