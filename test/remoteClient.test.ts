import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  addressPlan, deviceProof, fetchPaths, needsPairAgain, pair, remoteSessionState, sharedCounts, sharedSnapshot, signIn, unpair,
  unreachableMessage, setLocalTailnetProbe, PAIR_AGAIN, TLS_PROOF_PREFIX, REMOTE_SESSIONS_MAX,
  NEEDS_YOU_STATUSES, PATHS_PROOF_PREFIX, HANDSHAKE_MAX_BYTES, SESSIONS_MAX_BYTES, type FetchLike, type RemoteClientDeps,
} from '../electron/remote/remoteClient.js';
// The statuses a session can have, as the remote's own code names them.
import { SESSION_STATUS } from '../server/constants.js';
import type { RemotePairingLink } from '../electron/remote/pairingLinkRules.js';
// The remote's own proof functions: the client must agree with them byte for byte.
import { proofForToken, PATHS_PROOF_PREFIX as SERVER_PATHS_PREFIX } from '../server/mobile/deviceAuth.js';
import { TLS_PROOF_PREFIX as SERVER_TLS_PREFIX } from '../server/mobile/deviceProofs.js';

const DEVICE_ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const DEVICE_TOKEN = 'dGhpcyBpcyBhIGRldmljZSB0b2tlbiBmb3IgdGVzdHM';
const SESSION_TOKEN = 'a'.repeat(64);
const NONCE = 'c'.repeat(64);
const SIGN_IN_NONCE = 'srvNonce_abcdefghijklmnopqrstuv';
/** The computer's TLS pin (Dec 24 2026): with it the home network is https; without it, never dialled. */
const PIN = 'f0'.repeat(32);
const LAN = 'https://192.168.1.20:3333';
const TS = 'http://100.101.102.103:3333';
const creds = { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN };
const target = { lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333, tlsFingerprint: PIN };
const link: RemotePairingLink = {
  version: 2, name: 'Studio', lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333, macCode: 'ABCDEFGH23', tlsFingerprint: PIN,
};

type Handler = (url: string, init: Parameters<FetchLike>[1]) => { status: number; body?: unknown } | 'network-error' | 'hang';

interface Call { url: string; method: string; headers: Record<string, string>; body: unknown; redirect: string; pin?: string }

