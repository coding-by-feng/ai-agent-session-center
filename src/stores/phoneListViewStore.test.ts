// phoneListViewStore.test.ts — how this phone draws its Sessions list (Dec 27 2026): Card from the start, the choice
// kept on this phone, Arrange never kept.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PHONE_LIST_VIEW_KEY } from './phoneListViewStore';

const fresh = async () => {
  vi.resetModules();
  return (await import('./phoneListViewStore')).usePhoneListViewStore;
};

beforeEach(() => localStorage.clear());

describe('phoneListViewStore', () => {
  it('starts on Card, not arranging', async () => {
    expect((await fresh()).getState()).toMatchObject({ look: 'card', arranging: false });
  });

  it('keeps the look over a reload, both ways, but not Arrange', async () => {
    const store = await fresh();
    store.getState().setLook('list');
    store.getState().setArranging(true);
    const second = await fresh();
    expect(second.getState()).toMatchObject({ look: 'list', arranging: false });
    second.getState().setLook('card');
    expect((await fresh()).getState().look).toBe('card');
  });

  it.each(['{"twoLine":false,"quietChips":true}', 'not json', '[]', '{"look":"grid"}', 'null'])('reads %s (older or damaged) as Card', async (raw) => {
    localStorage.setItem(PHONE_LIST_VIEW_KEY, raw);
    expect((await fresh()).getState().look).toBe('card');
  });
});
