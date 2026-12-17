// test/passkeys.test.ts — fingerprint / face sign-in (Dec 18 2026). A software authenticator (a P-256 key)
// answers the real WebAuthn checks: a fresh password sign-in adds a passkey, the passkey signs in with the
// same cookie a password gives, wrong answers count toward the login lockout, challenges are one-use,
// a password change makes old passkeys inert, plain HTTP / IP hosts are refused, and only this computer
// lists or removes them.
import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockConfig: { passwordHash: string | null } = { passwordHash: null };
vi.mock('../server/serverConfig.js', () => ({ config: mockConfig }));
vi.mock('../server/logger.js', () => ({
  default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), debugJson: vi.fn(), isDebug: false },
}));

type Auth = typeof import('../server/authManager.js');
type Pk = typeof import('../server/passkeys.js');
let auth: Auth;
let pk: Pk;
let dir: string;
let server: Server;
let port: number;
let local: boolean;
let ip: string;
let ipSeq = 0;
let store: ReturnType<Pk['createPasskeyStore']>;
let fresh: ReturnType<Pk['createPasskeyFreshness']>;

const HOST = 'mac.tail1234.ts.net';
const ORIGIN = `https://${HOST}`;
const b64u = (b: Uint8Array | Buffer): string => Buffer.from(b).toString('base64url');

beforeEach(async () => {
  vi.resetModules();
  auth = await import('../server/authManager.js');
  pk = await import('../server/passkeys.js');
  mockConfig.passwordHash = auth.hashPassword('Tr1cky-pass');
  dir = await mkdtemp(join(tmpdir(), 'passkeys-'));
  store = pk.createPasskeyStore(join(dir, pk.PASSKEYS_FILE));
  fresh = pk.createPasskeyFreshness();
  local = false;
  ip = `10.8.8.${++ipSeq}`;
  const app = express();
  app.use(express.json());
  app.use('/api/auth/passkey', pk.createPasskeyRouter({ store, isHosted: () => false, isLocal: () => local, clientIp: () => ip, freshness: fresh }));
  await new Promise<void>((resolve) => { server = app.listen(0, '127.0.0.1', () => resolve()); });
  port = (server.address() as AddressInfo).port;
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

interface Reply { status: number; body: Record<string, unknown>; cookie: string | null }

function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = httpRequest({
      host: '127.0.0.1', port, method, path: `/api/auth/passkey${path}`,
      headers: { host: HOST, 'x-forwarded-proto': 'https', ...(data ? { 'content-type': 'application/json' } : {}), ...headers },
    }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => {
        const setCookie = res.headers['set-cookie']?.join(';') ?? '';
        resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {}, cookie: /auth_token=([^;]+)/.exec(setCookie)?.[1] ?? null });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

/** A device's platform authenticator, in software. */
class SoftAuthenticator {
  readonly key: KeyObject;
  readonly id = Buffer.from(`cred-${Math.random()}`);
  count = 0;
  constructor() { this.key = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey; }

  private authData(rpId: string, flags: number, attested?: Buffer): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.count);
    return Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([flags]), counter, ...(attested ? [attested] : [])]);
  }

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  create(options: { challenge: string; rp: { id: string } }, opts: { origin?: string; uv?: boolean } = {}) {
    const jwk = this.key.export({ format: 'jwk' });
    const cose = new Map<number, number | Uint8Array>([
      [1, 2], [3, -7], [-1, 1],
      [-2, Buffer.from(String(jwk.x), 'base64url')], [-3, Buffer.from(String(jwk.y), 'base64url')],
    ]);
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.id.length);
    const attested = Buffer.concat([Buffer.alloc(16), idLen, this.id, Buffer.from(isoCBOR.encode(cose))]);
    const flags = 0x01 | (opts.uv === false ? 0 : 0x04) | 0x40;
    const attestationObject = isoCBOR.encode(new Map<string, unknown>([
      ['fmt', 'none'], ['attStmt', new Map()], ['authData', this.authData(options.rp.id, flags, attested)],
    ]) as never);
    return {
      id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64u(this.clientData('webauthn.create', options.challenge, opts.origin ?? ORIGIN)), attestationObject: b64u(attestationObject), transports: ['internal'] },
    };
  }

  get(options: { challenge: string; rpId: string }, opts: { origin?: string; key?: KeyObject } = {}) {
    this.count += 1;
    const authData = this.authData(options.rpId, 0x01 | 0x04);
    const clientData = this.clientData('webauthn.get', options.challenge, opts.origin ?? ORIGIN);
    const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), opts.key ?? this.key);
    return {
      id: b64u(this.id), rawId: b64u(this.id), type: 'public-key', clientExtensionResults: {},
      response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) },
    };
  }
}

