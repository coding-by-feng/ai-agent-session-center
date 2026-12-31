// test/authManager.test.ts — Tests for server/authManager.ts
import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest';
import {
  hashPassword,
  verifyPassword,
  createToken,
  validateToken,
  removeToken,
  isPasswordEnabled,
  parseCookieToken,
  extractToken,
  authMiddleware,
  startTokenCleanup,
  stopTokenCleanup,
  getTokenLineage,
  createComputerToken,
  setDeviceSeenListener,
  getTokenComputerId,
  getTokenDeviceId,
  refreshToken,
  revokeTokensForDevice,
  revokeExposedToken,
  bearerSession,
  checkLoginRateLimit,
  recordLoginAttempt,
  clearLoginAttempts,
  loginLockedMessage,
  LOGIN_MAX_ATTEMPTS,
} from '../server/authManager.js';

describe('authManager', () => {
  afterEach(() => {
    stopTokenCleanup();
  });

  describe('revokeExposedToken (a session token seen in clear on plain HTTP, Dec 24 2026)', () => {
    it('ends that token and every token of its sign-in, refreshed ones included', () => {
      const leaked = createToken('phone-1');
      const other = createToken('phone-2');
      const renewed = refreshToken(createToken('phone-3'))!;
      const sibling = refreshToken(leaked)!; // the same sign-in, refreshed after the leak
      expect(validateToken(sibling)).toBe(true);
      expect(revokeExposedToken(sibling)).toBe(true);
      expect(validateToken(sibling)).toBe(false);
      expect(validateToken(other)).toBe(true);
      expect(validateToken(renewed)).toBe(true);
    });

    it('answers false for a token it never issued, and changes nothing', () => {
      const kept = createToken();
      expect(revokeExposedToken('not-a-token')).toBe(false);
      expect(revokeExposedToken('')).toBe(false);
      expect(validateToken(kept)).toBe(true);
    });
  });

  describe('hashPassword', () => {
    it('returns a salt:hash string', () => {
      const result = hashPassword('my-password');
      expect(result).toContain(':');
      const parts = result.split(':');
      expect(parts).toHaveLength(2);
      expect(parts[0].length).toBeGreaterThan(0); // salt
      expect(parts[1].length).toBeGreaterThan(0); // hash
    });

    it('produces different hashes for same password (random salt)', () => {
      const h1 = hashPassword('same-password');
      const h2 = hashPassword('same-password');
      expect(h1).not.toBe(h2);
    });

    it('produces hex-encoded strings', () => {
      const result = hashPassword('test');
      const [salt, hash] = result.split(':');
      expect(/^[0-9a-f]+$/.test(salt)).toBe(true);
      expect(/^[0-9a-f]+$/.test(hash)).toBe(true);
    });
  });

  describe('verifyPassword', () => {
    it('returns true for correct password', () => {
      const stored = hashPassword('correct-password');
      expect(verifyPassword('correct-password', stored)).toBe(true);
    });

    it('returns false for incorrect password', () => {
      const stored = hashPassword('correct-password');
      expect(verifyPassword('wrong-password', stored)).toBe(false);
    });

    it('returns false for empty stored hash', () => {
      expect(verifyPassword('any', '')).toBe(false);
    });

    it('returns false for stored hash without colon', () => {
      expect(verifyPassword('any', 'nocolonhere')).toBe(false);
    });

    it('returns false for null stored hash', () => {
      expect(verifyPassword('any', null as unknown as string)).toBe(false);
    });

    it('handles empty password', () => {
      const stored = hashPassword('');
      expect(verifyPassword('', stored)).toBe(true);
      expect(verifyPassword('not-empty', stored)).toBe(false);
    });
  });

  describe('createToken / validateToken / removeToken', () => {
    it('creates a valid token', () => {
      const token = createToken();
      expect(typeof token).toBe('string');
      expect(token.length).toBe(64); // 32 bytes -> 64 hex chars
    });

    it('validates a freshly created token', () => {
      const token = createToken();
      expect(validateToken(token)).toBe(true);
    });

    it('rejects an unknown token', () => {
      expect(validateToken('unknown-token-value')).toBe(false);
    });

    it('rejects null token', () => {
      expect(validateToken(null)).toBe(false);
    });

    it('rejects empty string token', () => {
      expect(validateToken('')).toBe(false);
    });

    it('removes a token (logout)', () => {
      const token = createToken();
      expect(validateToken(token)).toBe(true);
      removeToken(token);
      expect(validateToken(token)).toBe(false);
    });

    it('removeToken handles empty string gracefully', () => {
      // Should not throw
      removeToken('');
    });

    it('creates unique tokens each time', () => {
      const t1 = createToken();
      const t2 = createToken();
      expect(t1).not.toBe(t2);
    });
  });

  describe('parseCookieToken', () => {
    it('extracts auth_token from cookie header', () => {
      const result = parseCookieToken('auth_token=abc123; other=val');
      expect(result).toBe('abc123');
    });

    it('returns null for missing cookie header', () => {
      expect(parseCookieToken(undefined)).toBe(null);
    });

    it('returns null when auth_token not present', () => {
      expect(parseCookieToken('other=val; foo=bar')).toBe(null);
    });

    it('handles auth_token as first cookie', () => {
      const result = parseCookieToken('auth_token=firstval');
      expect(result).toBe('firstval');
    });

    it('handles auth_token as last cookie', () => {
      const result = parseCookieToken('foo=bar; auth_token=lastval');
      expect(result).toBe('lastval');
    });
  });

  describe('extractToken', () => {
    it('extracts from cookie', () => {
      const req = {
        headers: { cookie: 'auth_token=from-cookie' },
        url: '/test',
      } as unknown as import('http').IncomingMessage;
      expect(extractToken(req)).toBe('from-cookie');
    });

    it('extracts from Authorization Bearer header', () => {
      const req = {
        headers: { authorization: 'Bearer from-header' },
        url: '/test',
      } as unknown as import('http').IncomingMessage;
      expect(extractToken(req)).toBe('from-header');
    });

    it('extracts from query string', () => {
      const req = {
        headers: { host: 'localhost:3333' },
        url: '/test?token=from-query',
      } as unknown as import('http').IncomingMessage;
      expect(extractToken(req)).toBe('from-query');
    });

    it('returns null when no token present', () => {
      const req = {
        headers: {},
        url: '/test',
      } as unknown as import('http').IncomingMessage;
      expect(extractToken(req)).toBe(null);
    });

    it('prefers cookie over other methods', () => {
      const req = {
        headers: {
          cookie: 'auth_token=cookie-val',
          authorization: 'Bearer header-val',
          host: 'localhost',
        },
        url: '/test?token=query-val',
      } as unknown as import('http').IncomingMessage;
      expect(extractToken(req)).toBe('cookie-val');
    });
  });

  describe('authMiddleware', () => {
    it('calls next() for a LOCAL request when password is not enabled', async () => {
      // The request fixture must carry a loopback address. "No password →
      // allow" is now true only for loopback: remote clients are refused with
      // 403 when no password is configured, and a request whose origin cannot
      // be determined fails CLOSED (both covered in authRemoteGate.test.ts).
      // This fixture previously passed `{ headers: {} }` — no address at all —
      // which now correctly lands in the fail-closed branch.
      const { config } = await import('../server/serverConfig.js');
      const original = config.passwordHash;
      (config as Record<string, unknown>).passwordHash = null;
      try {
        const next = vi.fn();
        // Host too: a request counts as the Mac only when it also names this
        // machine (AASC-26), as every real request to localhost does.
        const req = {
          headers: { host: 'localhost:3333' },
          ip: '127.0.0.1',
          socket: { remoteAddress: '127.0.0.1' },
        } as unknown as import('express').Request;
        const res = {
          status: vi.fn().mockReturnThis(),
          json: vi.fn(),
        } as unknown as import('express').Response;
        authMiddleware(req, res, next);
        expect(next).toHaveBeenCalled();
      } finally {
        (config as Record<string, unknown>).passwordHash = original;
      }
    });
  });

  describe('a paired device’s use of its session (last seen, Dec 31 2026)', () => {
    const through = async (token: string) => {
      const { config } = await import('../server/serverConfig.js');
      const original = config.passwordHash;
      (config as Record<string, unknown>).passwordHash = hashPassword('pw');
      const next = vi.fn();
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as import('express').Response;
      const req = { headers: { host: '100.64.0.9:3333', authorization: `Bearer ${token}` }, ip: '100.64.0.2', socket: { remoteAddress: '100.64.0.2' } } as unknown as import('express').Request;
      try { authMiddleware(req, res, next); } finally { (config as Record<string, unknown>).passwordHash = original; }
      return next;
    };
    afterEach(() => setDeviceSeenListener(null));

    it('tells which phone or computer made each accepted request, and nothing for a password sign-in or a refused one', async () => {
      const seen = vi.fn();
      setDeviceSeenListener(seen);
      for (const token of [createComputerToken('mini'), createToken('phone'), createToken()]) expect(await through(token)).toHaveBeenCalledOnce();
      expect(await through('no-such-token')).not.toHaveBeenCalled();
      expect(seen.mock.calls).toEqual([['mini', expect.any(Number)], ['phone', expect.any(Number)]]);
    });

    it('lets the request through when noting it fails', async () => {
      setDeviceSeenListener(() => { throw new Error('disk full'); });
      expect(await through(createComputerToken('mini'))).toHaveBeenCalledOnce();
    });
  });

  describe('startTokenCleanup / stopTokenCleanup', () => {
    it('starts and stops without error', () => {
      startTokenCleanup();
      // Should not throw when called twice
      startTokenCleanup();
      stopTokenCleanup();
      // Should not throw when called after already stopped
      stopTokenCleanup();
    });
  });
});

