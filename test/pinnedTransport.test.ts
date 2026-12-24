/**
 * The pinned HTTPS transport (electron/remote/pinnedTransport.ts; encrypted-only network access, Dec 24 2026).
 * Real TLS sockets on 127.0.0.1 with throwaway certificates from the server's own helper; nothing else is touched.
 *
 * The property that matters most: with the wrong pin, the server receives NOT ONE decrypted byte, so no request line,
 * header, password, pairing code or token ever reaches a certificate that isn't the paired one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer as createTlsServer, type Server as TlsServer, type TLSSocket } from 'node:tls';
import { createServer as createHttpsServer, type Server as HttpsServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { createSelfSignedCertificate } from '../server/lanTlsCert.js';
import { fingerprintOf } from '../server/lanTls.js';
import {
  connectPinned, createPinnedFetch, fingerprintOfPem, isTlsPin, pinnedWsOptions, PinMismatch, TLS_PIN,
} from '../electron/remote/pinnedTransport.js';

const ident = createSelfSignedCertificate({ commonName: 'AASC test', ipAddresses: ['127.0.0.1'] });
const PIN = fingerprintOf(ident.certPem);
const OTHER_PIN = fingerprintOf(createSelfSignedCertificate({ commonName: 'AASC other' }).certPem);

/** A TLS server that records every decrypted byte each connection sends, and answers one fixed HTTP response. */
function recordingServer(): Promise<{ server: TlsServer; port: number; received: () => number; connections: () => number }> {
  let bytes = 0;
  let conns = 0;
  const server = createTlsServer({ key: ident.keyPem, cert: ident.certPem }, (socket: TLSSocket) => {
    conns += 1;
    socket.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (chunk.toString('latin1').includes('\r\n\r\n')) {
        socket.end('HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{"ok":true}');
      }
    });
    socket.on('error', () => undefined);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      server, port: (server.address() as AddressInfo).port, received: () => bytes, connections: () => conns,
    }));
  });
}

const settle = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('pins', () => {
  it('a pin is 64 lowercase hex, the same rule as the server’s', () => {
    expect(isTlsPin(PIN)).toBe(true);
    expect(TLS_PIN.test(PIN.toUpperCase())).toBe(false);
    expect(isTlsPin('ab')).toBe(false);
    expect(isTlsPin(undefined)).toBe(false);
  });

  it('fingerprintOfPem agrees with the server’s fingerprintOf', () => {
    expect(fingerprintOfPem(ident.certPem)).toBe(PIN);
    expect(fingerprintOfPem('not a certificate')).toBeNull();
  });
});

describe('connectPinned', () => {
  let rec: Awaited<ReturnType<typeof recordingServer>>;
  beforeAll(async () => { rec = await recordingServer(); });
  afterAll(() => new Promise<void>((r) => rec.server.close(() => r())));

  it('resolves for the pinned certificate', async () => {
    const socket = await connectPinned('127.0.0.1', rec.port, PIN);
    expect(socket.encrypted).toBe(true);
    socket.destroy();
  });

  it('refuses another certificate and the server receives nothing', async () => {
    const before = rec.received();
    await expect(connectPinned('127.0.0.1', rec.port, OTHER_PIN)).rejects.toBeInstanceOf(PinMismatch);
    await settle();
    expect(rec.received()).toBe(before);
  });

  it('refuses a malformed pin without dialling', async () => {
    const before = rec.connections();
    await expect(connectPinned('127.0.0.1', rec.port, 'ABC')).rejects.toBeInstanceOf(PinMismatch);
    await settle();
    expect(rec.connections()).toBe(before);
  });
});

describe('createPinnedFetch', () => {
  let rec: Awaited<ReturnType<typeof recordingServer>>;
  beforeAll(async () => { rec = await recordingServer(); });
  afterAll(() => new Promise<void>((r) => rec.server.close(() => r())));

  it('reaches the pinned server and reads its answer', async () => {
    const f = createPinnedFetch(() => Promise.reject(new Error('base must not be used')));
    const res = await f(`https://127.0.0.1:${rec.port}/api/mobile/challenge`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"deviceId":"x"}', pin: PIN,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('with the wrong pin, fails and not one byte of the request (its password, code or token) reaches the server', async () => {
    const before = rec.received();
    const f = createPinnedFetch(() => Promise.reject(new Error('base must not be used')));
    await expect(f(`https://127.0.0.1:${rec.port}/api/auth/login`, {
      method: 'POST', headers: { Authorization: 'Bearer secret-token' }, body: '{"password":"hunter2"}', pin: OTHER_PIN,
    })).rejects.toThrow();
    await settle();
    expect(rec.received()).toBe(before);
  });

  it('an https URL without a pin goes to the base fetch, whose CA check refuses a self-signed certificate', async () => {
    const before = rec.received();
    const f = createPinnedFetch();
    await expect(f(`https://127.0.0.1:${rec.port}/`, { headers: { Authorization: 'Bearer secret-token' } })).rejects.toThrow();
    await settle();
    expect(rec.received()).toBe(before);
  });

  it('plain http and pinless calls go to the base fetch untouched; the pin never travels', async () => {
    const seen: Array<[string, RequestInit]> = [];
    const f = createPinnedFetch(async (url, init) => { seen.push([url, init]); return new Response('{}', { status: 200 }); });
    await f('http://100.101.102.103:3333/api/x', { method: 'GET', pin: PIN });
    expect(seen).toHaveLength(1);
    expect(seen[0][0]).toBe('http://100.101.102.103:3333/api/x');
    expect('pin' in seen[0][1]).toBe(false);
  });

  it('a malformed pin on an https URL is refused, never treated as no pin', async () => {
    const f = createPinnedFetch(() => Promise.reject(new Error('base must not be used')));
    await expect(f(`https://127.0.0.1:${rec.port}/`, { pin: 'nope' })).rejects.toBeInstanceOf(PinMismatch);
  });

  it('an abort ends a pinned call', async () => {
    const f = createPinnedFetch();
    const controller = new AbortController();
    controller.abort();
    await expect(f(`https://127.0.0.1:${rec.port}/`, { pin: PIN, signal: controller.signal })).rejects.toThrow();
  });
});

