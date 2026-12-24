/**
 * Part B: the address check (POST /api/mobile/paths, which keeps a server's Tailscale address
 * current) never delays a command. It starts beside the command's own request, runs at most once
 * a day per server, and a finished command waits for it no longer than the check's own timeout.
 * Hermetic: a fake fetch, a store in a temp folder, a clock the test owns.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { main } from '../cli/client/index.js';
import { backgroundDone, connect } from '../cli/client/connect.js';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import { deviceProof, PATHS_PROOF_PREFIX } from '../electron/remote/remoteClient.js';
import {
  addPaired, fakeRemote, hang, reply, testCtx, DEVICE_TOKEN, T0, TS, type FakeRemote, type Reply, type TestCtx,
} from './helpers/aascRemote.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const PATHS = '/api/mobile/paths';
const SIGN_IN = ['/api/mobile/challenge', '/api/mobile/session'];

describe('aasc store: when a server was last asked for its address', () => {
  let root: string;
  let dir: string;
  let store: Store;
  let server: ServerRecord;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-check-store-'));
    dir = join(root, 'aasc');
    store = createStore(dir);
    server = addPaired(store);
    file = join(dir, 'keys', `${server.id}.checked`);
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('is kept beside the server’s key, 0600, and reads back', () => {
    expect(store.readAddressCheck(server.id)).toBeNull();
    store.writeAddressCheck(server.id, T0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(store.readAddressCheck(server.id)).toBe(T0);
    store.writeAddressCheck(server.id, T0 + DAY);
    expect(store.readAddressCheck(server.id)).toBe(T0 + DAY);
    expect(readdirSync(join(dir, 'keys')).filter((f) => f.includes('.tmp'))).toEqual([]);
  });

  it('leaves servers.json alone', () => {
    const before = statSync(join(dir, 'servers.json')).mtimeMs;
    const record = store.getServer('vps');
    store.writeAddressCheck(server.id, T0);
    expect(statSync(join(dir, 'servers.json')).mtimeMs).toBe(before);
    expect(store.getServer('vps')).toEqual(record);
  });

  it.each<[string, (file: string, root: string) => void]>([
    ['is not a time', (f) => writeFileSync(f, 'yesterday', { mode: 0o600 })],
    ['is a symlink', (f, r) => {
      const planted = join(r, 'planted');
      writeFileSync(planted, String(T0), { mode: 0o600 });
      symlinkSync(planted, f);
    }],
    ['other users can write', (f) => writeFileSync(f, String(T0), { mode: 0o666 })],
  ])('reads a file that %s as never checked', (_name, spoil) => {
    spoil(file, root);
    expect(store.readAddressCheck(server.id)).toBeNull();
  });

  it('goes when the server is removed', () => {
    store.writeAddressCheck(server.id, T0);
    store.removeServer('vps');
    expect(existsSync(file)).toBe(false);
    expect(readdirSync(join(dir, 'keys'))).toEqual([]);
  });
});

describe('aasc: the address check does not hold a command up', () => {
  let root: string;
  let store: Store;
  let server: ServerRecord;
  let remote: FakeRemote;
  let t: TestCtx;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-check-'));
    store = createStore(join(root, 'aasc'));
    server = addPaired(store);
    remote = fakeRemote({ paths: { tailnet: '100.101.102.103', port: 3333 } });
    t = testCtx(store, remote.fetch);
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  const checks = (): number => remote.asked().filter((p) => p === PATHS).length;
  /** Let promise chains run under fake timers, without moving the clock. */
  const settle = async (): Promise<void> => { for (let i = 0; i < 25; i++) await vi.advanceTimersByTimeAsync(0); };

  it('the command’s own request leaves first, and its output does not wait for the check', async () => {
    let release!: () => void;
    const held = new Promise<Reply | undefined>((resolve) => { release = () => resolve(undefined); });
    remote.state.intercept = (call) => (call.path === PATHS ? held : undefined);
    let code: number | null = null;
    const done = run('ls').then((c) => { code = c; });
    try {
      await vi.waitFor(() => expect(t.out.join('\n')).toMatch(/^vps · online · Tailscale · 1 shared/), { timeout: 5_000 });
      // Printed while the check is still out, and the check was asked after the session list.
      expect(remote.asked()).toEqual([...SIGN_IN, '/api/sessions', PATHS]);
      expect(code).toBeNull();
    } finally {
      // Pass or fail, the command is seen to its end before the temp folder goes.
      release();
      await done;
    }
    expect(code).toBe(0);
    // It was waited for, so its answer was not lost: the check is on record.
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('with a saved sign-in too: one request of its own, the check beside it, never before', async () => {
    expect(await run('ls')).toBe(0);
    remote.clear();
    t.clock.now = T0 + 30 * 60_000;
    rmSync(join(root, 'aasc', 'keys', `${server.id}.checked`)); // due again
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions', PATHS]);
    expect(remote.calls[1].bearer).toBe(remote.minted[0]);
    expect(remote.calls.every((c) => c.origin === TS)).toBe(true);
  });

  it('runs at most once in 24 hours per server, whatever the answer was', async () => {
    expect(await run('ls')).toBe(0);
    expect(checks()).toBe(1);
    expect(store.readAddressCheck(server.id)).toBe(T0);
    for (const later of [1_000, 30 * 60_000, 2 * HOUR, DAY - 1]) {
      t.clock.now = T0 + later;
      expect(await run('ls')).toBe(0);
      expect(checks(), `after ${later} ms`).toBe(1);
    }
    t.clock.now = T0 + DAY;
    expect(await run('ls')).toBe(0);
    expect(checks()).toBe(2);
    expect(store.readAddressCheck(server.id)).toBe(T0 + DAY);
  });

  it.each<[string, (remote: FakeRemote) => void]>([
    ['an older server without the route (404)', (r) => { r.state.paths = 'missing'; }],
    ['a refusal', (r) => { r.state.intercept = (call) => (call.path === PATHS ? reply(500, { error: 'no' }) : undefined); }],
    ['no answer at all', (r) => { r.state.intercept = (call) => (call.path === PATHS ? 'network-error' : undefined); }],
  ])('a check that got %s still counts as the day’s check', async (_name, arrange) => {
    arrange(remote);
    expect(await run('ls')).toBe(0);
    t.clock.now = T0 + HOUR + 1;
    expect(await run('ls')).toBe(0);
    expect(checks()).toBe(1);
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('each server has its own day', async () => {
    addPaired(store, 'mac', { tailnet: '100.101.102.104' });
    expect(await run('ls')).toBe(0);
    expect(checks()).toBe(2);
    expect(new Set(remote.calls.filter((c) => c.path === PATHS).map((c) => c.origin)).size).toBe(2);
    t.clock.now = T0 + 5 * 60_000;
    expect(await run('ls', 'mac')).toBe(0);
    expect(await run('ls', 'vps')).toBe(0);
    expect(checks()).toBe(2);
  });

  it('a last check dated in the future (the clock went back) does not silence it', async () => {
    store.writeAddressCheck(server.id, T0 + 3 * DAY);
    expect(await run('ls')).toBe(0);
    expect(checks()).toBe(1);
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('saves a new Tailscale address only on the server’s proof, exactly as before', async () => {
    // At home, where the check usually runs: the server answers on the LAN and proves its Tailscale address.
    store.updateServer({ ...server, addresses: { lan: '192.168.1.20', tailnet: '100.101.102.103', public: null } });
    // Proved: saved.
    remote.state.paths = { tailnet: '100.99.1.2', port: 3333 };
    expect(await run('ls')).toBe(0);
    expect(store.getServer('vps')?.addresses).toEqual({ lan: '192.168.1.20', tailnet: '100.99.1.2', public: null });

    // An address rewritten on the way (the proof is for another one): nothing changes.
    const forged = (tailnet: string | null, port: number, signed: { tailnet: string | null; port: number }) => {
      remote.state.intercept = (call) => {
        if (call.path !== PATHS) return undefined;
        const nonce = (call.body as { nonce: string }).nonce;
        const proof = deviceProof(DEVICE_TOKEN, `${PATHS_PROOF_PREFIX}${nonce}:${signed.tailnet ?? '-'}:${signed.port}`);
        return reply(200, { success: true, data: { tailnet, port, proof } });
      };
    };
    for (const [n, arrange] of [
      () => forged('100.66.6.6', 3333, { tailnet: '100.99.1.2', port: 3333 }),
      // A proved answer for another port than the record's: not this server's listener.
      () => forged('100.77.7.7', 4444, { tailnet: '100.77.7.7', port: 4444 }),
      // Proved, but not a Tailscale address.
      () => forged('8.8.8.8', 3333, { tailnet: '8.8.8.8', port: 3333 }),
    ].entries()) {
      arrange();
      t.clock.now = T0 + (n + 1) * DAY;
      expect(await run('ls')).toBe(0);
      expect(store.getServer('vps')?.addresses?.tailnet, `case ${n}`).toBe('100.99.1.2');
    }
    expect(checks()).toBe(4);

    // Proved "no Tailscale any more": saved too.
    remote.state.intercept = undefined;
    remote.state.paths = { tailnet: null, port: 3333 };
    t.clock.now = T0 + 5 * DAY;
    expect(await run('ls')).toBe(0);
    expect(store.getServer('vps')?.addresses?.tailnet).toBeNull();
  });

  it('an address the check changed starts the sign-in over, once', async () => {
    remote.state.paths = { tailnet: '100.99.1.2', port: 3333 };
    expect(await run('ls')).toBe(0);
    // The record changed under the sign-in just saved, so that one is gone.
    expect(store.readSignIn(server.id)).toBeNull();
    expect(await run('ls')).toBe(0);
    expect(remote.signIns()).toBe(2);
    // No check today, nothing changes: from here the sign-in is reused.
    remote.clear();
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions']);
  });

  it('a check made with a sign-in the server then refused is made again with the fresh one', async () => {
    expect(await run('ls')).toBe(0);
    const old = remote.minted[0];
    remote.clear();
    remote.restart(); // the saved sign-in is dead on the server
    remote.state.paths = { tailnet: '100.99.1.2', port: 3333 };
    rmSync(join(root, 'aasc', 'keys', `${server.id}.checked`)); // and a check is due
    expect(await run('ls')).toBe(0);
    expect(remote.asked()).toEqual(['/api/sessions', PATHS, ...SIGN_IN, '/api/sessions', PATHS]);
    expect(remote.calls.filter((c) => c.path === PATHS).map((c) => c.bearer)).toEqual([old, remote.minted[1]]);
    expect(store.getServer('vps')?.addresses?.tailnet).toBe('100.99.1.2');
  });

  it('a check that does not answer ends at its own timeout, and the command with it', async () => {
    vi.useFakeTimers();
    remote.state.intercept = (call, init) => (call.path === PATHS ? hang(init) : undefined);
    let code: number | null = null;
    void run('ls').then((c) => { code = c; });
    await settle();
    expect(t.out.join('\n')).toMatch(/^vps · online · Tailscale · 1 shared/); // the work is done
    expect(code).toBeNull();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(code).toBeNull();
    await vi.advanceTimersByTimeAsync(1); // 3 s: the check's existing timeout
    await settle();
    expect(code).toBe(0);
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('a check that never ends at all cannot hold a finished command longer than that timeout', async () => {
    vi.useFakeTimers();
    // A fetch that ignores its deadline: the worst case.
    remote.state.intercept = (call) => (call.path === PATHS ? new Promise<Reply>(() => {}) : undefined);
    let code: number | null = null;
    void run('ls').then((c) => { code = c; });
    await settle();
    expect(t.out.join('\n')).toMatch(/^vps · online · Tailscale · 1 shared/);
    expect(code).toBeNull();
    await vi.advanceTimersByTimeAsync(2_999);
    expect(code).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    await settle();
    expect(code).toBe(0);
  });

  it('a command that fails still lets its check finish', async () => {
    remote.state.intercept = (call) => (call.path === '/api/sessions' ? reply(500, { error: 'boom' }) : undefined);
    expect(await run('ls')).toBe(2);
    expect(checks()).toBe(1);
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('connecting alone asks nothing: the check waits for the command’s own request', async () => {
    const conn = await connect(server, t.deps());
    expect(remote.asked()).toEqual(SIGN_IN);
    await conn.request('GET', '/api/sessions');
    expect(remote.asked()).toEqual([...SIGN_IN, '/api/sessions', PATHS]);
    // Once per connection: a second request does not ask again.
    await conn.request('GET', '/api/sessions');
    expect(checks()).toBe(1);
    await backgroundDone();
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });

  it('a command with no request of its own can start the check itself', async () => {
    const conn = await connect(server, t.deps());
    conn.checkAddress();
    conn.checkAddress();
    expect(checks()).toBe(1);
    expect(await main(['servers'], t.make)).toBe(0); // any command's end lets it finish
    expect(store.readAddressCheck(server.id)).toBe(T0);
  });
});
