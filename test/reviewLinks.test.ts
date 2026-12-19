// test/reviewLinks.test.ts — review links (Dec 19 2026): a self-approving, days-long pairing link for a reviewer's
// computer. It must pair computers only, approve them at once, stop at its use count and expiry, survive a restart,
// and take every computer it paired with it when revoked.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

import { createDeviceAuth, type MobileDeviceRecord, type MobileDeviceStore } from '../server/mobile/deviceAuth.js';
import { createMobileRouter } from '../server/mobile/mobileRouter.js';
import { createReviewLinks, MAX_OPEN_REVIEW_LINKS } from '../server/mobile/reviewLinks.js';
import { parseCreate, runReviewLink } from '../cli/server/reviewLink.js';

const DAY = 24 * 60 * 60 * 1000;

function memoryStore(): MobileDeviceStore & { rows: Map<string, MobileDeviceRecord> } {
  const rows = new Map<string, MobileDeviceRecord>();
  return {
    rows,
    insert: (rec) => { rows.set(rec.id, { ...rec }); },
    get: (id) => (rows.has(id) ? { ...rows.get(id)! } : null),
    update: (id, patch) => { const r = rows.get(id); if (r) rows.set(id, { ...r, ...patch }); },
    listLive: () => [...rows.values()].filter((r) => r.status !== 'revoked').map((r) => ({ ...r })),
    remove: (id) => { rows.delete(id); },
  };
}

let clock: number;
let dir: string;
let file: string;

beforeEach(() => {
  clock = 1_000_000;
  dir = mkdtempSync(join(tmpdir(), 'aasc-review-links-'));
  file = join(dir, 'review-links.json');
});

function setup() {
  const store = memoryStore();
  const links = createReviewLinks({ file, now: () => clock });
  const onRevoked = vi.fn();
  const auth = createDeviceAuth({ store, now: () => clock, onRevoked, reviewLinks: links });
  return { store, links, auth, onRevoked };
}

describe('review links: pairing', () => {
  it('pairs a computer as active at once, with no Allow', () => {
    const { auth, links } = setup();
    const { code } = links.create({ days: 14, uses: 2 });
    expect(code).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{10}$/);
    const out = auth.redeem({ code, label: 'Reviewer Mac', platform: 'desktop' });
    expect(out?.device.status).toBe('active');
    expect(out?.device.approvedAt).toBe(clock);
    expect(links.list()[0]).toMatchObject({ usesLeft: 1, pairedDevices: 1 });
  });

  it('refuses a phone: phones always wait for Allow', () => {
    const { auth, links } = setup();
    const { code } = links.create({ days: 14, uses: 2 });
    expect(auth.redeem({ code, label: 'Phone', platform: 'ios' })).toBeNull();
    expect(links.list()[0].usesLeft).toBe(2);
  });

  it('stops after its uses and after it expires', () => {
    const { auth, links } = setup();
    const { code } = links.create({ days: 1, uses: 2 });
    expect(auth.redeem({ code, label: 'A', platform: 'desktop' })).not.toBeNull();
    expect(auth.redeem({ code, label: 'B', platform: 'desktop' })).not.toBeNull();
    expect(auth.redeem({ code, label: 'C', platform: 'desktop' })).toBeNull();

    const second = links.create({ days: 1, uses: 5 });
    clock += DAY + 1;
    expect(auth.redeem({ code: second.code, label: 'D', platform: 'desktop' })).toBeNull();
  });

  it('clamps days and uses, and limits how many are open', () => {
    const { links } = setup();
    expect(links.create({ days: 99, uses: 99 }).view.expiresAt).toBe(clock + 14 * DAY);
    expect(links.list()[0].usesLeft).toBe(10);
    for (let i = 1; i < MAX_OPEN_REVIEW_LINKS; i++) links.create({ days: 1, uses: 1 });
    expect(() => links.create({ days: 1, uses: 1 })).toThrow(/At most/);
  });

  it('survives a restart, keeps only the hash, and writes the file for the owner only', () => {
    const { links } = setup();
    const { code } = links.create({ days: 14, uses: 3, label: 'App Review' });
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain(code);
    expect(statSync(file).mode & 0o777).toBe(0o600);

    const store = memoryStore();
    const reloaded = createReviewLinks({ file, now: () => clock });
    const auth = createDeviceAuth({ store, now: () => clock, reviewLinks: reloaded });
    expect(auth.redeem({ code, label: 'Reviewer', platform: 'desktop' })?.device.status).toBe('active');
  });

  it('opens nothing from a damaged file', () => {
    writeFileSync(file, '{"links":[{"codeRef":"x"}]}');
    const warn = vi.fn();
    expect(createReviewLinks({ file, warn }).list()).toEqual([]);
    expect(warn).toHaveBeenCalled();
  });

  it('a normal ten-minute code still waits for Allow', () => {
    const { auth } = setup();
    const { code } = auth.createPairingCode();
    expect(auth.redeem({ code, label: 'Mac', platform: 'desktop' })?.device.status).toBe('pending');
  });
});

