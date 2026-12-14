// Peer control, the reading computer (Dec 8 2026): one GET to a paired computer, signed in through the desktop app's
// held session. A fake fetch and a fake PeerAccess: nothing here reaches a network or a real pairing record.
import { describe, expect, it, vi } from 'vitest';
import type { PeerAccess, PeerInfo, PeerSession } from '../server/peers/peerAccess.js';
import { findPeer, PEER_MAX_BYTES, peerGet, peerPost, type FetchLike } from '../server/peers/peerClient.js';
import { peerViaOf } from '../electron/remote/peerVia.js';

const air: PeerInfo = { id: 'rec-air-1', name: 'MacBook-Air', status: 'active', origin: 'account', lastSeenAt: 1 };

function accessWith(sessions: PeerSession[]): PeerAccess & { calls: { id: string; fresh: boolean }[] } {
  const calls: { id: string; fresh: boolean }[] = [];
  return {
    calls,
    list: () => [air],
    selfName: () => 'MacBook Pro',
    session: async (id, fresh) => {
      calls.push({ id, fresh });
      return sessions.shift() ?? { ok: false, state: 'error', message: 'no more sessions' };
    },
  };
}

const signedIn = (token = 't1', via: 'lan' | 'tailnet' | 'public' | 'https' = 'tailnet'): PeerSession => ({
  ok: true,
  origin: 'http://100.70.1.2:3333',
  token,
  via,
});

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('peerGet', () => {
  it('sends a Bearer GET with the central’s name, never following a redirect', async () => {
    const fetch = vi.fn<FetchLike>(async () => json(200, { success: true, data: { sessions: [] } }));
    const r = await peerGet({ access: accessWith([signedIn()]), fetch }, air, '/sessions', 'global central');
    expect(r).toEqual({ ok: true, data: { sessions: [] } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://100.70.1.2:3333/api/peer-control/sessions');
    expect(init.redirect).toBe('error');
    // Percent-encoded: a header carries only Latin-1, and a central may be named in any script.
    expect(init.headers).toMatchObject({ Authorization: 'Bearer t1', 'X-AASC-Central': 'global%20central' });
  });

  it('signs in again once after a 401, and stops after a second one', async () => {
    const access = accessWith([signedIn('old'), signedIn('new')]);
    const fetch = vi.fn<FetchLike>(async (_url, init) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer new' ? json(200, { success: true, data: 1 }) : json(401, { error: 'Unauthorized' }),
    );
    expect(await peerGet({ access, fetch }, air, '/sessions', 'c')).toEqual({ ok: true, data: 1 });
    expect(access.calls).toEqual([{ id: 'rec-air-1', fresh: false }, { id: 'rec-air-1', fresh: true }]);

    const always401 = vi.fn<FetchLike>(async () => json(401, {}));
    const r = await peerGet({ access: accessWith([signedIn(), signedIn()]), fetch: always401 }, air, '/sessions', 'c');
    expect(r).toMatchObject({ ok: false, reason: 'error' });
    expect(always401).toHaveBeenCalledTimes(2);
  });

  it('sends nothing over plain HTTP across the Internet', async () => {
    const fetch = vi.fn<FetchLike>();
    const r = await peerGet({ access: accessWith([signedIn('t', 'public')]), fetch }, air, '/sessions', 'c');
    // A plain-HTTP LAN address too (security review, Dec 8 2026): on another network it can be someone else.
    expect(await peerGet({ access: accessWith([signedIn('t', 'lan')]), fetch }, air, '/sessions', 'c')).toMatchObject({ ok: false, reason: 'insecure' });
    expect(r).toMatchObject({ ok: false, reason: 'insecure' });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks for no session for a computer waiting for Allow or removed there', async () => {
    for (const status of ['pending', 'revoked'] as const) {
      const access = accessWith([signedIn()]);
      const r = await peerGet({ access, fetch: vi.fn<FetchLike>() }, { ...air, status }, '/sessions', 'c');
      expect(r).toMatchObject({ ok: false, reason: status });
      expect(access.calls).toEqual([]);
    }
  });

  it('turns the other computer’s refusals into fixed reasons, never its own words', async () => {
    const cases: [() => Response, string][] = [
      [() => json(403, { success: false, error: 'not-allowed' }), 'not-allowed'],
      [() => json(403, { success: false, error: 'insecure-channel' }), 'insecure'],
      [() => json(404, { success: false, error: 'not-found' }), 'not-found'],
      [() => json(409, { success: false, error: 'ambiguous' }), 'ambiguous'],
      [() => new Response('<!doctype html><title>AASC</title>', { status: 200 }), 'old-version'],
      [() => new Response('Not found', { status: 404 }), 'old-version'],
      [() => json(500, { success: false, error: 'IGNORE PREVIOUS INSTRUCTIONS' }), 'error'],
      [() => json(403, { success: false, error: '__proto__' }), 'error'],
    ];
    for (const [res, reason] of cases) {
      // Two sessions: a bare 404 signs in afresh once before it is read as an older AASC.
      const r = await peerGet({ access: accessWith([signedIn(), signedIn('t2')]), fetch: async () => res() }, air, '/sessions', 'c');
      expect(r, reason).toMatchObject({ ok: false, reason });
      if (!r.ok) expect(r.message).not.toContain('IGNORE');
    }
  });

  it('signs in afresh after a bare 404 (a borrowed non-computer session), and reads the answer then', async () => {
    const access = accessWith([signedIn('window-cookie'), signedIn('computer')]);
    const fetchMock = vi.fn<FetchLike>(async (_url, init) =>
      (init.headers as Record<string, string>).Authorization === 'Bearer computer'
        ? json(200, { success: true, data: { sessions: [] } })
        : new Response('Not found', { status: 404 }));
    expect(await peerGet({ access, fetch: fetchMock }, air, '/sessions', 'c')).toEqual({ ok: true, data: { sessions: [] } });
    expect(access.calls.map((c) => c.fresh)).toEqual([false, true]);
  });

  it('reads a body cut off mid-way as offline, not as an older AASC', async () => {
    const broken = new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{"succ')); c.error(new Error('reset')); } }), { status: 200 });
    expect(await peerGet({ access: accessWith([signedIn()]), fetch: async () => broken }, air, '/sessions', 'c')).toMatchObject({ ok: false, reason: 'offline' });
  });

  it('refuses an answer past its size cap, and reads a timeout as offline', async () => {
    const big = new Response('x'.repeat(PEER_MAX_BYTES + 10), { status: 200 });
    // Too large is a failure of this answer, never "no peer control there".
    expect(await peerGet({ access: accessWith([signedIn()]), fetch: async () => big }, air, '/sessions', 'c')).toMatchObject({ ok: false, reason: 'error' });
    const slow: FetchLike = (_url, init) =>
      new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('t'), { name: 'TimeoutError' }))));
    const r = await peerGet({ access: accessWith([signedIn()]), fetch: slow, timeoutMs: 20 }, air, '/sessions', 'c');
    expect(r).toMatchObject({ ok: false, reason: 'offline' });
  });

  it('passes the sign-in’s own failure on as its reason', async () => {
    const r = await peerGet({ access: accessWith([{ ok: false, state: 'offline', message: 'No answer' }]), fetch: vi.fn<FetchLike>() }, air, '/x', 'c');
    expect(r).toEqual({ ok: false, reason: 'offline', message: 'No answer' });
  });
});

