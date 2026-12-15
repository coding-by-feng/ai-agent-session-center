import { describe, it, expect, vi } from 'vitest';
import { createPendingFilings, GIVE_UP_MS, PENDING_MAX, type FilingTry } from '../../server/mcp/pendingFiling.js';

vi.mock('../../server/logger.js', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

describe('pending room filings (Dec 15 2026)', () => {
  it('tries again until a window files it, then forgets it', async () => {
    const answers: FilingTry[] = ['later', 'later', 'filed'];
    const attempt = vi.fn(async () => answers.shift() ?? 'filed');
    const p = createPendingFilings({ timers: false });
    p.add('term-1', 'r1', attempt);
    await p.tick();
    await p.tick();
    expect(p.list()).toHaveLength(1);
    await p.tick();
    expect(p.list()).toEqual([]);
    expect(attempt).toHaveBeenCalledTimes(3);
  });

  it('drops one whose room or session is gone, and one that waited too long', async () => {
    let now = 0;
    const p = createPendingFilings({ timers: false, now: () => now });
    p.add('gone', 'r1', async () => 'never');
    p.add('slow', 'r1', async () => 'later');
    await p.tick();
    expect(p.list().map((w) => w.terminalId)).toEqual(['slow']);
    now = GIVE_UP_MS + 1;
    await p.tick();
    expect(p.list()).toEqual([]);
  });

  it('a newer filing of the same session replaces the older, and the list is capped', () => {
    const p = createPendingFilings({ timers: false });
    p.add('t', 'r1', async () => 'later');
    p.add('t', 'r2', async () => 'later');
    expect(p.list()).toEqual([expect.objectContaining({ terminalId: 't', roomId: 'r2' })]);
    for (let i = 0; i < PENDING_MAX + 5; i += 1) p.add(`t${i}`, 'r', async () => 'later');
    expect(p.list()).toHaveLength(PENDING_MAX);
    expect(p.list()[0].terminalId).toBe('t5');
  });

  it('a failed try counts as "not yet"', async () => {
    const p = createPendingFilings({ timers: false });
    p.add('t', 'r1', async () => { throw new Error('offline'); });
    await p.tick();
    expect(p.list()).toHaveLength(1);
  });
});
