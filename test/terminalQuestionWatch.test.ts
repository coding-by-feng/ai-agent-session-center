// test/terminalQuestionWatch.test.ts — when the Mac reads a terminal for a question its hooks don't report (Dec 24 2026).
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createQuestionWatch, LOOK_GAP_MS, QUIET_MS, type WatchedCard } from '../server/terminalQuestionWatch.js';
import { agentScreen } from './helpers/agentScreens.js';

const TRUST = agentScreen('claude-trust');
const EMPTY = agentScreen('claude-empty');

function setup() {
  const cards = new Map<string, WatchedCard>([['t1', { look: true, shown: null }]]);
  const screens = new Map([['t1', TRUST]]);
  const read = vi.fn(async (id: string) => screens.get(id) ?? null);
  const show = vi.fn((id: string, q: { id: string } | null) => { cards.set(id, { ...cards.get(id)!, shown: q?.id ?? null }); });
  const watch = createQuestionWatch({ card: (id) => cards.get(id) ?? null, read, show });
  return { cards, screens, read, show, watch };
}

describe('terminalQuestionWatch', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('reads a terminal once it has gone quiet, and tells of its question once', async () => {
    const { watch, read, show } = setup();
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(QUIET_MS - 200);
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(QUIET_MS - 200);
    expect(read).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(800);
    expect(read).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith('t1', expect.objectContaining({ title: 'Trust this folder?' }));
    // The pointer moves: read again, and the same question is no news.
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
    expect(read).toHaveBeenCalledTimes(2);
    expect(show).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('tells when it is gone, also while the agent already works again', async () => {
    const { watch, cards, screens, show } = setup();
    cards.set('t1', { look: false, shown: 'q1' });
    screens.set('t1', EMPTY);
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
    expect(show).toHaveBeenCalledWith('t1', null);
    watch.stop();
  });

  it('leaves a working agent, and a terminal without a card, alone', async () => {
    const { watch, cards, read } = setup();
    cards.set('t1', { look: false, shown: null });
    watch.noteOutput('t1');
    watch.noteOutput('t9');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS * 2);
    expect(read).not.toHaveBeenCalled();
    watch.stop();
  });

  it('shows nothing when the agent began to work while the screen was read', async () => {
    const { watch, cards, read, show } = setup();
    read.mockImplementationOnce(async () => { cards.set('t1', { look: false, shown: null }); return TRUST; });
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
    expect(read).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
    watch.stop();
  });

  it('reads one terminal at a time, and the same one not more than every two seconds', async () => {
    const { watch, cards, screens, read } = setup();
    cards.set('t2', { look: true, shown: null });
    screens.set('t2', EMPTY);
    screens.set('t1', EMPTY);
    let open = 0;
    let most = 0;
    read.mockImplementation(async (id: string) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 300));
      open -= 1;
      return screens.get(id) ?? null;
    });
    for (let ms = 0; ms < 10_000; ms += 1_000) {
      watch.noteOutput('t1');
      watch.noteOutput('t2');
      await vi.advanceTimersByTimeAsync(1_000);
    }
    expect(most).toBe(1);
    expect(read.mock.calls.filter(([id]) => id === 't1').length).toBeLessThanOrEqual(5);
    watch.stop();
  });

  it('reads at once when asked, and its timer rests when nothing prints', async () => {
    const { watch, show } = setup();
    expect(await watch.lookNow('t1')).toMatchObject({ title: 'Trust this folder?' });
    expect(show).toHaveBeenCalledTimes(1);
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS * 2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a terminal that can not be read changes nothing', async () => {
    const { watch, read, show } = setup();
    read.mockRejectedValueOnce(new Error('gone'));
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS);
    expect(show).not.toHaveBeenCalled();
    watch.noteOutput('t1');
    await vi.advanceTimersByTimeAsync(LOOK_GAP_MS * 2);
    expect(show).toHaveBeenCalledTimes(1);
    watch.stop();
  });
});
