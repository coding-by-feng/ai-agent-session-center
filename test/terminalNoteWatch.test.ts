// test/terminalNoteWatch.test.ts — when the Mac looks for a note above Claude's input box (Jan 2 2027).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createNoteWatch, DRAWN_MS, NOTE_GAP_MS, type NotedCard } from '../server/terminalNoteWatch.js';
import { agentScreen } from './helpers/agentScreens.js';

const NOTE = agentScreen('claude-note');
const EMPTY = agentScreen('claude-empty');
const DRAWS_NOTE = '\x1b[38;5;240mHeads up · \x1b[39mOrders can carry an old price.';
const SPINNER = '\x1b[38;5;174m✻ Gitifying… (12s · ↓ 1.2k tokens)';

function setup() {
  const cards = new Map<string, NotedCard>([['t1', { look: true, shown: null }]]);
  const screens = new Map([['t1', NOTE]]);
  const read = vi.fn(async (id: string) => screens.get(id) ?? null);
  const show = vi.fn((id: string, note: { id: string } | null) => { cards.set(id, { ...cards.get(id)!, shown: note?.id ?? null }); });
  const watch = createNoteWatch({ card: (id) => cards.get(id) ?? null, read, show });
  /** A working Claude: its spinner prints without a pause. */
  const spin = async (ms: number) => {
    for (let t = 0; t < ms; t += 100) {
      watch.noteOutput('t1', SPINNER);
      await vi.advanceTimersByTimeAsync(100);
    }
  };
  return { cards, screens, read, show, watch, spin };
}

describe('terminalNoteWatch', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('never reads a working terminal that drew no note', async () => {
    const { watch, read, spin } = setup();
    await spin(NOTE_GAP_MS * 3);
    expect(read).not.toHaveBeenCalled();
    watch.stop();
  });

  it('finds a note while Claude goes on working, and tells of it once', async () => {
    const { watch, read, show, spin } = setup();
    watch.noteOutput('t1', DRAWS_NOTE);
    await spin(DRAWN_MS + 200);
    expect(show).toHaveBeenCalledTimes(1);
    expect(show).toHaveBeenCalledWith('t1', expect.objectContaining({ label: 'Heads up' }));
    await spin(NOTE_GAP_MS * 4);
    expect(show).toHaveBeenCalledTimes(1);
    expect(read.mock.calls.length).toBeLessThanOrEqual(6);
    watch.stop();
  });

  it('notices that it is gone, then stops reading', async () => {
    const { watch, screens, read, show, spin } = setup();
    watch.noteOutput('t1', DRAWS_NOTE);
    await spin(DRAWN_MS + 200);
    screens.set('t1', EMPTY);
    await spin(NOTE_GAP_MS + 200);
    expect(show).toHaveBeenLastCalledWith('t1', null);
    const reads = read.mock.calls.length;
    await spin(NOTE_GAP_MS * 2);
    expect(read).toHaveBeenCalledTimes(reads);
    watch.stop();
  });

  it('reads after the dialog that was open when the note was drawn', async () => {
    const { watch, cards, read, show, spin } = setup();
    cards.set('t1', { look: false, shown: null });
    watch.noteOutput('t1', DRAWS_NOTE);
    await spin(NOTE_GAP_MS);
    expect(read).not.toHaveBeenCalled();
    cards.set('t1', { look: true, shown: null });
    await spin(NOTE_GAP_MS + 200);
    expect(show).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('shows nothing when a dialog opened while the screen was read', async () => {
    const { watch, cards, read, show } = setup();
    read.mockImplementationOnce(async () => { cards.set('t1', { look: false, shown: null }); return NOTE; });
    watch.noteOutput('t1', DRAWS_NOTE);
    await vi.advanceTimersByTimeAsync(DRAWN_MS);
    expect(read).toHaveBeenCalledTimes(1);
    expect(show).not.toHaveBeenCalled();
    watch.stop();
  });

  it('leaves a terminal without a card alone, and outlives a failed read', async () => {
    const { watch, read, show } = setup();
    watch.noteOutput('t9', DRAWS_NOTE);
    read.mockRejectedValueOnce(new Error('gone'));
    watch.noteOutput('t1', DRAWS_NOTE);
    await vi.advanceTimersByTimeAsync(DRAWN_MS);
    watch.noteOutput('t1', DRAWS_NOTE);
    await vi.advanceTimersByTimeAsync(NOTE_GAP_MS);
    expect(read.mock.calls.every(([id]) => id === 't1')).toBe(true);
    expect(show).toHaveBeenCalledTimes(1);
    watch.stop();
  });

  it('reads at once after an answer', async () => {
    const { watch, screens, cards, show } = setup();
    cards.set('t1', { look: true, shown: 'n1' });
    screens.set('t1', EMPTY);
    await watch.lookNow('t1');
    expect(show).toHaveBeenCalledWith('t1', null);
    watch.stop();
  });
});
