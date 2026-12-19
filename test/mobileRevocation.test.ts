// test/mobileRevocation.test.ts — AASC-15: revoking a phone ends its sessions and live sockets at once.
import { EventEmitter } from 'node:events';
import { describe, it, expect, vi, beforeAll } from 'vitest';

const mockConfig = vi.hoisted(() => ({ passwordHash: 'set' } as { passwordHash?: string }));
vi.mock('../server/serverConfig.js', () => ({ config: mockConfig }));
vi.mock('../server/db.js', () => ({
  upsertSession: vi.fn(), updateSessionTitle: vi.fn(), updateSessionSummary: vi.fn(), updateSessionRemark: vi.fn(),
  updateSessionArchived: vi.fn(), migrateSessionId: vi.fn(), getPromptsForSession: vi.fn(() => []),
  insertFullPrompt: vi.fn(), getRecentSessions: vi.fn(() => []), getSessionById: vi.fn(() => null),
  deleteSession: vi.fn(), default: {},
}));

import {
  createToken, holdToken, validateToken, getTokenDeviceId, revokeTokensForDevice, refreshToken, bearerSession,
} from '../server/authManager.js';
import type { IncomingMessage } from 'node:http';

const req = (headers: Record<string, string>, url = '/api/mobile/backend-code') => ({ headers, url }) as unknown as IncomingMessage;

describe('bearerSession (AASC-52: who asks for a backend code)', () => {
  it('names the paired phone behind a Bearer session, nobody for a password sign-in, null without a valid one', () => {
    const phone = createToken('phone-rs');
    const desktop = createToken();
    expect(bearerSession(req({ authorization: `Bearer ${phone}` }))).toEqual({ deviceId: 'phone-rs', computerId: null });
    expect(bearerSession(req({ authorization: `Bearer ${desktop}` }))).toEqual({ deviceId: null, computerId: null });
    expect(bearerSession(req({ authorization: 'Bearer not-a-token' }))).toBeNull();
    expect(bearerSession(req({ authorization: phone }))).toBeNull();
    expect(bearerSession(req({}))).toBeNull();
    revokeTokensForDevice('phone-rs');
    expect(bearerSession(req({ authorization: `Bearer ${phone}` }))).toBeNull();
  });

  // The phone's HttpOnly cookie sits in the shell's WebView with the dashboard page: any script in that
  // page could send it. Only the shell's own native request carries the session as a Bearer header.
  it('ignores the session cookie and ?token=, whoever they belong to', () => {
    const phone = createToken('phone-cookie');
    expect(bearerSession(req({ cookie: `auth_token=${phone}` }))).toBeNull();
    expect(bearerSession(req({}, `/api/mobile/backend-code?token=${phone}`))).toBeNull();
    expect(bearerSession(req({ cookie: `auth_token=${phone}` }, `/api/mobile/backend-code?token=${phone}`))).toBeNull();
  });

  it('goes by the Bearer header when a stale or other cookie rides along', () => {
    const phone = createToken('phone-bearer');
    const desktop = createToken();
    expect(bearerSession(req({ cookie: 'auth_token=stale-token', authorization: `Bearer ${phone}` }))).toEqual({ deviceId: 'phone-bearer', computerId: null });
    expect(bearerSession(req({ cookie: `auth_token=${desktop}`, authorization: `Bearer ${phone}` }))).toEqual({ deviceId: 'phone-bearer', computerId: null });
  });
});

