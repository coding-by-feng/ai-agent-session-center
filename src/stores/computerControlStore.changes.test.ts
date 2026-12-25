// Dec 25 2026: a change made here outlives a read that began before it, and a read with no answer keeps the last list.
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock('@/lib/computersApi', async (original) => ({ ...(await original<object>()), loadComputerSessions: load }));

import { ComputerActError, type ComputerSessionRow } from '@/lib/computersApi';
import { changeRow, refreshComputer, useComputerControlStore } from './computerControlStore';

const row = (over: Partial<ComputerSessionRow> = {}): ComputerSessionRow => ({
  id: 's1', title: 'Build', status: 'waiting', cli: null, needsYou: false, queueCount: 0, lastActivityAt: 1, pinned: false,
  proceed: true, remark: null, roomPath: null, roomId: null, project: null, request: null, asleep: false, busy: null, usageLimit: null, ...over,
});
const answer = (r: ComputerSessionRow) => ({ level: 'act' as const, sessions: [r] });
const held = () => useComputerControlStore.getState().byComputer.mini?.rows.s1;
function later<T>() {
  let give!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { give = resolve; });
  return { promise, give };
}

beforeEach(async () => {
  load.mockReset();
  useComputerControlStore.setState({ byComputer: {}, errors: {} });
  load.mockResolvedValueOnce(answer(row()));
  await refreshComputer('mini');
});
afterEach(() => { vi.useRealTimers(); });

describe('changeRow', () => {
  it('is not undone by a read that began before the click', async () => {
    const old = later<ReturnType<typeof answer>>();
    load.mockReturnValueOnce(old.promise);
    const reading = refreshComputer('mini');
    const asked = later<boolean>();
    const change = changeRow(row(), 'mini', { proceed: false }, () => asked.promise);
    old.give(answer(row({ proceed: true })));
    await reading;
    expect(held()?.proceed).toBe(false);
    load.mockResolvedValueOnce(answer(row({ proceed: true, title: 'After' })));
    asked.give(true);
    await change;
    // Read after that computer answered: its word is final again.
    expect(held()).toMatchObject({ proceed: true, title: 'After' });
  });

  it('puts the row back when it is refused, but keeps a later change', async () => {
    const first = later<boolean>();
    const second = later<boolean>();
    load.mockResolvedValue(answer(row({ title: 'Two' })));
    const a = changeRow(row(), 'mini', { title: 'One' }, () => first.promise);
    const b = changeRow(row({ title: 'One' }), 'mini', { title: 'Two' }, () => second.promise);
    first.give(false);
    await a;
    expect(held()?.title).toBe('Two');
    second.give(true);
    await b;
    expect(held()?.title).toBe('Two');
  });
});

describe('a failed read', () => {
  it('keeps the last list while there is no answer, for half a minute', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    load.mockRejectedValue(new ComputerActError('offline', 'No answer'));
    await refreshComputer('mini');
    expect(held()).toBeDefined();
    expect(useComputerControlStore.getState().errors.mini.code).toBe('offline');
    vi.setSystemTime(Date.now() + 31_000);
    await refreshComputer('mini');
    expect(held()).toBeUndefined();
  });

  it('drops it at once on a refusal', async () => {
    load.mockRejectedValue(new ComputerActError('insecure', 'Plain HTTP'));
    await refreshComputer('mini');
    expect(held()).toBeUndefined();
  });
});
