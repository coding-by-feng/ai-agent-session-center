/**
 * A sign-in made over the home LAN is never kept, and one found saved is never used.
 *
 * A private address names whoever holds it on the network this computer is on now. On a foreign
 * network that reuses the home subnet, a saved bearer token would go to some other host; before
 * sign-ins were kept, only a challenge proof ever went there. A home round trip is cheap, so the
 * home network simply signs in each time. Tailscale and public addresses keep the reuse.
 * Hermetic: a fake fetch, a store in a temp folder, a clock the test owns.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { main } from '../cli/client/index.js';
import { connect } from '../cli/client/connect.js';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import { addPaired, fakeRemote, testCtx, LAN, OWN_TAILNET, PUBLIC, T0, TS, type FakeRemote, type TestCtx } from './helpers/aascRemote.js';

const HOUR = 3_600_000;
const SIGN_IN = ['/api/mobile/challenge', '/api/mobile/session'];
const own = (remote: FakeRemote, origin?: string): string[] => remote.asked(origin).filter((p) => p !== '/api/mobile/paths');
const HOME_AND_TAILSCALE = { lan: '192.168.1.20', tailnet: '100.101.102.103', public: null };

describe('aasc store: the saved sign-in has no place for the home LAN', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let file: string;
  const base = { token: 't'.repeat(40), expiresAt: T0 + HOUR };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-lan-store-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store, 'vps', HOME_AND_TAILSCALE);
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('refuses to write one', () => {
    expect(() => store.writeSignIn(server.id, { ...base, origin: LAN, via: 'lan' } as never))
      .toThrow(expect.objectContaining({ name: 'ZodError' }));
    expect(existsSync(file)).toBe(false);
  });

  it('removes a file that claims one (an earlier build’s, or planted) and reads nothing', () => {
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...base, origin: LAN, via: 'lan' }), { mode: 0o600 });
    expect(store.readSignIn(server.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('still has a place for Tailscale, public and hosted sign-ins', () => {
    const tailnet = { ...base, origin: TS, via: 'tailnet' as const, self: OWN_TAILNET };
    store.writeSignIn(server.id, tailnet);
    expect(store.readSignIn(server.id)).toEqual(tailnet);
    for (const [origin, via] of [[PUBLIC, 'public'], ['https://order-abc.xclaude.dev', 'https']] as const) {
      store.writeSignIn(server.id, { ...base, origin, via });
      expect(store.readSignIn(server.id)).toEqual({ ...base, origin, via });
    }
  });
});

describe('aasc: a sign-in over the home LAN is never kept', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let remote: FakeRemote;
  let t: TestCtx;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-lan-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store, 'vps', HOME_AND_TAILSCALE);
    remote = fakeRemote();
    t = testCtx(store, remote.fetch);
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  /** The saved-sign-in file as an earlier build (or someone else) would have left it. */
  const plant = (signIn: Record<string, unknown>): void => {
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(file, JSON.stringify(signIn), { mode: 0o600 });
  };

  it('two commands in a row at home both sign in, and nothing is saved', async () => {
    for (const n of [1, 2]) {
      remote.clear();
      t.out.length = 0;
      expect(await run('ls')).toBe(0);
      expect(own(remote), `command ${n}`).toEqual([...SIGN_IN, '/api/sessions']);
      expect(remote.calls.every((c) => c.origin === LAN)).toBe(true);
      expect(t.out[0]).toBe('vps · online · home LAN · 1 shared');
      expect(existsSync(file), `command ${n}`).toBe(false);
      expect(store.readSignIn(server.id)).toBeNull();
    }
    expect(remote.signIns()).toBe(2);
    expect(remote.minted[0]).not.toBe(remote.minted[1]);
    // Only the device key and the day's address check sit in the keys folder.
    expect(readdirSync(join(dir, 'keys')).sort()).toEqual([`${server.id}.checked`, `${server.id}.key`]);
  });

  it('a home sign-in still serves its whole command: one sign-in, every request on it', async () => {
    expect(await run('send', 'shared one', 'hello')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions', '/api/terminals/term-1/write', '/api/terminals/term-1/write']);
    expect(remote.signIns()).toBe(1);
    expect(new Set(remote.calls.filter((c) => c.bearer !== null).map((c) => c.bearer))).toEqual(new Set([remote.minted[0]]));
    expect(existsSync(file)).toBe(false);
  });

  it('a saved file for the home address is removed and its token is sent nowhere', async () => {
    // What a build that still kept home sign-ins left behind: a live token, the right address, time to spare.
    expect(await run('ls')).toBe(0);
    const live = remote.minted[0];
    plant({ token: live, origin: LAN, via: 'lan', expiresAt: T0 + HOUR });
    remote.clear();

    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === live)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it('a planted file that files the home address under another name is not used either', async () => {
    const planted = 'p'.repeat(40);
    for (const via of ['tailnet', 'public', 'https']) {
      plant({ token: planted, origin: LAN, via, expiresAt: T0 + HOUR });
      remote.clear();
      expect(await run('ls'), via).toBe(0);
      expect(remote.calls.some((c) => c.bearer === planted), via).toBe(false);
      expect(existsSync(file), via).toBe(false);
    }
  });

  it('connect() itself never hands back a saved home sign-in', async () => {
    plant({ token: 'p'.repeat(40), origin: LAN, via: 'lan', expiresAt: T0 + HOUR });
    const conn = await connect(server, t.deps());
    expect(conn.via).toBe('lan');
    expect(conn.auth.bearer).toBe(remote.minted[0]);
    expect(own(remote)).toEqual(SIGN_IN);
    expect(existsSync(file)).toBe(false);
  });

  it('Tailscale still reuses: away from home, the second command is one request', async () => {
    remote.state.down = new Set([LAN]);
    expect(await run('ls')).toBe(0);
    expect(store.readSignIn(server.id)).toEqual({ token: remote.minted[0], origin: TS, via: 'tailnet', expiresAt: T0 + HOUR, self: OWN_TAILNET });
    remote.clear();
    t.out.length = 0;
    expect(await run('ls')).toBe(0);
    expect(remote.calls.map((c) => `${c.origin}${c.path}`)).toEqual([`${TS}/api/sessions`]);
    expect(t.out[0]).toBe('vps · online · Tailscale · 1 shared');
  });

  it('a public address still reuses', async () => {
    store.updateServer({ ...server, addresses: { lan: null, tailnet: null, public: '45.63.31.79' } });
    expect(await run('ls')).toBe(0);
    expect(store.readSignIn(server.id)).toEqual({ token: remote.minted[0], origin: PUBLIC, via: 'public', expiresAt: T0 + HOUR });
    remote.clear();
    t.out.length = 0;
    expect(await run('ls')).toBe(0);
    expect(remote.calls.map((c) => `${c.origin}${c.path}`)).toEqual([`${PUBLIC}/api/sessions`]);
    expect(t.out[0]).toBe('vps · online · public address · 1 shared');
  });

  it('coming home: a saved Tailscale sign-in that stops answering gives way to a home sign-in, and neither is kept', async () => {
    remote.state.down = new Set([LAN]); // away: signed in over Tailscale, and that one is saved
    expect(await run('ls')).toBe(0);
    const away = remote.minted[0];
    expect(store.readSignIn(server.id)?.via).toBe('tailnet');

    remote.state.down = new Set([TS]); // home, Tailscale off
    remote.clear();
    t.out.length = 0;
    expect(await run('ls')).toBe(0);
    expect(t.out[0]).toBe('vps · online · home LAN · 1 shared');
    expect(own(remote, TS)).toEqual(['/api/sessions']); // the saved one was tried, at its own address only
    expect(remote.calls.filter((c) => c.bearer === away).every((c) => c.origin === TS)).toBe(true);
    expect(own(remote, LAN)).toEqual([...SIGN_IN, '/api/sessions']);
    // The home sign-in is not kept, and the one that just went silent does not stay to be waited on again.
    expect(existsSync(file)).toBe(false);

    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.asked(TS)).toEqual([]);
    expect(own(remote, LAN)).toEqual([...SIGN_IN, '/api/sessions']);
  });

  it('the day’s address check runs at home as before', async () => {
    remote.state.paths = { tailnet: '100.99.1.2', port: 3333 };
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual([...SIGN_IN, '/api/sessions', '/api/mobile/paths']);
    expect(store.getServer('vps')?.addresses?.tailnet).toBe('100.99.1.2');
    expect(store.readAddressCheck(server.id)).toBe(T0);
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual([...SIGN_IN, '/api/sessions']);
  });
});