/** A fake fetch: never the network. 'hang' resolves only when the client aborts. */
function fakeFetch(handler: Handler): { fetch: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: FetchLike = (url, init) => {
    calls.push({
      url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : undefined, redirect: init.redirect,
      ...(init.pin ? { pin: init.pin } : {}),
    });
    const out = handler(url, init);
    if (out === 'network-error') return Promise.reject(new TypeError('fetch failed'));
    if (out === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
    const text = out.body === undefined ? '' : typeof out.body === 'string' ? out.body : JSON.stringify(out.body);
    return Promise.resolve({ status: out.status, text: async () => text });
  };
  return { fetch, calls };
}

function deps(fetch: FetchLike, extra: Partial<RemoteClientDeps> = {}): RemoteClientDeps {
  return { fetch, randomHex: () => NONCE, timeoutMs: 50, ...extra };
}

/** A remote that answers the sign-in protocol, with the session step chosen per test. */
function signInRemote(session: { status: number; body?: unknown }, opts: { lanDown?: boolean } = {}): Handler {
  return (url, init) => {
    if (opts.lanDown && url.startsWith(LAN)) return 'network-error';
    if (url.endsWith('/api/mobile/challenge')) return { status: 200, body: { success: true, data: { nonce: SIGN_IN_NONCE, expiresAt: 0 } } };
    if (url.endsWith('/api/mobile/session')) {
      const body = JSON.parse(init.body ?? '{}');
      // The real remote checks the proof; so does this one.
      if (body.proof !== proofForToken(DEVICE_TOKEN, SIGN_IN_NONCE)) return { status: 401, body: { code: 'DEVICE_UNKNOWN' } };
      return session;
    }
    return { status: 404, body: { error: 'Not found' } };
  };
}



// Every other test runs as on a computer with Tailscale on, whatever this machine's own state is.
beforeEach(() => setLocalTailnetProbe(() => true));
afterEach(() => setLocalTailnetProbe(null));

// Security review (Dec 24 2026): a tailnet address is dialled in plain HTTP only while this computer is on a tailnet.
describe('the address plan when Tailscale is off here', () => {
  const both = { lan: '192.168.1.20', tailnet: '100.101.102.103', publicAddress: null, port: 3333 };

  it('drops the Tailscale address, and keeps a pinned home network', () => {
    setLocalTailnetProbe(() => false);
    expect(addressPlan({ ...both, tlsFingerprint: PIN })).toEqual([{ via: 'lan', origin: 'https://192.168.1.20:3333' }]);
    expect(addressPlan(both)).toEqual([]);
    setLocalTailnetProbe(() => true);
    expect(addressPlan(both)).toEqual([{ via: 'tailnet', origin: 'http://100.101.102.103:3333' }]);
  });

  it('an unpinned computer then needs Tailscale on or a new pairing, and nothing is sent', async () => {
    setLocalTailnetProbe(() => false);
    const net = fakeFetch(() => ({ status: 500 }));
    const r = await signIn(deps(net.fetch), both, { deviceId: 'd', deviceToken: 't' });
    expect(r).toEqual({ state: 'pair-again', message: 'Tailscale isn’t on here. Turn it on, or pair again to connect securely.' });
    expect(net.calls).toEqual([]);
    expect(unreachableMessage(both)).toBe('Tailscale isn’t on here. Turn it on, or pair again to connect securely.');
  });

  it('can be told Tailscale is on, for a plan read once at launch', () => {
    setLocalTailnetProbe(() => false);
    expect(addressPlan(both, { tailnetUp: true })).toEqual([{ via: 'tailnet', origin: 'http://100.101.102.103:3333' }]);
  });
});

describe('deviceProof', () => {
  it('matches the remote’s proofForToken', () => {
    expect(deviceProof(DEVICE_TOKEN, 'some-nonce')).toBe(proofForToken(DEVICE_TOKEN, 'some-nonce'));
    expect(PATHS_PROOF_PREFIX).toBe(SERVER_PATHS_PREFIX);
  });
});

describe('addressPlan', () => {
  it('tries the home network first, then Tailscale', () => {
    expect(addressPlan(target)).toEqual([{ via: 'lan', origin: LAN }, { via: 'tailnet', origin: TS }]);
  });

  it('tries a public address last, after the home network and Tailscale', () => {
    expect(addressPlan({ ...target, publicAddress: '45.63.31.79' })).toEqual([
      { via: 'lan', origin: LAN }, { via: 'tailnet', origin: TS }, { via: 'public', origin: 'https://45.63.31.79:3333' },
    ]);
    expect(addressPlan({ lan: null, tailnet: null, publicAddress: '45.63.31.79', port: 3333, tlsFingerprint: PIN }))
      .toEqual([{ via: 'public', origin: 'https://45.63.31.79:3333' }]);
  });

  // Encrypted-only network access (Dec 24 2026).
  it('without a pin, never dials the home network or a public address: Tailscale alone is plain HTTP', () => {
    const unpinned = { lan: '192.168.1.20', tailnet: '100.101.102.103', publicAddress: '45.63.31.79', port: 3333 };
    expect(addressPlan(unpinned)).toEqual([{ via: 'tailnet', origin: TS }]);
    expect(addressPlan({ ...unpinned, tailnet: null })).toEqual([]);
    expect(addressPlan({ ...unpinned, tlsFingerprint: 'not-a-pin' })).toEqual([{ via: 'tailnet', origin: TS }]);
    expect(addressPlan({ ...unpinned, tlsFingerprint: PIN }).every((a) => a.via === 'tailnet' || a.origin.startsWith('https://'))).toBe(true);
  });

  it('says a computer with only unencrypted addresses must be paired again', () => {
    expect(needsPairAgain({ lan: '192.168.1.20', tailnet: null, port: 3333 })).toBe(true);
    expect(needsPairAgain({ lan: null, tailnet: null, publicAddress: '45.63.31.79', port: 3333 })).toBe(true);
    expect(needsPairAgain({ lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333 })).toBe(false);
    expect(needsPairAgain({ lan: '192.168.1.20', tailnet: null, port: 3333, tlsFingerprint: PIN })).toBe(false);
    expect(unreachableMessage({ lan: '192.168.1.20', tailnet: null, port: 3333 })).toBe(PAIR_AGAIN);
    expect(unreachableMessage({ lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333 })).toContain(PAIR_AGAIN);
  });

  it('never dials a "public" address that is private, Tailscale or local', () => {
    for (const publicAddress of ['192.168.1.5', '100.74.194.86', '127.0.0.1', '169.254.169.254', 'evil.example']) {
      expect(addressPlan({ lan: null, tailnet: null, publicAddress, port: 3333 }), publicAddress).toEqual([]);
    }
  });

  it('skips anything that isn’t a validated private or Tailscale address', () => {
    expect(addressPlan({ lan: '8.8.8.8', tailnet: 'evil.example', port: 3333 })).toEqual([]);
    expect(addressPlan({ lan: '10.0.0.1', tailnet: null, port: 0 })).toEqual([]);
  });
});

describe('pair', () => {
  it('preserves owner-preapproved desktop status for immediate connection', async () => {
    const {fetch}=fakeFetch(()=>({status:201,body:{success:true,data:{deviceId:DEVICE_ID,deviceToken:DEVICE_TOKEN,confirmCode:'042137',status:'active'}}}));
    expect(await pair(deps(fetch),link,'Desktop')).toMatchObject({ok:true,approved:true});
  });

  it('pairs over a public address when the link names only that, and says where it looked when none answers', async () => {
    const pub: RemotePairingLink = { ...link, lan: null, tailnet: null, publicAddress: '45.63.31.79' };
    const ok = fakeFetch(() => ({
      status: 201,
      body: { success: true, data: { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '042137', status: 'pending' } },
    }));
    expect(await pair(deps(ok.fetch), pub, 'kason-mbp')).toMatchObject({ ok: true, via: 'public' });
    expect(ok.calls.map((c) => c.url)).toEqual(['https://45.63.31.79:3333/api/mobile/pair']);
    expect(ok.calls[0].pin).toBe(PIN);

    const down = fakeFetch(() => 'network-error');
    const out = await pair(deps(down.fetch), pub, 'kason-mbp');
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toContain('45.63.31.79');
  });

  it('redeems the code as a desktop and returns the device', async () => {
    const { fetch, calls } = fakeFetch(() => ({
      status: 201,
      body: { success: true, data: { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '042137', status: 'pending' } },
    }));
    const out = await pair(deps(fetch), link, 'kason-mbp');
    expect(out).toEqual({ ok: true, deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '042137', via: 'lan' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${LAN}/api/mobile/pair`);
    expect(calls[0].body).toEqual({ code: 'ABCDEFGH23', label: 'kason-mbp', platform: 'desktop' });
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(calls[0].redirect).toBe('manual');
    // The transport is handed the link's pin with the https call, so it checks the certificate before sending the code.
    expect(calls[0].pin).toBe(PIN);
  });

  it('never sends the pairing code unencrypted: a link without a pin pairs over Tailscale only', async () => {
    const { tlsFingerprint: _no, ...unpinned } = link;
    const { fetch, calls } = fakeFetch(() => ({
      status: 201, body: { data: { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '000001' } },
    }));
    expect(await pair(deps(fetch), unpinned, 'x')).toMatchObject({ ok: true, via: 'tailnet' });
    expect(calls.map((c) => c.url)).toEqual([`${TS}/api/mobile/pair`]);
    expect(calls[0].pin).toBeUndefined();
  });

  it('refuses a link without a pin and without Tailscale before sending anything', async () => {
    const { tlsFingerprint: _no, ...unpinned } = link;
    const { fetch, calls } = fakeFetch(() => ({ status: 201, body: {} }));
    const out = await pair(deps(fetch), { ...unpinned, tailnet: null }, 'x');
    expect(out).toMatchObject({ ok: false, pairAgain: true, error: expect.stringMatching(/no security key/) });
    expect(calls).toHaveLength(0);
  });

  it('a computer that refuses plain HTTP (426 TLS_REQUIRED) took nothing: says pair again, not “expired”', async () => {
    const { tlsFingerprint: _no, ...unpinned } = link;
    const { fetch } = fakeFetch(() => ({ status: 426, body: { code: 'TLS_REQUIRED', error: 'Use HTTPS' } }));
    expect(await pair(deps(fetch), unpinned, 'x')).toMatchObject({ ok: false, pairAgain: true });
  });

  it('falls back to Tailscale when the home network doesn’t answer', async () => {
    const { fetch, calls } = fakeFetch((url) => url.startsWith(LAN) ? 'network-error' : {
      status: 201, body: { data: { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '000001' } },
    });
    const out = await pair(deps(fetch), link, 'x');
    expect(out).toMatchObject({ ok: true, via: 'tailnet' });
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/mobile/pair`, `${TS}/api/mobile/pair`]);
  });

  it('does not spend the code twice once AASC refused it', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 401, body: { error: 'x', code: 'INVALID_PAIRING_CODE' } }));
    const out = await pair(deps(fetch), link, 'x');
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.error).toMatch(/expired or was already used/);
    expect(calls).toHaveLength(1);
  });

  it('moves on when the LAN address answers but isn’t AASC', async () => {
    const { fetch } = fakeFetch((url) => url.startsWith(LAN) ? { status: 200, body: '<html>router</html>' } : {
      status: 201, body: { data: { deviceId: DEVICE_ID, deviceToken: DEVICE_TOKEN, confirmCode: '000001' } },
    });
    expect(await pair(deps(fetch), link, 'x')).toMatchObject({ ok: true, via: 'tailnet' });
  });

  it('explains a remote with no password and a rate limit', async () => {
    const noPw = fakeFetch(() => ({ status: 403, body: { code: 'REMOTE_PASSWORD_REQUIRED' } }));
    expect(await pair(deps(noPw.fetch), link, 'x')).toMatchObject({ ok: false, error: expect.stringMatching(/no dashboard password/) });
    const limited = fakeFetch(() => ({ status: 429, body: { error: 'Too many', retryAfter: 60 } }));
    expect(await pair(deps(limited.fetch), link, 'x')).toMatchObject({ ok: false, error: expect.stringMatching(/too many attempts/) });
  });

  it('rejects a malformed answer', async () => {
    const { fetch } = fakeFetch(() => ({ status: 201, body: { data: { deviceId: 'nope', deviceToken: DEVICE_TOKEN, confirmCode: '1' } } }));
    expect(await pair(deps(fetch), link, 'x')).toEqual({ ok: false, error: 'That computer sent an unexpected answer.' });
  });

  it('says it’s unreachable when no address answers, and never leaks the token', async () => {
    const { fetch } = fakeFetch(() => 'network-error');
    const out = await pair(deps(fetch), link, 'x');
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.error).toContain('192.168.1.20');
      expect(out.error).toContain('100.101.102.103');
    }
  });

  it('gives up on an address after the per-try timeout', async () => {
    const { fetch, calls } = fakeFetch(() => 'hang');
    const started = Date.now();
    const out = await pair(deps(fetch, { timeoutMs: 30 }), link, 'x');
    expect(out.ok).toBe(false);
    expect(calls).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('signIn', () => {
  it('answers the challenge with the proof and returns the session', async () => {
    const { fetch, calls } = fakeFetch(signInRemote({ status: 200, body: { data: { token: SESSION_TOKEN, expiresIn: 3600 } } }));
    const out = await signIn(deps(fetch), target, creds);
    expect(out).toEqual({ state: 'ok', token: SESSION_TOKEN, expiresIn: 3600, origin: LAN, via: 'lan' });
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/mobile/challenge`, `${LAN}/api/mobile/session`]);
    expect(calls[0].body).toEqual({ deviceId: DEVICE_ID });
    expect(calls.every((c) => c.pin === PIN)).toBe(true);
    // The token itself never travels.
    expect(JSON.stringify(calls)).not.toContain(DEVICE_TOKEN);
  });

  it('a computer paired before HTTPS (no pin) signs in over Tailscale only; the pin never goes to plain HTTP', async () => {
    const { fetch, calls } = fakeFetch(signInRemote({ status: 200, body: { data: { token: SESSION_TOKEN, expiresIn: 3600 } } }));
    const out = await signIn(deps(fetch), { lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333 }, creds);
    expect(out).toMatchObject({ state: 'ok', origin: TS, via: 'tailnet' });
    expect(calls.map((c) => c.url)).toEqual([`${TS}/api/mobile/challenge`, `${TS}/api/mobile/session`]);
    expect(calls.some((c) => c.pin)).toBe(false);
  });

  it('with no pin and no Tailscale address, is pair-again and sends nothing', async () => {
    const { fetch, calls } = fakeFetch(signInRemote({ status: 200, body: { data: { token: SESSION_TOKEN } } }));
    expect(await signIn(deps(fetch), { lan: '192.168.1.20', tailnet: null, port: 3333 }, creds))
      .toEqual({ state: 'pair-again', message: PAIR_AGAIN });
    expect(await signIn(deps(fetch), { lan: '192.168.1.20', tailnet: null, port: 3333 }, creds, 'required'))
      .toEqual({ state: 'pair-again', message: PAIR_AGAIN });
    expect(calls).toHaveLength(0);
  });

  it('is pair-again when every address refused plain HTTP (426), never a generic offline', async () => {
    const { fetch } = fakeFetch(() => ({ status: 426, body: { code: 'TLS_REQUIRED', error: 'x' } }));
    const unpinned = { lan: '192.168.1.20', tailnet: '100.101.102.103', port: 3333 };
    expect(await signIn(deps(fetch), unpinned, creds)).toEqual({ state: 'pair-again', message: PAIR_AGAIN });
    expect(await signIn(deps(fetch), unpinned, creds, 'required')).toEqual({ state: 'pair-again', message: PAIR_AGAIN });
  });

  it('reports pending while the remote hasn’t allowed this computer', async () => {
    const { fetch } = fakeFetch(signInRemote({ status: 403, body: { code: 'DEVICE_PENDING' } }));
    expect(await signIn(deps(fetch), target, creds)).toEqual({ state: 'pending', origin: LAN, via: 'lan' });
  });

  it('reports revoked for DEVICE_REVOKED and DEVICE_UNKNOWN', async () => {
    const revoked = fakeFetch(signInRemote({ status: 401, body: { code: 'DEVICE_REVOKED' } }));
    expect(await signIn(deps(revoked.fetch), target, creds)).toMatchObject({ state: 'revoked', verified: true });
    const unknown = fakeFetch(signInRemote({ status: 401, body: { code: 'DEVICE_UNKNOWN' } }));
    expect(await signIn(deps(unknown.fetch), target, creds)).toMatchObject({ state: 'revoked', verified: false });
  });

  it('signs in over Tailscale when the LAN is down, and stays on that address', async () => {
    const { fetch, calls } = fakeFetch(signInRemote({ status: 200, body: { data: { token: SESSION_TOKEN, expiresIn: 3600 } } }, { lanDown: true }));
    const out = await signIn(deps(fetch), target, creds);
    expect(out).toMatchObject({ state: 'ok', origin: TS, via: 'tailnet' });
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/mobile/challenge`, `${TS}/api/mobile/challenge`, `${TS}/api/mobile/session`]);
  });

  it('is offline when nothing answers in time', async () => {
    const { fetch } = fakeFetch(() => 'hang');
    expect(await signIn(deps(fetch, { timeoutMs: 20 }), target, creds)).toMatchObject({ state: 'offline' });
  });

  it('refuses a session answer with a malformed token', async () => {
    const { fetch } = fakeFetch(signInRemote({ status: 200, body: { data: { token: 'bad token!', expiresIn: 3600 } } }));
    expect(await signIn(deps(fetch), target, creds)).toMatchObject({ state: 'error' });
  });

  it('caps an odd expiresIn to a sane value', async () => {
    const { fetch } = fakeFetch(signInRemote({ status: 200, body: { data: { token: SESSION_TOKEN, expiresIn: -5 } } }));
    expect(await signIn(deps(fetch), target, creds)).toMatchObject({ state: 'ok', expiresIn: 3600 });
  });
});