describe('device-bound session tokens', () => {
  it('remember which phone they belong to; password logins belong to none', () => {
    const phone = createToken('phone-1');
    const desktop = createToken();
    expect(getTokenDeviceId(phone)).toBe('phone-1');
    expect(getTokenDeviceId(desktop)).toBeNull();
  });

  it('revokeTokensForDevice ends only that phone’s sessions', () => {
    const a1 = createToken('phone-a');
    const a2 = createToken('phone-a');
    const b = createToken('phone-b');
    const desktop = createToken();
    expect(revokeTokensForDevice('phone-a')).toBe(2);
    expect(validateToken(a1)).toBe(false);
    expect(validateToken(a2)).toBe(false);
    expect(validateToken(b)).toBe(true);
    expect(validateToken(desktop)).toBe(true);
  });

  it('keeps at most four live sessions per phone, dropping the oldest', () => {
    const minted = Array.from({ length: 6 }, () => createToken('phone-cap'));
    expect(minted.map(validateToken)).toEqual([false, false, true, true, true, true]);
  });

  // Dec 19 2026: a phone keeps one page per Mac loaded, and its background sign-ins (the computers list, a share)
  // pushed that page's sign-in out. A token a live socket holds goes last.
  it('a token a live socket holds outlives newer sign-ins past the cap', () => {
    const page = createToken('phone-held');
    const release = holdToken(page);
    const later = Array.from({ length: 5 }, () => createToken('phone-held'));
    expect(validateToken(page)).toBe(true);
    expect(later.map(validateToken)).toEqual([false, false, true, true, true]);
    release();
    createToken('phone-held');
    expect(validateToken(page)).toBe(false);
  });

  it('the hold follows the hourly refresh, so the page keeps its place', () => {
    const page = createToken('phone-refresh');
    holdToken(page);
    const fresh = refreshToken(page)!;
    Array.from({ length: 5 }, () => createToken('phone-refresh'));
    expect(validateToken(fresh)).toBe(true);
  });

  it('a refreshed token stays bound to its phone, so a later revoke still ends it', () => {
    const old = createToken('phone-c');
    const fresh = refreshToken(old)!;
    expect(getTokenDeviceId(fresh)).toBe('phone-c');
    revokeTokensForDevice('phone-c');
    expect(validateToken(fresh)).toBe(false);
  });
});

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  send = vi.fn();
  ping = vi.fn();
  terminate = vi.fn();
  close = vi.fn();
}

describe('disconnectDevice', () => {
  let ws: typeof import('../server/wsManager.js');
  beforeAll(async () => { ws = await import('../server/wsManager.js'); });

  it('terminates every socket of the revoked phone at once and leaves the others alone', () => {
    const phone1 = new FakeSocket();
    const phone2 = new FakeSocket();
    const other = new FakeSocket();
    ws.handleConnection(phone1 as never, { clientId: 'p1', label: 'Phone', address: '192.168.1.9', isLocal: false, deviceId: 'phone-x' });
    ws.handleConnection(phone2 as never, { clientId: 'p2', label: 'Phone', address: '100.64.0.9', isLocal: false, deviceId: 'phone-x' });
    ws.handleConnection(other as never, { clientId: 'd1', label: 'Desktop', address: '127.0.0.1', isLocal: true });
    expect(ws.disconnectDevice('phone-x')).toBe(2);
    // terminate(), not close(): a pending close handshake would still deliver its messages for up to 30 s.
    expect(phone1.terminate).toHaveBeenCalled();
    expect(phone2.terminate).toHaveBeenCalled();
    expect(other.terminate).not.toHaveBeenCalled();
    for (const s of [phone1, phone2, other]) s.emit('close');
  });

  it('terminates a revoked paired computer\'s sockets, which carry no phone deviceId', () => {
    const computer = new FakeSocket();
    const password = new FakeSocket();
    ws.handleConnection(computer as never, { clientId: 'c1', label: 'Computer', address: '192.168.1.20', isLocal: false, deviceId: null, pairedId: 'computer-y' });
    ws.handleConnection(password as never, { clientId: 'w1', label: 'Browser', address: '192.168.1.21', isLocal: false, deviceId: null });
    expect(ws.disconnectDevice('computer-y')).toBe(1);
    expect(computer.terminate).toHaveBeenCalled();
    expect(password.terminate).not.toHaveBeenCalled();
    // Still not a phone: no phone rule may apply to a computer's socket.
    expect(ws.isPairedPhoneClient('c1')).toBe(false);
    for (const s of [computer, password]) s.emit('close');
  });
});