describe('pinnedWsOptions (the ws client)', () => {
  let server: HttpsServer;
  let wss: WebSocketServer;
  let port: number;
  let upgrades = 0;
  beforeAll(async () => {
    server = createHttpsServer({ key: ident.keyPem, cert: ident.certPem });
    server.on('upgrade', () => { upgrades += 1; });
    wss = new WebSocketServer({ server });
    wss.on('connection', (ws, req) => ws.send(`hello ${req.headers.cookie ?? ''}`));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    wss.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('opens a wss socket to the pinned server', async () => {
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { headers: { Cookie: 'auth_token=t' }, ...pinnedWsOptions(PIN) } as never);
    const first = await new Promise<string>((resolve, reject) => {
      ws.once('message', (d) => resolve(String(d)));
      ws.once('error', reject);
    });
    expect(first).toBe('hello auth_token=t');
    ws.close();
  });

  it('with the wrong pin, errors and the server never sees the upgrade (or its cookie)', async () => {
    const before = upgrades;
    const ws = new WebSocket(`wss://127.0.0.1:${port}/ws`, { headers: { Cookie: 'auth_token=secret' }, ...pinnedWsOptions(OTHER_PIN) } as never);
    await new Promise<void>((resolve) => {
      ws.once('error', () => resolve());
      ws.once('open', () => resolve());
    });
    expect(ws.readyState).not.toBe(WebSocket.OPEN);
    await settle();
    expect(upgrades).toBe(before);
  });
});

// A project's pack is a stream PUT (project transfer, over a pinned home-network address since Dec 24 2026).
describe('createPinnedFetch bodies', () => {
  let server: HttpsServer;
  let port: number;
  let requests = 0;
  beforeAll(async () => {
    server = createHttpsServer({ key: ident.keyPem, cert: ident.certPem }, (req, res) => {
      requests += 1;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        if (req.url === '/moved') {
          res.writeHead(302, { Location: '/elsewhere' }).end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          body: Buffer.concat(chunks).toString(), chunked: req.headers['transfer-encoding'] === 'chunked', length: req.headers['content-length'] ?? null,
        }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  const noBase = () => Promise.reject(new Error('base must not be used'));

  it('sends a stream body chunked, after the pin matched', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(new TextEncoder().encode('pack-')); c.enqueue(new TextEncoder().encode('bytes')); c.close(); },
    });
    const res = await createPinnedFetch(noBase)(`https://127.0.0.1:${port}/pack`, { method: 'PUT', body: stream, pin: PIN, duplex: 'half' } as never);
    expect(await res.json()).toEqual({ body: 'pack-bytes', chunked: true, length: null });
  });

  it('sends bytes with their length', async () => {
    const res = await createPinnedFetch(noBase)(`https://127.0.0.1:${port}/b`, { method: 'POST', body: new TextEncoder().encode('abc'), pin: PIN });
    expect(await res.json()).toEqual({ body: 'abc', chunked: false, length: '3' });
  });

  it('with the wrong pin, a stream body never reaches the server', async () => {
    const before = requests;
    const stream = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(new TextEncoder().encode('secret')); c.close(); } });
    await expect(createPinnedFetch(noBase)(`https://127.0.0.1:${port}/pack`, { method: 'PUT', body: stream, pin: OTHER_PIN } as never)).rejects.toThrow();
    await settle();
    expect(requests).toBe(before);
  });

  it('answers a redirect as itself, and refuses one under redirect: error', async () => {
    const f = createPinnedFetch(noBase);
    expect((await f(`https://127.0.0.1:${port}/moved`, { pin: PIN, redirect: 'manual' })).status).toBe(302);
    await expect(f(`https://127.0.0.1:${port}/moved`, { pin: PIN, redirect: 'error' })).rejects.toThrow(/redirected/);
  });
});