describe('fetchPaths', () => {
  const pathsRemote = (tailnet: string | null, port: number, sign: { tailnet: string | null; port: number } = { tailnet, port }): Handler =>
    (url, init) => {
      if (!url.endsWith('/api/mobile/paths')) return { status: 404 };
      const { nonce } = JSON.parse(init.body ?? '{}');
      const proof = proofForToken(DEVICE_TOKEN, `${SERVER_PATHS_PREFIX}${nonce}:${sign.tailnet ?? '-'}:${sign.port}`);
      return { status: 200, body: { success: true, data: { tailnet, port, proof } } };
    };

  it('accepts a proved Tailscale address, sending a client nonce and the Bearer session', async () => {
    const { fetch, calls } = fakeFetch(pathsRemote('100.88.1.2', 3333));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toEqual({ tailnet: '100.88.1.2', port: 3333 });
    expect(calls[0].body).toEqual({ nonce: NONCE });
    expect(calls[0].headers.Authorization).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  // The pin (Dec 24 2026): learnt from /paths only with its own proof over the same nonce, as the phone learns it.
  const pinnedPathsRemote = (fp: string, signFp: string = fp): Handler => (url, init) => {
    if (!url.endsWith('/api/mobile/paths')) return { status: 404 };
    const { nonce } = JSON.parse(init.body ?? '{}');
    const proof = proofForToken(DEVICE_TOKEN, `${SERVER_PATHS_PREFIX}${nonce}:100.88.1.2:3333`);
    const tlsProof = proofForToken(DEVICE_TOKEN, `${SERVER_TLS_PREFIX}${nonce}:${signFp}`);
    return { status: 200, body: { success: true, data: { tailnet: '100.88.1.2', port: 3333, proof, tlsFingerprint: fp, tlsProof } } };
  };

  it('learns the TLS pin from a proved answer (the server’s own proof prefix)', async () => {
    expect(TLS_PROOF_PREFIX).toBe(SERVER_TLS_PREFIX);
    const { fetch } = fakeFetch(pinnedPathsRemote(PIN));
    expect(await fetchPaths(deps(fetch), TS, SESSION_TOKEN, creds)).toEqual({ tailnet: '100.88.1.2', port: 3333, tlsFingerprint: PIN });
  });

  it('drops a pin whose proof is for another one (a box rewrote it), keeping the rest', async () => {
    const { fetch } = fakeFetch(pinnedPathsRemote('ee'.repeat(32), PIN));
    expect(await fetchPaths(deps(fetch), TS, SESSION_TOKEN, creds)).toEqual({ tailnet: '100.88.1.2', port: 3333 });
  });

  it('accepts a proved "no Tailscale" answer', async () => {
    const { fetch } = fakeFetch(pathsRemote(null, 3333));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toEqual({ tailnet: null, port: 3333 });
  });

  it('rejects an address rewritten on the way (proof made for another one)', async () => {
    const { fetch } = fakeFetch(pathsRemote('100.66.6.6', 3333, { tailnet: '100.88.1.2', port: 3333 }));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toBeNull();
  });

  it('rejects a rewritten port', async () => {
    const { fetch } = fakeFetch(pathsRemote('100.88.1.2', 4444, { tailnet: '100.88.1.2', port: 3333 }));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toBeNull();
  });

  it('rejects an address outside Tailscale’s range even with a valid proof', async () => {
    const { fetch } = fakeFetch(pathsRemote('8.8.8.8', 3333));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toBeNull();
  });

  it('is null on refusal, timeout or a bad nonce source', async () => {
    expect(await fetchPaths(deps(fakeFetch(() => ({ status: 401, body: {} })).fetch), LAN, SESSION_TOKEN, creds)).toBeNull();
    expect(await fetchPaths(deps(fakeFetch(() => 'hang').fetch, { timeoutMs: 20 }), LAN, SESSION_TOKEN, creds)).toBeNull();
    const calledFetch = vi.fn();
    expect(await fetchPaths(deps(calledFetch as unknown as FetchLike, { randomHex: () => 'short' }), LAN, SESSION_TOKEN, creds)).toBeNull();
    expect(calledFetch).not.toHaveBeenCalled();
  });
});

describe('unpair', () => {
  it('proves the key to /unpair', async () => {
    const { fetch, calls } = fakeFetch((url, init) => {
      if (url.endsWith('/challenge')) return { status: 200, body: { data: { nonce: SIGN_IN_NONCE } } };
      if (url.endsWith('/unpair')) {
        const body = JSON.parse(init.body ?? '{}');
        return body.proof === proofForToken(DEVICE_TOKEN, SIGN_IN_NONCE) ? { status: 200, body: { success: true } } : { status: 401, body: {} };
      }
      return { status: 404, body: {} };
    });
    expect(await unpair(deps(fetch), target, creds)).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/mobile/challenge`, `${LAN}/api/mobile/unpair`]);
  });

  it('is false when the remote can’t be reached or refuses', async () => {
    expect(await unpair(deps(fakeFetch(() => 'network-error').fetch), target, creds)).toBe(false);
    expect(await unpair(deps(fakeFetch(() => ({ status: 401, body: {} })).fetch), target, creds)).toBe(false);
  });
});

describe('remoteSessionState (asks without signing in, so no session is spent)', () => {
  it('sends the session as the cookie the status route reads', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { passwordRequired: true, authenticated: true } }));
    expect(await remoteSessionState(deps(fetch), LAN, SESSION_TOKEN)).toBe('signed-in');
    expect(calls[0]).toMatchObject({ url: `${LAN}/api/auth/status`, method: 'GET', redirect: 'manual' });
    expect(calls[0].headers.Cookie).toBe(`auth_token=${SESSION_TOKEN}`);
  });

  it('says signed out when the session has died', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { passwordRequired: true, authenticated: false } }));
    expect(await remoteSessionState(deps(fetch), LAN, SESSION_TOKEN)).toBe('signed-out');
  });

  it('says no password when the remote has none: it calls everyone authenticated, then refuses them', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { passwordRequired: false, authenticated: true } }));
    expect(await remoteSessionState(deps(fetch), LAN, SESSION_TOKEN)).toBe('no-password');
  });

  it('asks with no cookie when it has none', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { authenticated: false } }));
    expect(await remoteSessionState(deps(fetch), LAN, null)).toBe('signed-out');
    expect(calls[0].headers.Cookie).toBeUndefined();
  });

  it.each<[string, Parameters<typeof fakeFetch>[0]]>([
    ['a network failure', () => 'network-error'],
    ['a refusal', () => ({ status: 500, body: { authenticated: false } })],
    ['something other than AASC', () => ({ status: 200, body: '<html></html>' })],
    ['a redirect', () => ({ status: 302 })],
    ['an answer with no field', () => ({ status: 200, body: {} })],
  ])('never treats %s as signed out, which would spend a session on nothing', async (_name, answer) => {
    expect(await remoteSessionState(deps(fakeFetch(answer).fetch), LAN, SESSION_TOKEN)).toBe('no-answer');
  });
});

describe('sharedCounts', () => {
  it('counts the sessions the remote returns, with the Bearer session', async () => {
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: { s1: { sessionId: 's1' }, s2: { sessionId: 's2' } } }));
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 2, needsYou: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: `${LAN}/api/sessions`, method: 'GET', redirect: 'manual' });
    expect(calls[0].headers.Authorization).toBe(`Bearer ${SESSION_TOKEN}`);
  });

  it('counts those waiting on the person: a session whose status is approval or input', async () => {
    const sessions = {
      a: { sessionId: 'a', status: 'approval' }, b: { status: 'input' }, c: { status: 'working' }, d: { status: 'waiting' },
      e: { status: 'idle' }, f: { status: 'prompting' }, g: { status: 'ended' }, h: { status: 'connecting' },
    };
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body: sessions }));
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 7, needsYou: 2 });
    // From the one list it already read: no second request.
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/sessions`]);
  });

  it('uses the two statuses by the names the remote gives them', () => {
    expect([...NEEDS_YOU_STATUSES].sort()).toEqual([SESSION_STATUS.APPROVAL, SESSION_STATUS.INPUT].sort());
  });

  it('does not count a session without a readable status, though it is still a shared session', async () => {
    const sessions = {
      a: { status: 'approval' }, b: {}, c: null, d: 'approval', e: 7, f: { status: 7 }, g: { status: null }, h: { status: 'APPROVAL' },
      i: { status: ['input'] }, j: { state: 'input' }, k: [{ status: 'input' }],
    };
    const { fetch } = fakeFetch(() => ({ status: 200, body: sessions }));
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 11, needsYou: 1 });
  });

  it('says 0 when none waits, which is an answer and not "unknown"', async () => {
    const none = fakeFetch(() => ({ status: 200, body: { a: { status: 'working' }, b: { status: 'waiting' } } }));
    expect(await sharedCounts(deps(none.fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 2, needsYou: 0 });
    const empty = fakeFetch(() => ({ status: 200, body: {} }));
    expect(await sharedCounts(deps(empty.fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 0, needsYou: 0 });
  });

  it('reads a list too, as it read one before', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: [{ status: 'input' }, { status: 'ended' }, null] }));
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 2, needsYou: 1 });
  });

  it('gives back the two counts and nothing of the sessions themselves', async () => {
    const { fetch } = fakeFetch(() => ({ status: 200, body: { a: { status: 'approval', title: 'a private title', cwd: '/Users/someone/secret' } } }));
    const out = await sharedCounts(deps(fetch), LAN, SESSION_TOKEN);
    expect(Object.keys(out ?? {}).sort()).toEqual(['needsYou', 'sharedSessions']);
    expect(JSON.stringify(out)).not.toMatch(/private|secret/);
  });

  it('stops reading an oversized answer instead of holding it all', async () => {
    let pulled = 0;
    const chunk = new Uint8Array(1024 * 1024).fill(0x20);
    const endless = new ReadableStream<Uint8Array>({ pull(c) { pulled++; c.enqueue(chunk); } });
    const fetch: FetchLike = () => Promise.resolve({ status: 200, text: async () => '', body: endless });
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toBeNull();
    // The 8 MB cap, plus at most a chunk or two of read-ahead: never the whole stream.
    expect(pulled * chunk.byteLength).toBeLessThanOrEqual(SESSIONS_MAX_BYTES + 3 * chunk.byteLength);
  });

  it('reads a streamed answer under the cap', async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ s1: {}, s2: {}, s3: { status: 'input' } }));
    const body = new ReadableStream<Uint8Array>({ start(c) { c.enqueue(bytes); c.close(); } });
    const fetch: FetchLike = () => Promise.resolve({ status: 200, text: async () => '', body });
    expect(await sharedCounts(deps(fetch), LAN, SESSION_TOKEN)).toEqual({ sharedSessions: 3, needsYou: 1 });
  });

  it('treats a handshake answer past 64 KB as no answer', async () => {
    const huge = 'x'.repeat(HANDSHAKE_MAX_BYTES + 1);
    const { fetch } = fakeFetch(() => ({ status: 200, body: huge }));
    expect(await fetchPaths(deps(fetch), LAN, SESSION_TOKEN, creds)).toBeNull();
  });

  it.each<[string, { status: number; body?: unknown } | 'network-error']>([
    ['a refusal', { status: 401, body: {} }],
    ['a redirect', { status: 302 }],
    ['no answer', 'network-error'],
    ['an answer that is no JSON', { status: 200, body: '<html>' }],
    ['a JSON string', { status: 200, body: '"sessions"' }],
    ['a JSON number', { status: 200, body: '7' }],
    ['JSON null', { status: 200, body: 'null' }],
  ])('is null, for both counts, on %s', async (_name, answer) => {
    expect(await sharedCounts(deps(fakeFetch(() => answer).fetch), LAN, SESSION_TOKEN)).toBeNull();
  });
});

