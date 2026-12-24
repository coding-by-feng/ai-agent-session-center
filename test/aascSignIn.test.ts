/**
 * Part A: a paired sign-in is kept between `aasc` commands (keys/<id>.session, beside the device key).
 * Hermetic: a fake fetch, a store in a temp folder, a clock the test owns. Nothing here reaches a server.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'events';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'fs';
import { createServer, type Server } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { PassThrough } from 'stream';
import { main } from '../cli/client/index.js';
import { connect } from '../cli/client/connect.js';
import { _resetCleanupForTests } from '../cli/client/cleanup.js';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import type { ChildLike, SpawnLike } from '../cli/client/ssh.js';
import type { FetchLike } from '../electron/remote/remoteClient.js';
import {
  addPaired, fakeRemote, hang, reply, testCtx, LAN, OWN_TAILNET, PUBLIC, T0, TS, type Call, type FakeRemote, type TestCtx,
} from './helpers/aascRemote.js';

const HOUR = 3_600_000;
const mode = (p: string): number => statSync(p).mode & 0o777;
/** Calls other than the address check (part B moves that one around). */
const own = (remote: FakeRemote, origin?: string): string[] => remote.asked(origin).filter((p) => p !== '/api/mobile/paths');
const SIGN_IN = ['/api/mobile/challenge', '/api/mobile/session'];

