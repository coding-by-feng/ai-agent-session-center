import { describe, it, expect, vi, beforeEach } from 'vitest';
import { checkShared, useRemoteChecksStore, useComputerFilterStore } from './remoteChecksStore';
import { COMPUTER_FILTER_KEY } from '@/lib/remoteStrip';
import type { RemoteComputerCheck, RemoteComputersAPI, RemoteResult } from '@/types/electron';

const ONLINE: RemoteComputerCheck = { state: 'online', via: 'lan', sharedSessions: 1, needsYou: 0, sessions: [], message: null };

function apiWith(check: RemoteComputersAPI['check']): RemoteComputersAPI {
  return { check } as unknown as RemoteComputersAPI;
}

beforeEach(() => {
  useRemoteChecksStore.setState({ checks: {} });
  localStorage.clear();
});

describe('checkShared', () => {
  it('joins a check of the same computer already out: one sign-in, never two at once', async () => {
    let finish: (r: RemoteResult<RemoteComputerCheck>) => void = () => {};
    const check = vi.fn(() => new Promise<RemoteResult<RemoteComputerCheck>>((resolve) => { finish = resolve; }));
    const api = apiWith(check);
    const both = Promise.all([checkShared(api, 'a'), checkShared(api, 'a')]);
    finish({ ok: true, data: ONLINE });
    const [x, y] = await both;
    expect(check).toHaveBeenCalledOnce();
    expect(x).toEqual(y);
  });

  it('keeps the answer where the strip and the switcher both read it', async () => {
    await checkShared(apiWith(vi.fn(async () => ({ ok: true as const, data: ONLINE }))), 'a', () => 1000);
    expect(useRemoteChecksStore.getState().checks.a).toEqual({ check: ONLINE, at: 1000 });
  });

  it('keeps a refusal as offline with its reason', async () => {
    await checkShared(apiWith(vi.fn(async () => ({ ok: false as const, error: 'Not paired' }))), 'a', () => 5);
    expect(useRemoteChecksStore.getState().checks.a.check).toMatchObject({ state: 'offline', message: 'Not paired', sessions: null });
  });

  it('asks again once the check is over', async () => {
    const check = vi.fn(async () => ({ ok: true as const, data: ONLINE }));
    const api = apiWith(check);
    await checkShared(api, 'a');
    await checkShared(api, 'a');
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('a thrown check still ends, and says offline', async () => {
    const api = apiWith(vi.fn(async () => { throw new Error('ipc gone'); }));
    expect(await checkShared(api, 'a')).toEqual({ ok: false, error: 'ipc gone' });
    expect(useRemoteChecksStore.getState().checks.a.check.state).toBe('offline');
  });

  it('after a forget, a new ask starts its own check and the old answer is not kept', async () => {
    let finishOld: (r: RemoteResult<RemoteComputerCheck>) => void = () => {};
    const check = vi.fn()
      .mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve; }))
      .mockImplementationOnce(async () => ({ ok: true, data: ONLINE }));
    const api = apiWith(check as RemoteComputersAPI['check']);
    const old = checkShared(api, 'a', () => 1);
    useRemoteChecksStore.getState().forget('a');
    await checkShared(api, 'a', () => 2);
    finishOld({ ok: true, data: { ...ONLINE, sharedSessions: 99 } });
    await old;
    expect(check).toHaveBeenCalledTimes(2);
    expect(useRemoteChecksStore.getState().checks.a).toEqual({ check: ONLINE, at: 2 });
  });

  it('forgets a computer', async () => {
    await checkShared(apiWith(vi.fn(async () => ({ ok: true as const, data: ONLINE }))), 'a');
    useRemoteChecksStore.getState().forget('a');
    expect(useRemoteChecksStore.getState().checks.a).toBeUndefined();
  });
});

describe('the Computer filter store', () => {
  it('remembers the choice across restarts', () => {
    useComputerFilterStore.getState().setFilter('computer:abc');
    expect(localStorage.getItem(COMPUTER_FILTER_KEY)).toBe('computer:abc');
    useComputerFilterStore.getState().setFilter('all');
    expect(localStorage.getItem(COMPUTER_FILTER_KEY)).toBe('all');
  });
});