// Found on a real iPhone (Oct 2026): a phone that signed in again kept its client id but got a new
// lineage, so the id stayed bound to the old sign-in and the phone's own writes were refused.
describe('token lineage', () => {
  it('is one per paired phone, whatever how often it signs in', () => {
    const a = getTokenLineage(createToken('dev-lineage-a'));
    expect(a).not.toBeNull();
    expect(getTokenLineage(createToken('dev-lineage-a'))).toBe(a);
    expect(getTokenLineage(createToken('dev-lineage-b'))).not.toBe(a);
  });

  it('is new for every password sign-in', () => {
    expect(getTokenLineage(createToken())).not.toBe(getTokenLineage(createToken()));
  });
});

// A paired computer (another AASC desktop, Oct 28 2026) signs in with a device key like a phone, but its
// session must reach what a password sign-in reaches: no deviceId, so no phone rule ever applies to it.
describe('paired computer sessions', () => {
  it('carry the computer, never a phone device id, and keep it across a refresh', () => {
    const token = createComputerToken('comp-1');
    expect(validateToken(token)).toBe(true);
    expect(getTokenDeviceId(token)).toBeNull();
    expect(getTokenComputerId(token)).toBe('comp-1');
    expect(getTokenLineage(token)).toBe('computer:comp-1');
    const next = refreshToken(token);
    expect(validateToken(token)).toBe(false);
    expect(getTokenComputerId(next)).toBe('comp-1');
    expect(getTokenDeviceId(next)).toBeNull();
  });

  it('end when the computer is revoked, leaving other sessions alone', () => {
    const mine = createComputerToken('comp-2');
    const phone = createToken('phone-2');
    const password = createToken();
    expect(revokeTokensForDevice('comp-2')).toBe(1);
    expect(validateToken(mine)).toBe(false);
    expect(validateToken(phone)).toBe(true);
    expect(validateToken(password)).toBe(true);
  });

  it('keep only the newest few per computer', () => {
    const all = Array.from({ length: 6 }, () => createComputerToken('comp-3'));
    expect(all.filter((t) => validateToken(t))).toHaveLength(4);
    expect(validateToken(all[5])).toBe(true);
  });

  it('show in bearerSession as the computer', () => {
    const token = createComputerToken('comp-4');
    const req = { headers: { authorization: `Bearer ${token}` } } as unknown as Parameters<typeof bearerSession>[0];
    expect(bearerSession(req)).toEqual({ deviceId: null, computerId: 'comp-4' });
  });
});

