/**
 * Part C: `aasc send / queue / attach <words>` asks every server at once (as `aasc ls` does)
 * instead of one after another, and still picks, refuses and reports exactly what it did before:
 * the answers are read in the servers' own order, whatever order they arrive in.
 * Hermetic: a fake fetch, a store in a temp folder.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { main } from '../cli/client/index.js';
import { createStore, type Store } from '../cli/client/store.js';
import { addPaired, fakeRemote, reply, testCtx, T0, type FakeRemote, type TestCtx } from './helpers/aascRemote.js';

const A = 'https://192.168.1.20:3333';
const B = 'https://192.168.1.30:3333';
const C = 'https://192.168.1.40:3333';

const session = (id: string, title: string) => ({ sessionId: id, status: 'waiting', title, terminalId: `term-${id}`, lastActivityAt: T0 });

describe('aasc: finding a session by its words across servers', () => {
  let root: string;
  let store: Store;
  let remote: FakeRemote;
  let t: TestCtx;
  /** Each server's session list, by address. */
  let lists: Record<string, Record<string, unknown>>;
  /** Addresses whose session list waits until released. */
  let held: Map<string, { wait: Promise<void>; release: () => void }>;

  const hold = (origin: string): void => {
    let release!: () => void;
    const wait = new Promise<void>((resolve) => { release = resolve; });
    held.set(origin, { wait, release });
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-resolve-'));
    store = createStore(join(root, 'aasc'));
    addPaired(store, 'a', { lan: '192.168.1.20', tailnet: null });
    addPaired(store, 'b', { lan: '192.168.1.30', tailnet: null });
    addPaired(store, 'c', { lan: '192.168.1.40', tailnet: null });
    lists = { [A]: {}, [B]: {}, [C]: {} };
    held = new Map();
    remote = fakeRemote();
    remote.state.intercept = async (call) => {
      if (call.path !== '/api/sessions') return undefined;
      await held.get(call.origin)?.wait;
      return reply(200, lists[call.origin] ?? {});
    };
    t = testCtx(store, remote.fetch);
  });
  afterEach(() => {
    for (const h of held.values()) h.release();
    rmSync(root, { recursive: true, force: true });
  });

  const run = (...argv: string[]): Promise<number> => main(argv, t.make);
  const asked = (origin: string, path: string): boolean => remote.asked(origin).includes(path);
  /** What the command printed to stderr, line by line (one failure can be several lines). */
  const errLines = (): string[] => t.err.join('\n').split('\n');

  it('asks the servers at the same time, not one after another', async () => {
    lists[B] = { b1: session('b1cafe0011', 'migrate db') };
    hold(A); // the first server is slow
    let code: number | null = null;
    const done = run('send', 'migrate db', 'hi').then((c) => { code = c; });
    // The others are asked, and have answered, while the first is still out.
    await vi.waitFor(() => {
      expect(asked(B, '/api/sessions')).toBe(true);
      expect(asked(C, '/api/sessions')).toBe(true);
    }, { timeout: 5_000 });
    expect(asked(A, '/api/sessions')).toBe(true);
    expect(code).toBeNull(); // still decided in order: nothing is sent before the first has answered
    expect(remote.calls.some((c) => c.path.includes('/prompt'))).toBe(false);
    held.get(A)!.release();
    await done;
    expect(code).toBe(0);
    expect(t.out.join('\n')).toContain('✓ sent to b:b1cafe00');
    expect(remote.calls.filter((c) => c.path.includes('/prompt')).every((c) => c.origin === B)).toBe(true);
  });

  it('one match, on any server: that one is used', async () => {
    lists[C] = { c1: session('c1cafe0011', 'fix pairing QR'), c2: session('c2cafe0022', 'other work') };
    expect(await run('queue', 'pairing', 'later')).toBe(0);
    expect(t.out.join('\n')).toContain('✓ queued (paused) on c:c1cafe00');
    const queued = remote.calls.filter((c) => c.path.endsWith('/queue/items'));
    expect(queued.map((c) => `${c.origin}${c.path}`)).toEqual([`${C}/api/sessions/c1cafe0011/queue/items`]);
  });

  it('a number from the last ls names it in the message', async () => {
    lists[B] = { b1: session('b1cafe0011', 'migrate db') };
    store.writeLastLs([{ n: 4, server: 'b', sessionId: 'b1cafe0011' }]);
    expect(await run('send', 'migrate', 'hi')).toBe(0);
    expect(t.out.join('\n')).toContain('✓ sent to b:4');
  });

  it('matches on two servers are refused, named in the servers’ order whichever answered first', async () => {
    lists[A] = { a1: session('a1cafe0011', 'migrate db') };
    lists[C] = { c1: session('c1cafe0011', 'migrate db too') };
    hold(A);
    const done = run('send', 'migrate db', 'hi');
    await vi.waitFor(() => expect(asked(C, '/api/sessions')).toBe(true), { timeout: 5_000 });
    held.get(A)!.release();
    expect(await done).toBe(1);
    expect(t.err).toEqual(['"migrate db" matches sessions on a and c. Prefix the server, e.g. a:migrate db']);
    expect(remote.calls.some((c) => c.path.includes('/prompt'))).toBe(false);
  });

  it('several matches on one server are refused with that server’s list', async () => {
    lists[B] = { b1: session('b1cafe0011', 'migrate db'), b2: session('b2cafe0022', 'migrate users') };
    expect(await run('send', 'migrate', 'hi')).toBe(1);
    expect(errLines()).toEqual([
      'b: "migrate" matches 2 sessions:',
      '  b1cafe00  migrate db',
      '  b2cafe00  migrate users',
      'Use more words, or the number from aasc ls.',
    ]);
  });

  it('when two servers each have several, the first in the servers’ order is the one reported, even answering last', async () => {
    lists[A] = { a1: session('a1cafe0011', 'migrate db'), a2: session('a2cafe0022', 'migrate users') };
    lists[C] = { c1: session('c1cafe0011', 'migrate x'), c2: session('c2cafe0022', 'migrate y') };
    hold(A);
    const done = run('send', 'migrate', 'hi');
    await vi.waitFor(() => expect(asked(C, '/api/sessions')).toBe(true), { timeout: 5_000 });
    held.get(A)!.release();
    expect(await done).toBe(1);
    expect(errLines()[0]).toBe('a: "migrate" matches 2 sessions:');
    expect(errLines()).toHaveLength(4);
  });

  it('several on a later server still refuse a single match on an earlier one', async () => {
    lists[A] = { a1: session('a1cafe0011', 'migrate db') };
    lists[B] = { b1: session('b1cafe0011', 'migrate x'), b2: session('b2cafe0022', 'migrate y') };
    expect(await run('send', 'migrate', 'hi')).toBe(1);
    expect(errLines()[0]).toBe('b: "migrate" matches 2 sessions:');
    expect(remote.calls.some((c) => c.path.includes('/prompt'))).toBe(false);
  });

  it('a refusal from an earlier server is reported without waiting for a slower later one', async () => {
    lists[A] = { a1: session('a1cafe0011', 'migrate db'), a2: session('a2cafe0022', 'migrate users') };
    hold(C); // never released by the test body
    expect(await run('send', 'migrate', 'hi')).toBe(1);
    expect(errLines()[0]).toBe('a: "migrate" matches 2 sessions:');
  });

  it('a server that cannot be reached does not hide a match elsewhere', async () => {
    lists[C] = { c1: session('c1cafe0011', 'migrate db') };
    remote.state.down = new Set([A]);
    expect(await run('send', 'migrate', 'hi')).toBe(0);
    expect(t.out.join('\n')).toContain('✓ sent to c:c1cafe00');
  });

  it('no match anywhere is not-found, even when some server could not be asked', async () => {
    remote.state.down = new Set([B]);
    expect(await run('send', 'nothing like it', 'hi')).toBe(4);
    expect(t.err).toEqual(['No session matches "nothing like it". Run aasc ls.']);
  });

  it('when no server could be asked, the first one’s failure is the one reported', async () => {
    remote.state.down = new Set([A, B]);
    const sessions = remote.state.intercept!;
    remote.state.intercept = (call, init) => (call.origin === C && call.path === '/api/mobile/session'
      ? reply(403, { code: 'DEVICE_PENDING' })
      : sessions(call, init));
    expect(await run('send', 'anything', 'hi')).toBe(2);
    expect(t.err).toEqual(['Can’t reach a on the home LAN.']);

    // The first in order decides, not the first to fail: with c first in the store, its refusal wins.
    store.removeServer('a');
    store.removeServer('b');
    addPaired(store, 'b', { lan: '192.168.1.30', tailnet: null });
    t.err.length = 0;
    expect(await run('send', 'anything', 'hi')).toBe(3);
    expect(t.err).toEqual(['Press Allow on c first.']);
  });

  it('with the server named, only that server is asked', async () => {
    lists[A] = { a1: session('a1cafe0011', 'migrate db') };
    lists[B] = { b1: session('b1cafe0011', 'migrate db') };
    expect(await run('send', 'b:migrate db', 'hi')).toBe(0);
    expect(remote.asked(A)).toEqual([]);
    expect(remote.asked(C)).toEqual([]);
    expect(t.out.join('\n')).toContain('✓ sent to b:b1cafe00');
  });
});
