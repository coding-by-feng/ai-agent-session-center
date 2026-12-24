// test/cliAuthRouter.test.ts — GET /api/cli-auth and POST /api/cli-auth/:cli/login. The service and the
// terminal opener are fakes: no CLI runs and no PTY starts. Locality and the device id come from test headers.
import { createServer, type Server } from 'node:http';
import type { Request } from 'express';
import express from 'express';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createCliAuthRouter, REMOTE_LOGIN_GAP_MS } from '../server/cliAuthRouter.js';
import type { CliLogins } from '../server/cliLogins.js';
import type { CliAuthReport } from '../src/types/cliAuth.js';

const report: CliAuthReport = {
  host: 'mbp',
  clis: [{ cli: 'claude', state: 'logged-out', method: null, detail: null, checkedAt: 1 }],
};

let server: Server;
let base = '';
let now = 0;
let check: ReturnType<typeof vi.fn>;
let openLogin: ReturnType<typeof vi.fn>;
let logins: Record<keyof CliLogins, ReturnType<typeof vi.fn>>;
let others: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  now = 1_000_000;
  check = vi.fn(async () => report);
  openLogin = vi.fn(async () => ({ terminalId: 'term-1' }));
  logins = { openOne: vi.fn(() => null), opened: vi.fn(), progress: vi.fn(() => null), enterCode: vi.fn(() => true), cancel: vi.fn(() => true) };
  others = vi.fn(async () => ['s7']);
  const app = express();
  app.use(express.json());
  app.use('/api', createCliAuthRouter({
    service: { check },
    enabledClis: () => ['claude'],
    isLocal: (req: Request) => req.headers['x-test-remote'] !== '1',
    deviceKeyOf: (req: Request) => String(req.headers['x-test-device'] ?? ''),
    openLogin,
    logins: logins as unknown as CliLogins,
    emailOf: async () => 'sam@example.com',
    otherAccountSessions: others,
    now: () => now,
  }));
  server = createServer(app);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}/api`;
});

afterEach(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});

const phone = (device: string) => ({ 'x-test-remote': '1', 'x-test-device': device });
const login = (cli: string, headers: Record<string, string> = {}) =>
  fetch(`${base}/cli-auth/${cli}/login`, { method: 'POST', headers });

describe('GET /api/cli-auth', () => {
  it('returns the report, uncached by the browser', async () => {
    const res = await fetch(`${base}/cli-auth`);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual({ success: true, data: report });
    expect(check).toHaveBeenCalledWith({ refresh: false });
  });

  it('passes ?refresh=1 through', async () => {
    await fetch(`${base}/cli-auth?refresh=1`, { headers: phone('p1') });
    expect(check).toHaveBeenCalledWith({ refresh: true });
  });

  it('answers 500 without detail when the check throws', async () => {
    check.mockRejectedValueOnce(new Error('boom /Users/secret'));
    const res = await fetch(`${base}/cli-auth`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain('secret');
  });
});

describe('POST /api/cli-auth/:cli/login', () => {
  it('opens a login terminal and says which', async () => {
    const res = await login('claude');
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ success: true, data: { cli: 'claude', terminalId: 'term-1' } });
    expect(openLogin).toHaveBeenCalledWith('claude', expect.objectContaining({ isLocal: true }));
  });

  it('refuses an unknown CLI', async () => {
    expect((await login('bash')).status).toBe(400);
    expect(openLogin).not.toHaveBeenCalled();
  });

  it('refuses a CLI that is not enabled in the settings', async () => {
    expect((await login('codex')).status).toBe(409);
    expect(openLogin).not.toHaveBeenCalled();
  });

  it('tells the opener a remote caller is remote', async () => {
    await login('claude', phone('p1'));
    expect(openLogin).toHaveBeenCalledWith('claude', expect.objectContaining({ isLocal: false }));
  });

  it('lets one remote device open a login at most once per gap', async () => {
    expect((await login('claude', phone('p1'))).status).toBe(201);
    expect((await login('claude', phone('p1'))).status).toBe(429);
    expect((await login('claude', phone('p2'))).status).toBe(201);
    now += REMOTE_LOGIN_GAP_MS;
    expect((await login('claude', phone('p1'))).status).toBe(201);
    expect(openLogin).toHaveBeenCalledTimes(3);
  });

  it('lets a device that cancelled its login start again at once', async () => {
    await login('claude', phone('p1'));
    await fetch(`${base}/cli-auth/logins/term-1/cancel`, { method: 'POST', headers: phone('p1') });
    expect((await login('claude', phone('p1'))).status).toBe(201);
  });

  it('does not limit this machine', async () => {
    expect((await login('claude')).status).toBe(201);
    expect((await login('claude')).status).toBe(201);
  });

  it('answers the opener refusing (capacity) with its status and words', async () => {
    openLogin.mockRejectedValueOnce(Object.assign(new Error('Too many terminals'), { status: 429 }));
    const res = await login('claude');
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ success: false, error: 'Too many terminals' });
  });
});

describe('accounts and logins under way (Dec 24 2026)', () => {
  const send = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('names each account, and none for a CLI that is signed out', async () => {
    check.mockResolvedValue({ host: 'mbp', clis: [{ ...report.clis[0], state: 'logged-in' }, { ...report.clis[0], cli: 'codex' }] });
    const { data } = await (await fetch(`${base}/cli-auth/accounts?refresh=1`)).json() as { data: { clis: { email: string | null }[]; otherAccountSessions: string[] } };
    expect(data.clis.map((c) => c.email)).toEqual(['sam@example.com', null]);
    expect(data.otherAccountSessions).toEqual(['s7']);
    expect(check).toHaveBeenCalledWith({ refresh: true });
  });

  it('hands back the login this device already has open, inside the gap too', async () => {
    logins.openOne.mockReturnValue('term-0');
    const res = await login('claude', phone('p1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ data: { terminalId: 'term-0' } });
    expect(logins.openOne).toHaveBeenCalledWith('claude', 'p1');
    expect(openLogin).not.toHaveBeenCalled();
  });

  it('remembers whose login it is; a caller without an identity is never taken for this Mac', async () => {
    await login('claude');
    expect(logins.opened).toHaveBeenLastCalledWith('term-1', 'claude', '');
    await login('claude', { 'x-test-remote': '1' });
    expect(logins.opened).toHaveBeenLastCalledWith('term-1', 'claude', 'anonymous');
  });

  it('passes a code on for the device that asked', async () => {
    expect((await send('/cli-auth/logins/term-1/code', { code: ' aB3_x-9#State.1~ ' }, phone('p1'))).status).toBe(200);
    expect(logins.enterCode).toHaveBeenCalledWith('term-1', 'p1', 'aB3_x-9#State.1~');
    logins.enterCode.mockReturnValue(false);
    expect((await send('/cli-auth/logins/term-1/code', { code: 'aB3_x-9#State' }, phone('p1'))).status).toBe(409);
  });

  it.each(['short', 'rm -rf / && x', 'abcdefgh\rwhoami', '$(whoami)xxxx', 'a'.repeat(1025), 7])('refuses %j as a code', async (code) => {
    expect((await send('/cli-auth/logins/term-1/code', { code })).status).toBe(400);
    expect(logins.enterCode).not.toHaveBeenCalled();
  });

  it('answers 404 for a login that is not this device’s', async () => {
    expect((await fetch(`${base}/cli-auth/logins/term-1`, { headers: phone('p2') })).status).toBe(404);
    expect(logins.progress).toHaveBeenCalledWith('term-1', 'p2');
    logins.cancel.mockReturnValue(false);
    expect((await send('/cli-auth/logins/term-1/cancel', {}, phone('p2'))).status).toBe(404);
  });
});