describe('aasc store: the sign-in kept beside the device key', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let file: string;
  const signIn = { token: 't'.repeat(40), origin: TS, via: 'tailnet' as const, expiresAt: T0 + HOUR, self: OWN_TAILNET };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-store-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store);
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('is a 0600 file in the 0700 keys folder, next to the key, and reads back', () => {
    store.writeSignIn(server.id, signIn);
    expect(existsSync(join(dir, 'keys', `${server.id}.key`))).toBe(true);
    expect(mode(file)).toBe(0o600);
    expect(mode(join(dir, 'keys'))).toBe(0o700);
    expect(mode(dir)).toBe(0o700);
    expect(lstatSync(file).isFile()).toBe(true);
    expect(store.readSignIn(server.id)).toEqual(signIn);
    // Atomic: nothing half-written is left behind, and the token never reaches servers.json.
    expect(readdirSync(join(dir, 'keys')).filter((f) => f.includes('.tmp'))).toEqual([]);
    expect(readFileSync(join(dir, 'servers.json'), 'utf8')).not.toContain(signIn.token);
  });

  it('reads nothing when none is saved', () => {
    expect(store.readSignIn(server.id)).toBeNull();
  });

  it('is forgotten on request, and when the server is removed', () => {
    store.writeSignIn(server.id, signIn);
    store.forgetSignIn(server.id);
    expect(existsSync(file)).toBe(false);
    expect(store.readSignIn(server.id)).toBeNull();
    store.forgetSignIn(server.id); // forgetting twice is fine

    store.writeSignIn(server.id, signIn);
    expect(store.removeServer('vps')).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(join(dir, 'keys', `${server.id}.key`))).toBe(false);
  });

  it('forgetting it, or removing the server, also removes a half-written copy a killed command left', () => {
    const keys = join(dir, 'keys');
    const leftover = (name: string): string => {
      const path = join(keys, name);
      writeFileSync(path, JSON.stringify(signIn), { mode: 0o600 });
      return path;
    };
    const other = join(keys, `${'0'.repeat(32)}.session.99.cafebabe.tmp`);
    store.writeSignIn(server.id, signIn);
    const left = leftover(`${server.id}.session.4242.deadbeef.tmp`);
    writeFileSync(other, 'another server', { mode: 0o600 });
    store.forgetSignIn(server.id);
    expect(existsSync(left)).toBe(false);
    // Only this server's: another server's half-written file may belong to a command still running.
    expect(existsSync(other)).toBe(true);
    expect(existsSync(join(keys, `${server.id}.key`))).toBe(true);

    const again = leftover(`${server.id}.session.4243.deadbeef.tmp`);
    expect(store.removeServer('vps')).toBe(true);
    expect(existsSync(again)).toBe(false);
    expect(existsSync(other)).toBe(true);
  });

  it('ignores and removes a file other users can read', () => {
    store.writeSignIn(server.id, signIn);
    chmodSync(file, 0o644);
    expect(store.readSignIn(server.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('ignores and removes a symlink in its place, and leaves what it points at alone', () => {
    const planted = join(root, 'planted.session');
    writeFileSync(planted, JSON.stringify(signIn), { mode: 0o600 });
    symlinkSync(planted, file);
    expect(store.readSignIn(server.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(planted, 'utf8')).toBe(JSON.stringify(signIn));
  });

  it('never writes through a symlink: the link is replaced by a real file', () => {
    const elsewhere = join(root, 'elsewhere.txt');
    writeFileSync(elsewhere, 'untouched', { mode: 0o600 });
    symlinkSync(elsewhere, file);
    store.writeSignIn(server.id, signIn);
    expect(lstatSync(file).isSymbolicLink()).toBe(false);
    expect(readFileSync(elsewhere, 'utf8')).toBe('untouched');
    expect(store.readSignIn(server.id)).toEqual(signIn);
  });

  it.each<[string, string]>([
    ['is not JSON', '{"token": "abc'],
    ['is empty', ''],
    ['is another shape', JSON.stringify(['x'])],
    ['has no expiry', JSON.stringify({ token: signIn.token, origin: TS, via: 'tailnet' })],
    ['holds a token with characters no session token has', JSON.stringify({ ...signIn, token: `bad token\r\nX-Evil: 1${'x'.repeat(20)}` })],
    ['names a way in that does not exist', JSON.stringify({ ...signIn, via: 'carrier-pigeon' })],
    ['has an expiry that is not a number', JSON.stringify({ ...signIn, expiresAt: 'tomorrow' })],
  ])('ignores and removes a file that %s', (_name, contents) => {
    mkdirSync(join(dir, 'keys'), { recursive: true });
    writeFileSync(file, contents, { mode: 0o600 });
    expect(store.readSignIn(server.id)).toBeNull();
    expect(existsSync(file)).toBe(false);
  });

  it('refuses to save something that is not a sign-in', () => {
    expect(() => store.writeSignIn(server.id, { ...signIn, token: 'has spaces and\nnewlines' })).toThrow(expect.objectContaining({ name: 'ZodError' }));
    expect(existsSync(file)).toBe(false);
  });

  it('refuses an id that is not a server id (no path can be built from it)', () => {
    expect(() => store.readSignIn('../../etc/passwd')).toThrow('Invalid server id.');
    expect(() => store.writeSignIn('../x', signIn)).toThrow('Invalid server id.');
    expect(() => store.forgetSignIn('..')).toThrow('Invalid server id.');
  });

  it('is forgotten when the record’s addresses, port or device id change, and kept when they do not', () => {
    const changes: Partial<ServerRecord>[] = [
      { addresses: { lan: '192.168.1.21', tailnet: '100.101.102.103', public: null } },
      { addresses: { lan: '192.168.1.20', tailnet: '100.99.99.99', public: null } },
      { addresses: { lan: '192.168.1.20', tailnet: '100.101.102.103', public: '45.63.31.79' } },
      { port: 4444 },
      { deviceId: '2b4e28ba-2fa1-41d2-883f-0016d3cca427' },
    ];
    let current = server;
    for (const change of changes) {
      store.writeSignIn(server.id, signIn);
      current = { ...current, ...change };
      store.updateServer(current);
      expect(store.readSignIn(server.id), JSON.stringify(change)).toBeNull();
    }
    // A rewrite that changes none of them keeps the sign-in.
    store.writeSignIn(server.id, signIn);
    store.updateServer({ ...current });
    expect(store.readSignIn(server.id)).toEqual(signIn);
  });
});

describe('aasc: the sign-in is reused between commands', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let remote: FakeRemote;
  let t: TestCtx;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store);
    remote = fakeRemote();
    t = testCtx(store, remote.fetch);
    file = join(dir, 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  /** Give the server other addresses than Tailscale alone. Call before anything is saved for it. */
  const reach = (addresses: { lan?: string | null; tailnet?: string | null; public?: string | null }): void => {
    server = { ...server, addresses: { lan: null, tailnet: '100.101.102.103', public: null, ...addresses } };
    store.updateServer(server);
  };
  /** Sign in once with `ls`, then forget the calls: the next command starts with a sign-in saved. */
  const signedIn = async (): Promise<string> => {
    expect(await run('ls')).toBe(0);
    remote.clear();
    t.out.length = 0;
    t.err.length = 0;
    return remote.minted.at(-1)!;
  };

  it('the first command signs in and saves it; the next makes its own request and nothing else', async () => {
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    const first = t.out.join('\n');
    expect(first).toMatch(/^vps · online · Tailscale · 1 shared/);
    expect(store.readSignIn(server.id)).toEqual({ token: remote.minted[0], origin: TS, via: 'tailnet', expiresAt: T0 + HOUR, self: OWN_TAILNET });
    expect(mode(file)).toBe(0o600);

    remote.clear();
    t.out.length = 0;
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);
    expect(remote.calls[0]).toMatchObject({ origin: TS, bearer: remote.minted[0] });
    expect(remote.calls[0].headers).toMatchObject({ 'X-AASC-Role': 'cli', 'X-AASC-Client-Id': server.clientId });
    expect(remote.signIns()).toBe(1);
    expect(t.out.join('\n')).toBe(first);
  });

  it('send and queue reuse it too', async () => {
    await signedIn();
    expect(await run('send', 'shared one', 'hello')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions', '/api/sessions/s-1/prompt', '/api/sessions/s-1/prompt/:key']);
    remote.clear();
    expect(await run('queue', 'shared one', 'later')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions', '/api/sessions/s-1/queue/items']);
    expect(remote.signIns()).toBe(1);
  });

  it('counts the lifetime the server gave from before the sign-in was sent', async () => {
    remote.state.expiresIn = 1800;
    remote.state.intercept = (call) => {
      // A slow link: the answer lands five seconds after the question left.
      if (call.path === '/api/mobile/session') t.clock.now += 5_000;
      return undefined;
    };
    expect(await run('ls')).toBe(0);
    expect(store.readSignIn(server.id)?.expiresAt).toBe(T0 + 1_800_000);
  });

  it('uses it with a minute left, and signs in again with less', async () => {
    await signedIn();
    const saved = store.readSignIn(server.id)!;
    t.clock.now = saved.expiresAt - 60_000;
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);

    remote.clear();
    t.clock.now = saved.expiresAt - 59_999;
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.every((c) => c.bearer !== saved.token)).toBe(true);
    // The new sign-in replaced the old one.
    expect(store.readSignIn(server.id)).toMatchObject({ token: remote.minted[1], expiresAt: t.clock.now + HOUR });
  });

  it('does not use one for an address or port the server no longer has', async () => {
    await signedIn();
    const saved = store.readSignIn(server.id)!;
    const elsewhere: [string, 'tailnet' | 'public'][] = [
      ['http://100.99.99.99:3333', 'tailnet'], // a Tailscale address that is not this server's
      ['http://100.101.102.103:4444', 'tailnet'], // its address, another port
      [TS, 'public'], // its Tailscale address, filed as a public one
      ['http://evil.example:3333', 'tailnet'],
      [PUBLIC, 'public'], // a public address this record never had
    ];
    for (const [origin, via] of elsewhere) {
      // As found on disk: the saved file with only its address (and how it was reached) changed.
      writeFileSync(file, JSON.stringify({ ...saved, origin, via }), { mode: 0o600 });
      remote.clear();
      expect(await run('ls'), origin).toBe(0);
      expect(own(remote), origin).toEqual([...SIGN_IN, '/api/sessions']);
      // Never sent anywhere: not to the odd address, not to the real one.
      expect(remote.calls.some((c) => c.bearer === saved.token), origin).toBe(false);
      expect(remote.calls.every((c) => c.origin === TS), origin).toBe(true);
    }
  });

  it('does not trust an expiry further off than any sign-in lasts', async () => {
    await signedIn();
    const saved = store.readSignIn(server.id)!;
    store.writeSignIn(server.id, { ...saved, expiresAt: T0 + 25 * HOUR });
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === saved.token)).toBe(false);
  });

  it.each<[string, (file: string, root: string) => void]>([
    ['other users can read', (f) => chmodSync(f, 0o640)],
    ['is a symlink', (f, r) => {
      const planted = join(r, 'planted');
      writeFileSync(planted, readFileSync(f, 'utf8'), { mode: 0o600 });
      rmSync(f);
      symlinkSync(planted, f);
    }],
    ['was tampered into nonsense', (f) => writeFileSync(f, '{"token":', { mode: 0o600 })],
  ])('a saved file that %s is not used: the command signs in as before', async (_name, spoil) => {
    const old = await signedIn();
    spoil(file, root);
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.some((c) => c.bearer === old)).toBe(false);
    // The new sign-in took its place: a real 0600 file again.
    expect(lstatSync(file).isFile()).toBe(true);
    expect(mode(file)).toBe(0o600);
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
  });

  it('a 401 on a saved sign-in: forget it, sign in once, ask again once', async () => {
    const old = await signedIn();
    remote.restart(); // the server lost its sessions
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual(['/api/sessions', ...SIGN_IN, '/api/sessions']);
    expect(remote.calls[0].bearer).toBe(old);
    expect(remote.calls.at(-1)!.bearer).toBe(remote.minted[1]);
    expect(t.out.join('\n')).toMatch(/^vps · online · Tailscale · 1 shared/);
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
  });

  it('a second 401 is reported as before: one sign-in, one repeat, no loop, nothing kept', async () => {
    await signedIn();
    remote.restart();
    remote.state.intercept = (call) => (call.path === '/api/sessions' ? reply(401, { error: 'Unauthorized' }) : undefined);
    expect(await run('ls')).toBe(3);
    expect(own(remote)).toEqual(['/api/sessions', ...SIGN_IN, '/api/sessions']);
    expect(t.out.join('\n')).toContain('vps · offline: vps didn’t accept this computer’s sign-in.');
    expect(store.readSignIn(server.id)).toBeNull();
  });

  it('a 401 on a sign-in made in this command is reported as before, not retried', async () => {
    remote.state.intercept = (call) => (call.path === '/api/sessions' ? reply(401, { error: 'Unauthorized' }) : undefined);
    expect(await run('ls')).toBe(3);
    expect(own(remote)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(store.readSignIn(server.id)).toBeNull();
  });

  it('a 401 on a later write signs in once and repeats that write once', async () => {
    const old = await signedIn();
    let refused = 0;
    remote.state.intercept = (call) => {
      // The session ends between the list and the first write (say, a long wait at a prompt).
      if (call.path.endsWith('/prompt') && call.bearer === old) { refused++; return reply(401, { error: 'Unauthorized' }); }
      return undefined;
    };
    expect(await run('send', 'shared one', 'hello')).toBe(0);
    expect(refused).toBe(1);
    expect(own(remote)).toEqual([
      '/api/sessions', '/api/sessions/s-1/prompt', ...SIGN_IN, '/api/sessions/s-1/prompt', '/api/sessions/s-1/prompt/:key',
    ]);
    const writes = remote.calls.filter((c) => c.path.endsWith('/prompt'));
    expect(writes.map((c) => c.body)).toMatchObject([{ text: 'hello' }, { text: 'hello' }]);
    // The same key both times: the server types it once whatever it saw of the first.
    expect((writes[0].body as { key: string }).key).toBe((writes[1].body as { key: string }).key);
    expect(writes.map((c) => c.bearer)).toEqual([old, remote.minted[1]]);
    expect(t.out.join('\n')).toMatch(/sent/i);
  });

  it.each<['pending' | 'revoked' | 'unknown' | 'rate-limited', number, RegExp]>([
    ['pending', 3, /Press Allow on vps first\./],
    ['revoked', 3, /vps revoked this computer\./],
    ['unknown', 3, /vps doesn’t know this computer any more\./],
    ['rate-limited', 3, /vps: That computer refused too many attempts/],
  ])('a sign-in that ends %s forgets what was saved', async (state, code, message) => {
    await signedIn();
    remote.restart();
    remote.state.signIn = state;
    expect(await run('ls')).toBe(code);
    expect(t.out.join('\n')).toMatch(message);
    expect(existsSync(file)).toBe(false);

    // The same when the saved sign-in was never refused: a command that must sign in anyway.
    store.writeSignIn(server.id, { token: 'k'.repeat(40), origin: TS, via: 'tailnet', expiresAt: t.clock.now + HOUR, self: OWN_TAILNET });
    await expect(connect(server, t.deps({ reuse: false }))).rejects.toThrow(message);
    expect(existsSync(file)).toBe(false);
  });

  it('a server that cannot be reached leaves the saved sign-in alone', async () => {
    const old = await signedIn();
    remote.state.down = new Set([TS]);
    expect(await run('ls')).toBe(2);
    expect(t.out.join('\n')).toContain('vps · offline: Can’t reach vps on Tailscale.');
    expect(store.readSignIn(server.id)?.token).toBe(old);
    // Back on the network within the hour: one request again.
    remote.state.down = new Set();
    remote.clear();
    t.out.length = 0;
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);
  });

  it('aasc remove forgets it', async () => {
    await signedIn();
    expect(existsSync(file)).toBe(true);
    expect(await run('remove', 'vps')).toBe(0);
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(dir, 'keys'))).toEqual([]);
  });

  it('a saved address that gives no answer: the usual sign-in takes over, at the next address', async () => {
    reach({ public: '45.63.31.79' });
    const old = await signedIn(); // saved over Tailscale
    remote.state.down = new Set([TS]); // Tailscale is off now
    expect(await run('ls')).toBe(0);
    expect(own(remote, TS)).toEqual(['/api/sessions', '/api/mobile/challenge']);
    expect(own(remote, PUBLIC)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(t.out.join('\n')).toMatch(/^vps · online · public address · 1 shared/);
    // The Tailscale sign-in never left for the other address.
    expect(remote.calls.filter((c) => c.bearer === old).every((c) => c.origin === TS)).toBe(true);
    expect(store.readSignIn(server.id)).toMatchObject({ token: remote.minted[1], origin: PUBLIC, via: 'public' });

    // From here on: one request, straight to the address that answers, no wait on the silent one.
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.calls.map((c) => `${c.origin}${c.path}`)).toEqual([`${PUBLIC}/api/sessions`]);
  });

  it('a saved address that does not begin to answer in the time a sign-in gives an address is given up on', async () => {
    reach({ public: '45.63.31.79' });
    await signedIn();
    vi.useFakeTimers();
    remote.state.intercept = (call, init) => (call.origin === TS ? hang(init) : undefined);
    let code: number | null = null;
    void run('ls').then((c) => { code = c; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(own(remote)).toEqual(['/api/sessions']); // still waiting on the saved address
    await vi.advanceTimersByTimeAsync(1); // 3 s: the budget of one address
    expect(own(remote, TS)).toEqual(['/api/sessions', '/api/mobile/challenge']); // given up on: the usual sign-in starts
    // The sign-in gives that address its own 3 s, then moves on to the next.
    for (let i = 0; i < 10 && code === null; i++) await vi.advanceTimersByTimeAsync(1_000);
    expect(code).toBe(0);
    expect(own(remote, PUBLIC)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(t.out.join('\n')).toMatch(/^vps · online · public address/);
  });

  it.each<[string, () => ReturnType<typeof reply>]>([
    ['another box’s web page', () => reply(200, '<html>router login</html>')],
    ['a 404 from something that is not AASC', () => reply(404, '<html>not found</html>')],
    ['a list instead of AASC’s record', () => reply(200, ['a', 'b'])],
  ])('a saved address that answers with %s is not believed: the usual sign-in takes over', async (_name, odd) => {
    reach({ public: '45.63.31.79' });
    const old = await signedIn();
    // Some other box answers at the saved address now; the server answers at its public one.
    remote.state.intercept = (call) => (call.origin === TS ? odd() : undefined);
    expect(await run('ls')).toBe(0);
    expect(own(remote, TS)).toEqual(['/api/sessions', '/api/mobile/challenge']);
    expect(own(remote, PUBLIC)).toEqual([...SIGN_IN, '/api/sessions']);
    expect(remote.calls.filter((c) => c.bearer === old).every((c) => c.origin === TS)).toBe(true);
    expect(t.out.join('\n')).toMatch(/^vps · online · public address · 1 shared/);
  });

  it('a first answer that is a refusal other than 401 is not taken as the list: sign in once and ask again', async () => {
    const old = await signedIn();
    remote.state.intercept = (call) => (call.bearer === old ? reply(403, { error: 'Forbidden' }) : undefined);
    expect(await run('ls')).toBe(0);
    expect(own(remote)).toEqual(['/api/sessions', ...SIGN_IN, '/api/sessions']);
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
  });

  it('a server whose password was removed says so, as it did before', async () => {
    await signedIn();
    remote.state.intercept = () => reply(403, { error: 'Set a password', code: 'REMOTE_PASSWORD_REQUIRED' });
    expect(await run('ls')).toBe(3);
    expect(t.out.join('\n')).toContain('vps · offline: vps: That computer has no dashboard password, so it accepts no remote devices. Set one there first.');
    expect(existsSync(file)).toBe(false);
  });

  it('an answer that is cut off after it began is the lost connection it was before, not a new sign-in', async () => {
    await signedIn();
    remote.state.intercept = (call) => (call.path === '/api/sessions'
      ? { status: 200, text: async () => { throw new Error('socket hang up'); } }
      : undefined);
    expect(await run('ls')).toBe(2);
    expect(own(remote)).toEqual(['/api/sessions']);
    expect(t.out.join('\n')).toContain('vps · offline: Lost the connection to vps.');
  });

  it('never repeats a write that got no answer: it may have landed', async () => {
    await signedIn();
    remote.state.intercept = (call) => (call.method === 'POST' && call.path.endsWith('/write') ? 'network-error' : undefined);
    const conn = await connect(server, t.deps());
    remote.clear();
    await expect(conn.request('POST', '/api/terminals/term-1/write', { data: 'rm -rf build' })).rejects.toThrow('Lost the connection to vps.');
    expect(remote.asked()).toEqual(['/api/terminals/term-1/write']);
    expect(remote.signIns()).toBe(1);
  });

  it('the fall-back sign-in is tried once per connection, even when it failed', async () => {
    reach({ public: '45.63.31.79' });
    await signedIn();
    const conn = await connect(server, t.deps());
    // The server refuses the saved sign-in, and then stops answering the sign-in itself.
    remote.state.intercept = (call) => {
      if (call.path === '/api/sessions') return reply(401, { error: 'Unauthorized' });
      return call.path === '/api/mobile/challenge' ? 'network-error' : undefined;
    };
    await expect(conn.request('GET', '/api/sessions')).rejects.toThrow('Can’t reach vps on Tailscale or its public address.');
    const tries = (): number => remote.asked().filter((p) => p === '/api/mobile/challenge').length;
    expect(tries()).toBe(2); // one walk: Tailscale, then the public address
    await expect(conn.request('GET', '/api/sessions')).rejects.toThrow('Can’t reach vps on Tailscale or its public address.');
    await expect(conn.retry('refused')).rejects.toThrow('Can’t reach vps on Tailscale or its public address.');
    expect(tries()).toBe(2); // no second walk
  });

  it('two calls out at once on a refused saved sign-in share one new sign-in, and a late 401 does not undo it', async () => {
    const old = await signedIn();
    const conn = await connect(server, t.deps());
    remote.restart();
    // The first call's refusal is held back until the second has been refused, signed in again and answered.
    let releaseFirst!: () => void;
    const held = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let seen = 0;
    remote.state.intercept = async (call) => {
      if (call.path === '/api/sessions' && call.bearer === old && ++seen === 1) await held;
      return undefined;
    };
    const first = conn.request('GET', '/api/sessions');
    const second = conn.request('GET', '/api/sessions');
    expect((await second).status).toBe(200);
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
    releaseFirst();
    expect((await first).status).toBe(200); // its late 401 is answered by a repeat on the fresh sign-in
    expect(remote.signIns()).toBe(2); // one new sign-in for both
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]); // and it is still the one saved
  });

  it('reuse: false signs in from scratch even with a sign-in saved (aasc open names the address that answers now)', async () => {
    const old = await signedIn();
    const conn = await connect(server, t.deps({ reuse: false }));
    expect(own(remote)).toEqual(SIGN_IN);
    expect(conn.auth.bearer).toBe(remote.minted[1]);
    expect(conn.auth.bearer).not.toBe(old);
    expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);
  });

  it('a sign-in that cannot be saved does not fail the command', async () => {
    mkdirSync(join(file, 'in-the-way'), { recursive: true }); // a folder where the file goes
    expect(await run('ls')).toBe(0);
    expect(t.out.join('\n')).toMatch(/^vps · online/);
    expect(await run('ls')).toBe(0);
    expect(remote.signIns()).toBe(2);
  });

  describe('a socket the server refuses (attach, watch)', () => {
    it('on a saved sign-in: retry forgets it, signs in once and says to try again; a second refusal does not', async () => {
      const old = await signedIn();
      const conn = await connect(server, t.deps());
      expect(conn.auth.bearer).toBe(old);
      expect(remote.calls).toEqual([]); // no round trip to connect
      remote.restart();
      expect(await conn.retry('refused')).toBe(true);
      expect(own(remote)).toEqual(SIGN_IN);
      expect(conn.auth).toMatchObject({ origin: TS, bearer: remote.minted[1] });
      expect(conn.via).toBe('tailnet');
      expect(store.readSignIn(server.id)?.token).toBe(remote.minted[1]);

      remote.clear();
      expect(await conn.retry('refused')).toBe(false);
      expect(remote.calls).toEqual([]);
      // Refused though fresh: not kept for the next command either.
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('on a sign-in made in this command: no retry', async () => {
      const conn = await connect(server, t.deps());
      remote.clear();
      expect(await conn.retry('refused')).toBe(false);
      expect(remote.calls).toEqual([]);
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('a socket that never opened on an untried saved sign-in: sign in the usual way, once, and keep going', async () => {
      reach({ public: '45.63.31.79' });
      const old = await signedIn();
      const conn = await connect(server, t.deps());
      remote.state.down = new Set([TS]);
      expect(await conn.retry('no-answer')).toBe(true);
      expect(conn.auth).toMatchObject({ origin: PUBLIC, bearer: remote.minted[1] });
      expect(conn.via).toBe('public');
      expect(conn.auth.bearer).not.toBe(old);
      expect(await conn.retry('no-answer')).toBe(false);
    });

    it('a socket that never opened after the saved sign-in already worked is just a lost connection', async () => {
      await signedIn();
      const conn = await connect(server, t.deps());
      expect((await conn.request('GET', '/api/sessions')).status).toBe(200);
      remote.clear();
      expect(await conn.retry('no-answer')).toBe(false);
      expect(remote.calls).toEqual([]);
      expect(store.readSignIn(server.id)).not.toBeNull();
    });

    it('a sign-in that fails during the retry is reported like any failed sign-in', async () => {
      await signedIn();
      const conn = await connect(server, t.deps());
      remote.restart();
      remote.state.signIn = 'revoked';
      await expect(conn.retry('refused')).rejects.toThrow('vps revoked this computer.');
      expect(existsSync(file)).toBe(false);
    });
  });

  describe('what never happens to the session token', () => {
    const everywhere = (calls: Call[]): string => JSON.stringify(calls.map((c) => ({ url: c.url, body: c.body })));

    it('it is never printed, and never in a URL, a request body, argv or the environment', async () => {
      await run('ls');
      await run('ls', '--json');
      await run('servers');
      await run('servers', '--json');
      await run('send', 'shared one', 'hello');
      await run('queue', 'shared one', 'later');
      // The failures too: a refused sign-in, a spoiled file, an unreachable server.
      remote.restart();
      remote.state.intercept = (call) => (call.path === '/api/sessions' ? reply(401, { error: 'Unauthorized' }) : undefined);
      await run('ls');
      remote.state.intercept = undefined;
      await run('ls');
      writeFileSync(file, `${readFileSync(file, 'utf8')}garbage`, { mode: 0o600 });
      await run('ls');
      remote.state.down = new Set([TS]);
      await run('ls');

      expect(remote.minted.length).toBeGreaterThanOrEqual(3);
      const printed = [...t.out, ...t.err].join('\n');
      for (const token of remote.minted) {
        expect(printed).not.toContain(token);
        expect(everywhere(remote.calls)).not.toContain(token);
        expect(JSON.stringify(process.argv)).not.toContain(token);
        expect(JSON.stringify(process.env)).not.toContain(token);
      }
      // Where it does travel: the Authorization header, and only there.
      const carried = remote.calls.filter((c) => c.bearer !== null);
      expect(carried.length).toBeGreaterThan(5);
      for (const c of carried) {
        const others = Object.entries(c.headers).filter(([name]) => name !== 'Authorization').map(([, v]) => v).join('\n');
        expect(others).not.toContain(c.bearer!);
      }
    });

    it('a saved token is only ever sent to the exact address it was saved for', async () => {
      reach({ lan: '192.168.1.20' });
      // Signed in over Tailscale, because the home address was down at the time.
      remote.state.down = new Set([LAN]);
      const saved = await signedIn();
      expect(store.readSignIn(server.id)).toMatchObject({ origin: TS, via: 'tailnet' });
      // The home address answers again. The saved sign-in still goes to Tailscale, and only there.
      remote.state.down = new Set();
      expect(await run('ls')).toBe(0);
      expect(await run('send', 'shared one', 'hello')).toBe(0);
      expect(await run('queue', 'shared one', 'later')).toBe(0);
      const sent = remote.calls.filter((c) => c.bearer === saved);
      expect(sent.length).toBe(6);
      expect(sent.every((c) => c.origin === TS)).toBe(true);
      expect(remote.asked(LAN)).toEqual([]);
      expect(t.out.join('\n')).toMatch(/^vps · online · Tailscale · 1 shared/);

      // Tailscale stops answering: the usual sign-in runs, and the old token still goes nowhere else.
      remote.clear();
      remote.state.down = new Set([TS]);
      expect(await run('ls')).toBe(0);
      expect(remote.calls.filter((c) => c.bearer === saved).every((c) => c.origin === TS)).toBe(true);
      expect(remote.calls.filter((c) => c.origin === LAN && c.bearer !== null).every((c) => c.bearer === remote.minted[1])).toBe(true);
      // That sign-in was made at home: it is not kept, and the silent one is gone too.
      expect(store.readSignIn(server.id)).toBeNull();
    });

    it('a tampered address is never contacted at all', async () => {
      const saved = await signedIn();
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      writeFileSync(file, JSON.stringify({ ...raw, origin: 'http://203.0.113.9:3333', via: 'public' }), { mode: 0o600 });
      expect(await run('ls')).toBe(0);
      expect(remote.calls.every((c) => c.origin === TS)).toBe(true);
      expect(remote.calls.some((c) => c.bearer === saved)).toBe(false);
    });
  });
});

/** A pretend ssh child: never a real process. */
class FakeChild extends EventEmitter implements ChildLike {
  stdout = new PassThrough();
  stderr = new PassThrough();
  exitCode: number | null = null;
  kill = vi.fn(() => true);
  finish(code: number, out = ''): void {
    if (out) this.stdout.write(out);
    this.stdout.end();
    this.stderr.end();
    this.exitCode = code;
    setImmediate(() => this.emit('close', code, null));
  }
}

describe('aasc --ssh: the owner token, as before', () => {
  let root: string;
  let dir: string;
  let store: Store;
  const listeners: Server[] = [];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-ssh-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
  });
  afterEach(async () => {
    await Promise.all(listeners.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
    _resetCleanupForTests();
    rmSync(root, { recursive: true, force: true });
  });

  it('saves no sign-in, reads none, sends the owner token, and reports a 401 without signing in', async () => {
    const OWNER = 'ab'.repeat(32);
    const server = store.addServer({ name: 'box', mode: 'ssh', sshTarget: 'me@box.example', port: 3333 });
    // Even a sign-in file planted for this server is not read.
    mkdirSync(join(dir, 'keys'), { mode: 0o700 });
    const planted = join(dir, 'keys', `${server.id}.session`);
    writeFileSync(planted, JSON.stringify({ token: 'p'.repeat(40), origin: TS, via: 'tailnet', expiresAt: T0 + HOUR, self: OWN_TAILNET }), { mode: 0o600 });

    const spawned: string[][] = [];
    const spawn: SpawnLike = (_cmd, args) => {
      spawned.push([...args]);
      const child = new FakeChild();
      if (args.includes('-N')) {
        // The tunnel: something listens where ssh would, so the forward looks up.
        const sock = args[args.indexOf('-L') + 1].split(':')[0];
        const srv = createServer((s) => s.destroy());
        srv.listen(sock);
        listeners.push(srv);
      } else {
        setImmediate(() => child.finish(0, `${OWNER}\n`));
      }
      return child;
    };
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetch: FetchLike = async (url, init) => {
      calls.push({ url, headers: init.headers });
      return reply(401, { error: 'Unauthorized' });
    };

    const interfaces = vi.fn(() => ({}));
    const conn = await connect(server, { store, spawn, fetch, now: () => T0, networkInterfaces: interfaces });
    try {
      expect(conn.via).toBe('ssh');
      expect(conn.auth.bearer).toBe(OWNER);
      const a = await conn.request('GET', '/api/sessions');
      expect(a.status).toBe(401);
      expect(calls).toHaveLength(1);
      expect(calls[0].headers.Authorization).toBe(`Bearer ${OWNER}`);
      expect(calls.some((c) => c.url.includes('/api/mobile/'))).toBe(false);
      expect(await conn.retry('refused')).toBe(false);
      expect(await conn.retry('no-answer')).toBe(false);
      conn.checkAddress(); // part B: no address check over SSH either
      expect(calls).toHaveLength(1);
      // The planted file is exactly as it was: not read, not removed, not replaced.
      expect(readdirSync(join(dir, 'keys'))).toEqual([`${server.id}.session`]);
      expect(JSON.parse(readFileSync(planted, 'utf8'))).toMatchObject({ token: 'p'.repeat(40) });
      expect(spawned).toHaveLength(2);
      // Nor is this computer's own address of any interest over SSH.
      expect(interfaces).not.toHaveBeenCalled();
    } finally {
      conn.close();
    }
  });
});