// Oct 28 2026: the 15 minutes used to run from the FIRST wrong password, so five tries spread
// over 14 minutes earned a one-minute block. The block now starts at the 5th wrong password.
describe('login lockout', () => {
  const MIN = 60 * 1000;
  let ipSeq = 0;
  let ip = '';

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-28T10:00:00Z'));
    ip = `100.64.0.${++ipSeq}`;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function failTimes(n: number) {
    let last = { attemptsLeft: LOGIN_MAX_ATTEMPTS, lockedFor: 0 };
    for (let i = 0; i < n; i++) last = recordLoginAttempt(ip);
    return last;
  }

  it('counts the tries left down from 5 and is not blocked before the 5th', () => {
    expect(LOGIN_MAX_ATTEMPTS).toBe(5);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 4, lockedFor: 0 });
    expect(failTimes(3)).toEqual({ attemptsLeft: 1, lockedFor: 0 });
    expect(checkLoginRateLimit(ip)).toBe(0);
  });

  it('blocks for the full 15 minutes from the 5th wrong password', () => {
    failTimes(4);
    vi.advanceTimersByTime(14 * MIN);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 0, lockedFor: 15 * 60 });
    expect(checkLoginRateLimit(ip)).toBe(15 * 60);
    vi.advanceTimersByTime(10 * MIN);
    expect(checkLoginRateLimit(ip)).toBe(5 * 60);
  });

  it('does not extend a block when tries keep coming during it', () => {
    failTimes(5);
    vi.advanceTimersByTime(5 * MIN);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 0, lockedFor: 10 * 60 });
    expect(checkLoginRateLimit(ip)).toBe(10 * 60);
  });

  it('gives 5 fresh tries once the block ends', () => {
    failTimes(5);
    vi.advanceTimersByTime(15 * MIN);
    expect(checkLoginRateLimit(ip)).toBe(0);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 4, lockedFor: 0 });
  });

  it('forgets wrong passwords older than 15 minutes when there is no block', () => {
    failTimes(4);
    vi.advanceTimersByTime(15 * MIN + 1);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 4, lockedFor: 0 });
  });

  it('keeps each address separate, so a blocked remote never blocks the Mac', () => {
    failTimes(5);
    expect(checkLoginRateLimit(ip)).toBeGreaterThan(0);
    expect(checkLoginRateLimit('127.0.0.1')).toBe(0);
  });

  it('a right password clears the count', () => {
    failTimes(4);
    clearLoginAttempts(ip);
    expect(recordLoginAttempt(ip)).toEqual({ attemptsLeft: 4, lockedFor: 0 });
  });

  it('says how long to wait in whole minutes, singular for one', () => {
    expect(loginLockedMessage(15 * 60)).toBe('Too many wrong passwords. Try again in 15 minutes.');
    expect(loginLockedMessage(61)).toBe('Too many wrong passwords. Try again in 2 minutes.');
    expect(loginLockedMessage(30)).toBe('Too many wrong passwords. Try again in 1 minute.');
  });
});
