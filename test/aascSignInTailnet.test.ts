/**
 * A saved Tailscale sign-in is tied to this computer's own Tailscale address.
 *
 * A 100.64.0.0/10 address is only the server's while this computer is on the tailnet. With
 * Tailscale off, the same address is ordinary carrier-NAT space reached through the default
 * route, and whatever accepts a connection on that port would be handed a live bearer token.
 * So a Tailscale sign-in is kept only while this computer holds a tailnet address (recorded in
 * the file as `self`), and used only while an interface still holds exactly that address.
 * Hermetic: a fake fetch, a store in a temp folder, a clock and network interfaces the test owns.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { main } from '../cli/client/index.js';
import { connect } from '../cli/client/connect.js';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import {
  addPaired, fakeRemote, interfacesWith, testCtx, OWN_TAILNET, PUBLIC, T0, TS, type FakeRemote, type TestCtx,
} from './helpers/aascRemote.js';

const HOUR = 3_600_000;
const SIGN_IN = ['/api/mobile/challenge', '/api/mobile/session'];
const own = (remote: FakeRemote, origin?: string): string[] => remote.asked(origin).filter((p) => p !== '/api/mobile/paths');

describe('aasc store: a saved Tailscale sign-in names this computer’s own address', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let file: string;
  const base = { token: 't'.repeat(40), expiresAt: T0 + HOUR };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-self-store-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store);
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const plant = (signIn: Record<string, unknown>): void => {
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(file, JSON.stringify(signIn), { mode: 0o600 });
  };

  it('keeps `self` with a Tailscale sign-in and reads it back', () => {
    const signIn = { ...base, origin: TS, via: 'tailnet' as const, self: OWN_TAILNET };
    store.writeSignIn(server.id, signIn);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(signIn);
    expect(store.readSignIn(server.id)).toEqual(signIn);
  });

  it.each<[string, unknown]>([
    ['is missing', undefined],
    ['is empty', ''],
    ['is a home-network address', '192.168.1.7'],
    ['is a public address', '45.63.31.79'],
    ['is just outside Tailscale’s range', '100.128.0.1'],
    ['is written with a leading zero', '100.064.0.7'],
    ['is a name, not an address', 'my-laptop.tailnet.ts.net'],
    ['is not text', 1684275207],
  ])('refuses to write a Tailscale sign-in whose `self` %s, and removes a file like that unread', (_name, self) => {
    const signIn = { ...base, origin: TS, via: 'tailnet', ...(self === undefined ? {} : { self }) };
    expect(() => store.writeSignIn(server.id, signIn as never)).toThrow(expect.objectContaining({ name: 'ZodError' }));
    expect(existsSync(file)).toBe(false);
    plant(signIn);
    expect(store.readSignIn(server.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('public and hosted sign-ins are as before: no `self` asked for, none kept', () => {
    for (const [origin, via] of [[PUBLIC, 'public'], ['https://order-abc.xclaude.dev', 'https']] as const) {
      store.writeSignIn(server.id, { ...base, origin, via });
      expect(store.readSignIn(server.id)).toEqual({ ...base, origin, via });
      expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('self');
      // One that carries a `self` anyway is read without it.
      plant({ ...base, origin, via, self: OWN_TAILNET });
      expect(store.readSignIn(server.id)).toEqual({ ...base, origin, via });
    }
  });
});

describe('aasc: a saved Tailscale sign-in is tied to this computer’s own Tailscale address', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let remote: FakeRemote;
  let t: TestCtx;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-self-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store); // reached over Tailscale alone
    remote = fakeRemote();
    t = testCtx(store, remote.fetch); // this computer holds OWN_TAILNET
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  const plant = (signIn: Record<string, unknown>): void => {
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(file, JSON.stringify(signIn), { mode: 0o600 });
  };
  /** One `ls` that signs in; returns the token it was given. */
  const signedIn = async (): Promise<string> => {
    expect(await run('ls')).toBe(0);
    remote.clear();
    t.out.length = 0;
    return remote.minted.at(-1)!;
  };

  it('own address present: the sign-in is saved with it, and the next command reuses it', async () => {
    const token = await signedIn();
    expect(store.readSignIn(server.id)).toEqual({ token, origin: TS, via: 'tailnet', expiresAt: T0 + HOUR, self: OWN_TAILNET });
    expect(await run('ls')).toBe(0);
    expect(remote.calls.map((c) => `${c.origin}${c.path}`)).toEqual([`${TS}/api/sessions`]);
    expect(remote.calls[0].bearer).toBe(token);
    expect(remote.signIns()).toBe(1);
  });

  it('own address gone (Tailscale off): the token is not sent, the file is dropped, and the command signs in as before', async () => {
    const token = await signedIn();
    t.net.tailnet = [];
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === token)).toBe(false);
    // Nothing is saved for the new sign-in either: this computer still holds no tailnet address.
    expect(existsSync(file)).toBe(false);
    expect(remote.signIns()).toBe(2);
  });

  it('own address gone and nothing answers: the token still goes nowhere', async () => {
    const token = await signedIn();
    t.net.tailnet = [];
    remote.state.down = new Set([TS]);
    expect(await run('ls')).toBe(2);
    expect(t.out.join('\n')).toContain('vps · offline: Can’t reach vps on Tailscale.');
    expect(remote.calls.some((c) => c.bearer === token)).toBe(false);
    expect(remote.asked()).toEqual(['/api/mobile/challenge']); // a challenge is all that went there
    expect(existsSync(file)).toBe(false);
  });

  it('own address changed: the saved sign-in is dropped, and the new one is tied to the new address', async () => {
    const token = await signedIn();
    t.net.tailnet = ['100.64.0.9'];
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === token)).toBe(false);
    expect(store.readSignIn(server.id)).toMatchObject({ token: remote.minted[1], self: '100.64.0.9' });
    // Back on the old address, the one tied to the new address is not used either.
    t.net.tailnet = [OWN_TAILNET];
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.calls.some((c) => c.bearer === remote.minted[1])).toBe(false);
    expect(remote.signIns()).toBe(3);
  });

  it('exactly that address, on any interface: another tailnet address beside it does not matter', async () => {
    const token = await signedIn();
    t.net.tailnet = ['100.90.1.1', OWN_TAILNET];
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);
    expect(remote.calls[0].bearer).toBe(token);
  });

  it('no tailnet address of its own at sign-in: nothing is saved, and every command signs in', async () => {
    t.net.tailnet = [];
    for (const n of [1, 2]) {
      remote.clear();
      expect(await run('ls'), `command ${n}`).toBe(0);
      expect(own(remote), `command ${n}`).toEqual([...SIGN_IN, '/api/sessions']);
      expect(existsSync(file), `command ${n}`).toBe(false);
    }
    // The sign-in still serves its own command whole.
    remote.clear();
    expect(await run('send', 'shared one', 'hello')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions', '/api/terminals/term-1/write', '/api/terminals/term-1/write']);
    expect(existsSync(file)).toBe(false);
  });

  it('interfaces that cannot be read count as no address: nothing saved, nothing reused', async () => {
    const token = await signedIn();
    const broken = (): never => { throw new Error('uv_interface_addresses failed'); };
    const failing = testCtx(store, remote.fetch, { networkInterfaces: broken });
    expect(await main(['ls'], failing.make)).toBe(0);
    expect(remote.calls.some((c) => c.bearer === token)).toBe(false);
    expect(existsSync(file)).toBe(false);
  });

  it.each<[string, Record<string, unknown>]>([
    ['no `self`', {}],
    ['a `self` that is not a tailnet address', { self: '192.168.1.7' }],
    ['a `self` this computer does not hold', { self: '100.64.0.99' }],
  ])('a planted Tailscale file with %s is removed and its token is sent nowhere', async (_name, extra) => {
    const live = await signedIn(); // a token the server would accept
    plant({ token: live, origin: TS, via: 'tailnet', expiresAt: T0 + HOUR, ...extra });
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === live)).toBe(false);
    // What is there now is the new sign-in, tied to the address this computer does hold.
    expect(store.readSignIn(server.id)).toMatchObject({ token: remote.minted[1], self: OWN_TAILNET });
  });

  it('connect() itself never hands back a Tailscale sign-in whose address this computer no longer holds', async () => {
    const token = await signedIn();
    const conn = await connect(server, t.deps({ networkInterfaces: () => interfacesWith([]) }));
    expect(conn.auth.bearer).not.toBe(token);
    expect(conn.auth.bearer).toBe(remote.minted[1]);
    expect(own(remote)).toEqual(SIGN_IN);
    expect(existsSync(file)).toBe(false);
  });

  it('a public sign-in is unaffected: saved and reused with no tailnet address at all, and carries no `self`', async () => {
    store.updateServer({ ...server, addresses: { lan: null, tailnet: null, public: '45.63.31.79' } });
    t.net.tailnet = [];
    const token = await signedIn();
    expect(store.readSignIn(server.id)).toEqual({ token, origin: PUBLIC, via: 'public', expiresAt: T0 + HOUR });
    expect(JSON.parse(readFileSync(file, 'utf8'))).not.toHaveProperty('self');
    expect(await run('ls')).toBe(0);
    expect(remote.calls.map((c) => `${c.origin}${c.path}`)).toEqual([`${PUBLIC}/api/sessions`]);
    // Gaining or losing a tailnet address changes nothing for it.
    t.net.tailnet = [OWN_TAILNET];
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);
    expect(remote.signIns()).toBe(1);
  });

  it('a Tailscale sign-in that cannot be kept still clears a saved one that just went silent', async () => {
    store.updateServer({ ...server, addresses: { lan: null, tailnet: '100.101.102.103', public: '45.63.31.79' } });
    remote.state.down = new Set([TS]);
    const viaPublic = await signedIn(); // Tailscale was down: the public sign-in is the one saved
    expect(store.readSignIn(server.id)?.via).toBe('public');

    // The public address stops answering; the server's Tailscale address is reached some other way,
    // with no tailnet address on this computer.
    remote.state.down = new Set([PUBLIC]);
    t.net.tailnet = [];
    expect(await run('ls')).toBe(0);
    expect(own(remote, PUBLIC)).toEqual(['/api/sessions']);
    expect(remote.calls.filter((c) => c.bearer === viaPublic).every((c) => c.origin === PUBLIC)).toBe(true);
    expect(own(remote, TS)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(existsSync(file)).toBe(false);

    // So the next command does not wait on the silent address again.
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.asked(PUBLIC)).toEqual([]);
  });

  it('Tailscale off, public still there: the Tailscale sign-in is dropped unsent and the public one takes over', async () => {
    store.updateServer({ ...server, addresses: { lan: null, tailnet: '100.101.102.103', public: '45.63.31.79' } });
    const token = await signedIn();
    expect(store.readSignIn(server.id)?.via).toBe('tailnet');
    t.net.tailnet = [];
    remote.state.down = new Set([TS]);
    expect(await run('ls')).toBe(0);
    expect(remote.calls.some((c) => c.bearer === token)).toBe(false);
    expect(own(remote, TS)).toEqual(['/api/mobile/challenge']);
    expect(store.readSignIn(server.id)).toEqual({ token: remote.minted[1], origin: PUBLIC, via: 'public', expiresAt: T0 + HOUR });
  });
});