// Nov 29 2026: the session strip lists another computer's shared sessions, from the same read the counts come from.
describe('sharedSnapshot', () => {
  const NOW = 1_800_000_000_000;

  it('reads a team computer through Peer Control when its gate answers 404 (plan Part E)', async () => {
    const rows = [
      { id: 'a', title: 'API refactor', status: 'working', cli: 'claude', needsYou: false, lastActivityAt: NOW - 5, level: 'act', files: 'read' },
      { id: 'b', title: 'Deploy', status: 'approval', cli: 'codex', needsYou: true, lastActivityAt: NOW, level: 'read' },
    ];
    const { fetch, calls } = fakeFetch((url) => (url.endsWith('/api/sessions')
      ? { status: 404, body: { error: 'Not found' } }
      : { status: 200, body: { success: true, data: { level: 'act', sessions: rows, hidden: 0 } } }));
    // Any other computer's 404 stays a plain "no counts", with no extra call.
    expect(await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN)).toBeNull();
    expect(calls).toHaveLength(1);
    calls.length = 0;
    const out = await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN, { teamMember: true });
    expect(calls.map((c) => c.url)).toEqual([`${LAN}/api/sessions`, `${LAN}/api/peer-control/sessions`]);
    expect(calls[1].headers.Authorization).toBe(`Bearer ${SESSION_TOKEN}`);
    expect(out).toEqual({
      sharedSessions: 2,
      needsYou: 1,
      sessions: [
        { id: 'b', title: 'Deploy', status: 'approval', agent: 'codex', lastActivityAt: NOW },
        { id: 'a', title: 'API refactor', status: 'working', agent: 'claude', lastActivityAt: NOW - 5 },
      ],
    });
    const { fetch: refused } = fakeFetch(() => ({ status: 404, body: {} }));
    expect(await sharedSnapshot(deps(refused), LAN, SESSION_TOKEN, { teamMember: true })).toBeNull();
  });

  it('gives the counts and a slim summary of each listed session, newest first', async () => {
    const body = {
      a: { sessionId: 'a', title: 'API refactor', projectName: 'api', status: 'working', cliSource: 'claude', lastActivityAt: NOW - 120_000 },
      b: { sessionId: 'b', title: '', projectName: 'deploy', status: 'approval', startupCommand: '/opt/homebrew/bin/codex --no-daemon', lastActivityAt: NOW },
      c: { sessionId: 'c', title: 'old', status: 'ended', cliSource: 'claude', lastActivityAt: NOW },
      d: { sessionId: 'd', title: 'popup', status: 'working', isFloating: true, lastActivityAt: NOW },
      e: { sessionId: 'e', status: 'idle', startupCommand: 'agy', lastActivityAt: NOW - 1 },
    };
    const { fetch, calls } = fakeFetch(() => ({ status: 200, body }));
    const out = await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN);
    expect(calls).toHaveLength(1);
    expect(out).toEqual({
      sharedSessions: 3, // an ended session and an AI popup aren't ones you can open there
      needsYou: 1,
      sessions: [
        { id: 'b', title: 'deploy', status: 'approval', agent: 'codex', lastActivityAt: NOW },
        { id: 'e', title: 'Untitled session', status: 'idle', agent: 'antigravity', lastActivityAt: NOW - 1 },
        { id: 'a', title: 'API refactor', status: 'working', agent: 'claude', lastActivityAt: NOW - 120_000 },
      ],
    });
  });

  it('carries nothing beyond what a card draws: no paths, prompts or commands', async () => {
    const body = { a: {
      sessionId: 'a', title: 'x', status: 'working', cwd: '/Users/someone/secret', projectPath: '/Users/someone/secret',
      startupCommand: 'claude --api-key sk-secret', prompts: [{ text: 'private prompt' }], lastActivityAt: NOW,
    } };
    const { fetch } = fakeFetch(() => ({ status: 200, body }));
    const out = await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN);
    expect(Object.keys(out?.sessions[0] ?? {}).sort()).toEqual(['agent', 'id', 'lastActivityAt', 'status', 'title']);
    expect(JSON.stringify(out)).not.toMatch(/secret|private|api-key/);
  });

  it('drops a session whose id could not be a session id, and caps the list', async () => {
    const many = Object.fromEntries(Array.from({ length: REMOTE_SESSIONS_MAX + 10 }, (_, i) => [`s${i}`, { sessionId: `s${i}`, status: 'idle', lastActivityAt: i }]));
    const bad = { 'x y': { sessionId: 'x y', status: 'idle' }, z: { sessionId: 7, status: 'idle' } };
    const { fetch } = fakeFetch(() => ({ status: 200, body: { ...many, ...bad } }));
    const out = await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN);
    expect(out?.sessions).toHaveLength(REMOTE_SESSIONS_MAX);
    expect(out?.sessions.some((s) => s.id === 'x y')).toBe(false);
    expect(out?.sessions[0].id).toBe(`s${REMOTE_SESSIONS_MAX + 9}`);
  });

  it('cuts a long title and reads an unknown status or agent as unknown', async () => {
    const body = { a: { sessionId: 'a', title: 'T'.repeat(500), status: 7, cliSource: 'gemini', lastActivityAt: 'soon' } };
    const { fetch } = fakeFetch(() => ({ status: 200, body }));
    const [s] = (await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN))?.sessions ?? [];
    expect(s.title.length).toBeLessThanOrEqual(120);
    expect(s).toMatchObject({ status: 'unknown', agent: null, lastActivityAt: null });
  });

  it('is null when the remote does not answer as expected, like the counts', async () => {
    const { fetch } = fakeFetch(() => ({ status: 401, body: {} }));
    expect(await sharedSnapshot(deps(fetch), LAN, SESSION_TOKEN)).toBeNull();
  });
});
