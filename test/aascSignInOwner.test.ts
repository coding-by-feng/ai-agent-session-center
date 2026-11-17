/**
 * Part A, the one check that needs a file owned by someone else: no test can chown without root,
 * so lstat is made to report another owner for the saved sign-in only. Everything else is the real fs
 * in a temp folder.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createStore, type ServerRecord, type Store } from '../cli/client/store.js';
import { main } from '../cli/client/index.js';
import { addPaired, fakeRemote, testCtx, OWN_TAILNET, T0, TS } from './helpers/aascRemote.js';

const owner = vi.hoisted(() => ({ lie: null as { suffix: string; uid: number } | null }));

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('fs')>();
  const lstatSync = ((path: Parameters<typeof real.lstatSync>[0], ...rest: unknown[]) => {
    const st = (real.lstatSync as (...args: unknown[]) => import('fs').Stats)(path, ...rest);
    if (!owner.lie || !String(path).endsWith(owner.lie.suffix)) return st;
    // The same stat, owned by someone else.
    return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { uid: owner.lie.uid });
  }) as typeof real.lstatSync;
  return { ...real, default: { ...real, lstatSync }, lstatSync };
});

const uid = process.getuid?.();

describe.skipIf(uid === undefined)('aasc: a saved sign-in that belongs to another user', () => {
  let root: string;
  let store: Store;
  let server: ServerRecord;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'aasc-signin-owner-'));
    store = createStore(join(root, 'aasc'));
    server = addPaired(store);
    file = join(root, 'aasc', 'keys', `${server.id}.session`);
  });
  afterEach(() => {
    owner.lie = null;
    rmSync(root, { recursive: true, force: true });
  });

  it('is ignored and removed, never trusted', () => {
    const signIn = { token: 't'.repeat(40), origin: TS, via: 'tailnet' as const, expiresAt: T0 + 3_600_000, self: OWN_TAILNET };
    store.writeSignIn(server.id, signIn);
    expect(store.readSignIn(server.id)).toEqual(signIn); // ours: read

    owner.lie = { suffix: '.session', uid: uid! + 1 };
    expect(store.readSignIn(server.id)).toBeNull();
    owner.lie = null;
    expect(existsSync(file)).toBe(false);
  });

  it('a command signs in as before rather than send it anywhere', async () => {
    const remote = fakeRemote();
    const t = testCtx(store, remote.fetch);
    expect(await main(['ls'], t.make)).toBe(0);
    const planted = remote.minted[0];
    expect(store.readSignIn(server.id)?.token).toBe(planted); // saved, and ours: it would be reused
    remote.clear();

    owner.lie = { suffix: '.session', uid: uid! + 1 };
    expect(await main(['ls'], t.make)).toBe(0);
    expect(remote.calls.some((c) => c.bearer === planted)).toBe(false);
    expect(remote.signIns()).toBe(2);
  });
});