describe('review links: routes', () => {
  let server: http.Server;
  let port: number;
  let ctx: ReturnType<typeof setup>;
  let passwordEnabled: boolean;

  beforeEach(async () => {
    passwordEnabled = true;
    ctx = setup();
    const app = express();
    app.use(express.json());
    app.use('/api/mobile', createMobileRouter({
      deviceAuth: ctx.auth,
      reviewLinks: ctx.links,
      isPasswordEnabled: () => passwordEnabled,
      requireSession: (_req, _res, next) => next(),
      createSessionToken: (id) => `s-${id}`,
      createComputerSessionToken: (id) => `c-${id}`,
      sessionTtlSeconds: 3600,
      pairingTarget: () => ({ name: 'Mini', port: 3399, lan: '192.168.1.20', tailnet: null, publicAddress: '203.0.113.7' }),
      rateLimit: { check: () => 0, record: () => {}, clear: () => {} },
    }));
    server = http.createServer(app);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as AddressInfo).port;
  });

  afterEach(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  function call(method: string, path: string, body?: unknown, host = `localhost:${port}`): Promise<{ status: number; body: Record<string, any> }> {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const req = http.request({
        host: '127.0.0.1', port, method, path: `/api/mobile${path}`,
        headers: { host, ...(payload !== undefined && { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }) },
      }, (res) => {
        let raw = '';
        res.on('data', (c) => { raw += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: raw ? JSON.parse(raw) : {} }));
      });
      req.on('error', reject);
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  }

  it('makes a link naming the public address, which a computer then pairs with', async () => {
    const made = await call('POST', '/pairing/review-links', { days: 14, uses: 3, label: 'App Review' });
    expect(made.status).toBe(200);
    const link = made.body.data.link as string;
    const params = new URLSearchParams(link.split('#')[1]);
    expect(params.get('pub')).toBe('203.0.113.7');
    expect(params.get('p')).toBe('3399');

    const paired = await call('POST', '/pair', { code: params.get('mc'), label: 'Reviewer', platform: 'desktop' });
    expect(paired.status).toBe(201);
    expect(paired.body.data.status).toBe('active');

    const list = await call('GET', '/pairing/review-links');
    expect(list.body.data.links[0]).toMatchObject({ label: 'App Review', usesLeft: 2, pairedDevices: 1 });
    expect(JSON.stringify(list.body)).not.toContain(params.get('mc'));
  });

  it('revoking the link revokes the computers it paired', async () => {
    const made = await call('POST', '/pairing/review-links', { days: 3, uses: 2 });
    const code = new URLSearchParams((made.body.data.link as string).split('#')[1]).get('mc');
    const paired = await call('POST', '/pair', { code, label: 'Reviewer', platform: 'desktop' });
    const res = await call('DELETE', `/pairing/review-links/${made.body.data.codeRef}`);
    expect(res.body.data.revokedDevices).toBe(1);
    expect(ctx.store.get(paired.body.data.deviceId)?.status).toBe('revoked');
    expect(ctx.onRevoked).toHaveBeenCalled();
    expect((await call('POST', '/pair', { code, label: 'Again', platform: 'desktop' })).status).toBe(401);
  });

  it('needs a dashboard password, a valid body, and this computer', async () => {
    expect((await call('POST', '/pairing/review-links', { days: 0, uses: 1 })).status).toBe(400);
    expect((await call('POST', '/pairing/review-links', { days: 1, uses: 1, extra: true })).status).toBe(400);
    expect((await call('POST', '/pairing/review-links', { days: 1, uses: 1 }, 'demo.example.com')).status).toBe(404);
    passwordEnabled = false;
    expect((await call('POST', '/pairing/review-links', { days: 1, uses: 1 })).status).toBe(409);
  });
});

describe('aasc-server review-link', () => {
  it('parses create flags', () => {
    expect(parseCreate(['--days', '7', '--uses', '2', '--label', 'App Review'], ['public'])).toEqual({ days: 7, uses: 2, label: 'App Review', include: ['public'] });
    expect(parseCreate([])).toEqual({ days: 14, uses: 5 });
    expect(parseCreate(['--days', 'x'])).toMatch(/whole number/);
    expect(parseCreate(['--nope'])).toMatch(/Unknown option/);
  });

  it('prints the link once with how to revoke it, and refuses a bad ref', async () => {
    const lines: string[] = [];
    const request = vi.fn(async () => ({ status: 200, body: { data: { codeRef: 'a'.repeat(32), label: 'Review', usesLeft: 5, expiresAt: 0, link: 'https://aasc.work/pair#mc=X' } } }));
    const code = await runReviewLink({ client: { request } as never, args: ['create'], include: [], json: false, out: (l) => lines.push(l), now: () => 0 });
    expect(code).toBe(0);
    expect(request).toHaveBeenCalledWith('POST', '/api/mobile/pairing/review-links', { days: 14, uses: 5 });
    expect(lines.join('\n')).toContain('https://aasc.work/pair#mc=X');
    expect(lines.join('\n')).toContain(`review-link revoke ${'a'.repeat(32)}`);
    expect(await runReviewLink({ client: { request } as never, args: ['revoke', 'nope'], include: [], json: false, out: () => {}, now: () => 0 })).toBe(64);
  });
});
