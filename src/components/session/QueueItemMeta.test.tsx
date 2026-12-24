import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueueItem } from '@/types/queue';
import QueueItemMeta from './QueueItemMeta';

const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime();
const item = (over: Partial<QueueItem>): QueueItem => ({ id: 1, text: 'check the build', position: 0, createdAt: NOW, ...over }) as QueueItem;
const loop = (over: Partial<QueueItem> = {}) => item({ type: 'loop', intervalMs: 600_000, nextFireAt: NOW + 90_000, ...over });
const step = (id: number) => ({ id, text: `step ${id}` });
const draw = (it: QueueItem, windows?: QueueItem['excludeWindows']) => render(<QueueItemMeta item={it} windows={windows} />);

describe('QueueItemMeta', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); });

  it('says nothing about a plain one-off', () => {
    expect(draw(item({})).container.textContent).toBe('');
  });

  it('counts a loop down by the second', () => {
    draw(loop());
    expect(screen.getByText('in 1m 30s')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(3_000); });
    expect(screen.getByText('in 1m 27s')).toBeTruthy();
  });

  it('says "Paused" for every item that is switched off, a one-off too', () => {
    const { container, rerender } = draw(item({ disabled: true }));
    expect(container.textContent).toBe('Paused');
    rerender(<QueueItemMeta item={loop({ disabled: true })} windows={undefined} />);
    expect(container.textContent).toBe('10mPaused');
  });

  it('says why a loop is silent instead of "due now"', () => {
    const due = loop({ nextFireAt: NOW - 1_000 });
    const { container, rerender } = draw(due, [{ id: 1, startHHMM: '09:00', endHHMM: '11:00' }]);
    expect(container.textContent).toContain('— in quiet hours —');
    rerender(<QueueItemMeta item={{ ...due, firstFireOfDay: '10:30' }} windows={undefined} />);
    expect(container.textContent).toContain('— waits until 10:30 AM today —');
    rerender(<QueueItemMeta item={due} windows={undefined} />);
    expect(container.textContent).toContain('due now');
  });

  it('shows the step of a chain under way, and the length of one that waits', () => {
    const chain = { beforeChain: [step(1), step(2)], afterChain: [step(3)] };
    const { container, rerender } = draw(item(chain));
    expect(container.textContent).toBe('2 before · 1 after');
    rerender(<QueueItemMeta item={item({ ...chain, execState: 'main', execStepIdx: 0 })} windows={undefined} />);
    expect(container.textContent).toBe('step 3/4');
    rerender(<QueueItemMeta item={loop({ ...chain, totalFires: 5 })} windows={undefined} />);
    expect(container.textContent).toBe('10min 1m 30s· 2 before · 1 after· 5×');
  });
});