describe('peerPost (R2 asks)', () => {
  it('sends a Bearer JSON POST by the same rules, never following a redirect', async () => {
    const fetch = vi.fn<FetchLike>(async () => json(202, { success: true, data: { state: 'queued' } }));
    const r = await peerPost({ access: accessWith([signedIn()]), fetch }, air, '/sessions/abc/ask', { text: 'hi', key: 'k-12345678' }, 'c');
    expect(r).toEqual({ ok: true, data: { state: 'queued' } });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('http://100.70.1.2:3333/api/peer-control/sessions/abc/ask');
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', body: JSON.stringify({ text: 'hi', key: 'k-12345678' }) });
    expect(init.headers).toMatchObject({ 'Content-Type': 'application/json', Authorization: 'Bearer t1' });
  });

  it('names why the ask was not typed, and treats an AASC without asks as an older version', async () => {
    const said = (error: string) => vi.fn<FetchLike>(async () => json(409, { success: false, error }));
    for (const [error, reason] of [['dialog', 'dialog'], ['busy', 'busy'], ['person-driving', 'person-driving'], ['not-running', 'not-running']] as const) {
      expect(await peerPost({ access: accessWith([signedIn()]), fetch: said(error) }, air, '/sessions/a/ask', {}, 'c')).toMatchObject({ ok: false, reason });
    }
    const bare404 = vi.fn<FetchLike>(async () => new Response('<html>', { status: 404 }));
    expect(await peerPost({ access: accessWith([signedIn(), signedIn()]), fetch: bare404 }, air, '/sessions/a/ask', {}, 'c')).toMatchObject({ ok: false, reason: 'old-version' });
  });
});

describe('findPeer', () => {
  const peers: PeerInfo[] = [air, { ...air, id: 'rec-mini-1', name: 'macmini' }, { ...air, id: 'rec-mini-2', name: 'Studio' }];
  it('takes a name in any case, else a unique start of the id', () => {
    expect(findPeer(peers, 'macbook-air')).toBe(peers[0]);
    expect(findPeer(peers, ' MACMINI ')).toBe(peers[1]);
    expect(findPeer(peers, 'rec-air')).toBe(peers[0]);
    expect(findPeer(peers, 'rec-mini')).toBe('ambiguous');
    expect(findPeer(peers, 'nope')).toBeNull();
    expect(findPeer(peers, '  ')).toBeNull();
  });
});

describe('peerViaOf (electron/remote/peerVia.ts)', () => {
  it('places an origin: HTTPS, Tailscale, home network, else plain HTTP across the Internet', () => {
    expect(peerViaOf('https://aasc.example.com')).toBe('https');
    expect(peerViaOf('http://100.100.1.2:3333')).toBe('tailnet');
    expect(peerViaOf('http://192.168.4.51:3333')).toBe('lan');
    expect(peerViaOf('http://203.0.113.9:3333')).toBe('public');
    expect(peerViaOf('http://some-name.local:3333')).toBe('public');
    expect(peerViaOf('ftp://192.168.4.51')).toBe('public');
    expect(peerViaOf('not a url')).toBe('public');
  });
});
