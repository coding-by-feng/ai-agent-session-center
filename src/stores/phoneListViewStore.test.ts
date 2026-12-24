// phoneListViewStore.test.ts — how this phone draws its Sessions list (Dec 25 2026): both looks on from the start,
// each choice kept on this phone, Arrange never kept.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_LIST_VIEW_KEY } from './phoneListViewStore';

const fresh = async () => {
  vi.resetModules();
  return (await import('./phoneListViewStore')).usePhoneListViewStore;
};

beforeEach(() => localStorage.clear());

describe('phoneListViewStore', () => {
  it('starts with two-line rows and quiet chips on, and not arranging', async () => {
    const store = await fresh();
    expect(store.getState()).toMatchObject({ twoLine: true, quietChips: true, arranging: false });
  });

  it('keeps each switch over a reload, but not Arrange', async () => {
    const store = await fresh();
    store.getState().setTwoLine(false);
    store.getState().setQuietChips(false);
    store.getState().setArranging(true);
    expect((await fresh()).getState()).toMatchObject({ twoLine: false, quietChips: false, arranging: false });
  });

  it.each(['not json', '[]', '{"twoLine":"no"}', 'null'])('reads damaged storage (%s) as the defaults', async (raw) => {
    localStorage.setItem(PHONE_LIST_VIEW_KEY, raw);
    expect((await fresh()).getState()).toMatchObject({ twoLine: true, quietChips: true });
  });
});