/** A fresh password sign-in, as /api/auth/login makes one. */
function passwordSignIn(): string {
  const token = auth.createToken();
  fresh.note(auth.getTokenLineage(token));
  return token;
}

async function addPasskey(device: SoftAuthenticator, token: string, label = 'MacBook · Touch ID'): Promise<Reply> {
  const cookie = { cookie: `auth_token=${token}` };
  const opts = await call('POST', '/add/options', {}, cookie);
  expect(opts.status).toBe(200);
  return call('POST', '/add/verify', { credential: device.create(opts.body.options as never), label }, cookie);
}

async function signIn(device: SoftAuthenticator, opts: { origin?: string; key?: KeyObject } = {}): Promise<Reply> {
  const options = await call('POST', '/login/options', {});
  expect(options.status).toBe(200);
  return call('POST', '/login/verify', { credential: device.get(options.body.options as never, opts) });
}

describe('where passkeys work', () => {
  it('needs https and a name: an IP or plain HTTP is UNSUPPORTED, localhost is allowed', () => {
    const site = (host: string, https = false) => pk.passkeySiteOf({ headers: { host, ...(https ? { 'x-forwarded-proto': 'https' } : {}) }, secure: false } as never);
    expect(site('192.168.4.51:3333')).toBeNull();
    expect(site('192.168.4.51:3333', true)).toBeNull();
    expect(site('[fd00::1]:3333', true)).toBeNull();
    expect(site('mac.local:3333')).toBeNull();
    expect(site('mac.local:3333', true)).toEqual({ rpId: 'mac.local', origin: 'https://mac.local:3333' });
    expect(site('localhost:3333')).toEqual({ rpId: 'localhost', origin: 'http://localhost:3333' });
  });

  it('answers UNSUPPORTED on a LAN IP over plain HTTP', async () => {
    const res = await call('POST', '/login/options', {}, { host: '192.168.4.51:3333', 'x-forwarded-proto': 'http' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('UNSUPPORTED');
  });

  it('answers NO_PASSWORD without a dashboard password', async () => {
    mockConfig.passwordHash = null;
    expect((await call('POST', '/login/options', {})).body.code).toBe('NO_PASSWORD');
  });
});

describe('adding a passkey', () => {
  it('a fresh password sign-in adds one; it is saved 0600 with no secret in it', async () => {
    const device = new SoftAuthenticator();
    const res = await addPasskey(device, passwordSignIn());
    expect(res.status).toBe(200);
    const [saved] = store.all();
    expect(saved).toMatchObject({ id: b64u(device.id), rpId: HOST, label: 'MacBook · Touch ID', counter: 0, lastUsedAt: null });
    expect((await stat(join(dir, pk.PASSKEYS_FILE))).mode & 0o777).toBe(0o600);
  });

  it('refuses without a session, with a stale sign-in, and for a paired phone', async () => {
    expect((await call('POST', '/add/options', {})).status).toBe(401);
    const stale = auth.createToken(); // valid, but not from a password sign-in just now
    expect((await call('POST', '/add/options', {}, { cookie: `auth_token=${stale}` })).body.code).toBe('NOT_FRESH');
    const phone = auth.createToken('phone-1');
    fresh.note(auth.getTokenLineage(phone));
    expect((await call('POST', '/add/options', {}, { cookie: `auth_token=${phone}` })).status).toBe(403);
    expect(store.all()).toEqual([]);
  });

  it('refuses an answer made for another origin, and a challenge answered twice', async () => {
    const token = passwordSignIn();
    const cookie = { cookie: `auth_token=${token}` };
    const opts = await call('POST', '/add/options', {}, cookie);
    const evil = new SoftAuthenticator().create(opts.body.options as never, { origin: 'https://evil.example' });
    expect((await call('POST', '/add/verify', { credential: evil }, cookie)).status).toBe(400);
    // The challenge was used up by that try.
    const again = new SoftAuthenticator().create(opts.body.options as never);
    expect((await call('POST', '/add/verify', { credential: again }, cookie)).body.code).toBe('EXPIRED');
    expect(store.all()).toEqual([]);
  });

  it('refuses a passkey added without the fingerprint / face check (no user verification)', async () => {
    const token = passwordSignIn();
    const cookie = { cookie: `auth_token=${token}` };
    const opts = await call('POST', '/add/options', {}, cookie);
    const res = await call('POST', '/add/verify', { credential: new SoftAuthenticator().create(opts.body.options as never, { uv: false }) }, cookie);
    expect(res.status).toBe(400);
    expect(store.all()).toEqual([]);
  });
});

describe('signing in with a passkey', () => {
  it('gives the same session a password does and updates the counter', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const res = await signIn(device);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: true, expiresIn: auth.TOKEN_TTL_SECONDS });
    expect(auth.validateToken(res.cookie)).toBe(true);
    expect(auth.getTokenDeviceId(res.cookie)).toBeNull();
    expect(store.all()[0]).toMatchObject({ counter: 1 });
    expect(store.all()[0].lastUsedAt).not.toBeNull();
  });

  it('a passkey sign-in cannot add another passkey (only the password can)', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const res = await signIn(device);
    expect((await call('POST', '/add/options', {}, { cookie: `auth_token=${res.cookie}` })).body.code).toBe('NOT_FRESH');
  });

  it('says NONE when this address has no passkey', async () => {
    const res = await call('POST', '/login/options', {});
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('NONE');
  });

  it('a wrong signature counts toward the lockout and gives no session', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    const res = await signIn(device, { key: other });
    expect(res.status).toBe(401);
    expect(res.body.attemptsLeft).toBe(auth.LOGIN_MAX_ATTEMPTS - 1);
    expect(res.cookie).toBeNull();
  });

  it('five wrong answers lock the address, and the lock stops passkeys too', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
    for (let i = 0; i < auth.LOGIN_MAX_ATTEMPTS - 1; i++) expect((await signIn(device, { key: other })).status).toBe(401);
    expect((await signIn(device, { key: other })).status).toBe(429);
    const blocked = await call('POST', '/login/options', {});
    expect(blocked.status).toBe(429);
  });

  it('refuses a replayed answer (one-use challenge) and an answer from another origin', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const options = await call('POST', '/login/options', {});
    const answer = device.get(options.body.options as never);
    const first = await call('POST', '/login/verify', { credential: answer });
    expect(first.status).toBe(200);
    const replay = await call('POST', '/login/verify', { credential: answer });
    expect(replay.status).toBe(400);
    expect(replay.cookie).toBeNull();
    expect((await signIn(device, { origin: 'https://evil.example' })).status).toBe(401);
  });

  it('an expired or pushed-out challenge costs no try (security review, Dec 18)', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const options = await call('POST', '/login/options', {});
    // Someone else's flood from another address does not push this client's challenge out ...
    const mine = ip;
    ip = '10.66.66.66';
    for (let i = 0; i < 20; i++) await call('POST', '/login/options', {});
    ip = mine;
    const ok = await call('POST', '/login/verify', { credential: device.get(options.body.options as never) });
    expect(ok.status).toBe(200);
    // ... and an answer to an unknown challenge is a 400 EXPIRED, not a counted wrong answer.
    const stale = device.get({ challenge: 'bm90LWlzc3VlZA', rpId: HOST });
    for (let i = 0; i < auth.LOGIN_MAX_ATTEMPTS + 1; i++) {
      const res = await call('POST', '/login/verify', { credential: stale });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('EXPIRED');
    }
    expect(auth.checkLoginRateLimit(ip)).toBe(0);
  });

  it('a localhost passkey is this computer’s only: through a tunnel it is UNSUPPORTED', async () => {
    const remote = await call('POST', '/login/options', {}, { host: 'localhost:4444', 'x-forwarded-proto': 'http' });
    expect(remote.body.code).toBe('UNSUPPORTED');
    local = true;
    const here = await call('POST', '/login/options', {}, { host: 'localhost:4444', 'x-forwarded-proto': 'http' });
    expect(here.body.code).toBe('NONE');
  });

  it('a passkey for one host does not sign in on another', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    const res = await call('POST', '/login/options', {}, { host: 'other.tail1234.ts.net' });
    expect(res.body.code).toBe('NONE');
  });

  it('a password change makes every older passkey inert', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    mockConfig.passwordHash = auth.hashPassword('N3w-and-better');
    expect(store.all()).toEqual([]);
    expect((await call('POST', '/login/options', {})).body.code).toBe('NONE');
  });
});

describe('managing passkeys', () => {
  it('only this computer lists or removes them', async () => {
    const device = new SoftAuthenticator();
    await addPasskey(device, passwordSignIn());
    expect((await call('GET', '/')).status).toBe(403);
    expect((await call('DELETE', `/${b64u(device.id)}`)).status).toBe(403);
    local = true;
    const list = await call('GET', '/');
    expect(list.body.passkeys).toEqual([expect.objectContaining({ id: b64u(device.id), label: 'MacBook · Touch ID', rpId: HOST })]);
    expect(JSON.stringify(list.body)).not.toContain('publicKey');
    expect((await call('DELETE', `/${b64u(device.id)}`, undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    const session = (await signIn(device)).cookie;
    expect(auth.validateToken(session)).toBe(true);
    expect((await call('DELETE', `/${b64u(device.id)}`)).status).toBe(200);
    expect(store.all()).toEqual([]);
    // The sign-ins it opened end with it (security review, Dec 18).
    expect(auth.validateToken(session)).toBe(false);
    expect((await call('DELETE', `/${b64u(device.id)}`)).status).toBe(404);
  });
});
