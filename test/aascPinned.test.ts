/**
 * The `aasc` client's sockets to a pinned server (encrypted-only network access, Dec 24 2026): the attach/watch
 * WebSocket and the cp stream request. Real TLS on 127.0.0.1 with throwaway certificates; nothing else is touched.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { createSelfSignedCertificate } from '../server/lanTlsCert.js';
import { fingerprintOf } from '../server/lanTls.js';
import { openWebSocket } from '../cli/client/attach.js';
import { rawRequest } from '../cli/client/cp.js';
import type { Connection } from '../cli/client/connect.js';
import { get as httpGet } from 'node:http';
import { browserPlan, openPinnedProxy } from '../cli/client/pinnedProxy.js';

const ident = createSelfSignedCertificate({ commonName: 'AASC test', ipAddresses: ['127.0.0.1'] });
const PIN = fingerprintOf(ident.certPem);
const OTHER_PIN = fingerprintOf(createSelfSignedCertificate({ commonName: 'AASC other' }).certPem);

let server: HttpsServer;
let wss: WebSocketServer;
let port: number;
let upgrades = 0;
let requests = 0;

beforeAll(async () => {
  server = createHttpsServer({ key: ident.keyPem, cert: ident.certPem }, (req, res) => {
    requests += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ auth: req.headers.authorization ?? null }));
  });
  server.on('upgrade', () => { upgrades += 1; });
  wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => ws.send('hello'));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  wss.close();
  await new Promise<void>((r) => server.close(() => r()));
});

const settle = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

function conn(pin?: string): Connection {
  return {
    server: { name: 'vps' } as Connection['server'],
    auth: { origin: `https://127.0.0.1:${port}`, bearer: 'tok', clientId: 'aasc-x', label: 'aasc on test' },
    via: 'lan', ...(pin ? { pin } : {}), request: async () => ({ status: 0, data: null }), close: () => undefined,
  };
}

describe('openWebSocket with a pin', () => {
  it('opens a wss socket to the pinned server', async () => {
    const ws = openWebSocket(`wss://127.0.0.1:${port}/ws`, { Authorization: 'Bearer tok' }, PIN);
    const first = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d) => resolve(String(d)));
      ws.once('error', reject);
    });
    expect(first).toBe('hello');
    ws.close();
  });

  it('with the wrong pin, errors before the upgrade and its token go out', async () => {
    const before = upgrades;
    const ws = openWebSocket(`wss://127.0.0.1:${port}/ws`, { Authorization: 'Bearer tok' }, OTHER_PIN);
    await new Promise<void>((resolve) => { ws.once('error', () => resolve()); });
    await settle();
    expect(upgrades).toBe(before);
  });
});

describe('cp’s rawRequest with a pin', () => {
  it('reaches the pinned server', async () => {
    const res = await rawRequest(conn(PIN), 'GET', '/api/x', {});
    expect(res.statusCode).toBe(200);
    res.resume();
  });

  it('with the wrong pin, the request (and its bearer) never reaches the server', async () => {
    const before = requests;
    await expect(rawRequest(conn(OTHER_PIN), 'GET', '/api/x', {})).rejects.toThrow();
    await settle();
    expect(requests).toBe(before);
  });

  it('with no pin, Node’s own CA check refuses the self-signed certificate', async () => {
    const before = requests;
    await expect(rawRequest(conn(), 'GET', '/api/x', {})).rejects.toThrow();
    await settle();
    expect(requests).toBe(before);
  });
});

// Security review (Dec 24 2026): `aasc open` never shows a browser an unpinned certificate to click past. A pinned
// server is opened through a loopback proxy whose every connection is checked against the pin first.
describe('aasc open through a pinned loopback proxy', () => {
  const get = (url: string): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
    httpGet(url, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString() }));
    }).on('error', reject);
  });

  it('listens on 127.0.0.1 only and passes requests to the pinned server', async () => {
    const proxy = await openPinnedProxy({ host: '127.0.0.1', port, pin: PIN });
    try {
      expect(proxy.address).toBe('127.0.0.1');
      const res = await get(`http://127.0.0.1:${proxy.port}/api/x`);
      expect(res.status).toBe(200);
    } finally {
      await proxy.close();
    }
  });

  it('with the wrong pin, the browser’s request (its password) never reaches the server', async () => {
    const before = requests;
    const proxy = await openPinnedProxy({ host: '127.0.0.1', port, pin: OTHER_PIN });
    try {
      await expect(get(`http://127.0.0.1:${proxy.port}/api/auth/login`)).rejects.toThrow();
      await settle();
      expect(requests).toBe(before);
    } finally {
      await proxy.close();
    }
  });

  it('opens Tailscale directly, a pinned address through the proxy, and refuses an unpinned https address', () => {
    const base = conn();
    expect(browserPlan({ ...base, via: 'tailnet', auth: { ...base.auth, origin: 'http://100.101.102.103:3333' } }))
      .toEqual({ kind: 'direct', url: 'http://100.101.102.103:3333/' });
    expect(browserPlan({ ...conn(PIN), auth: { ...base.auth, origin: 'https://192.168.1.20:3333' } }))
      .toEqual({ kind: 'proxy', host: '192.168.1.20', port: 3333, pin: PIN });
    expect(() => browserPlan({ ...base, auth: { ...base.auth, origin: 'https://192.168.1.20:3333' } })).toThrow(/won’t open/);
  });
});
