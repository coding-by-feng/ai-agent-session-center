import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AUTOMATION, useQueueStore, type QueueAutomationConfig, type QueueItem } from '@/stores/queueStore';
import QueueStatusRow from './QueueStatusRow';

const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime();
const loop = (over: Partial<QueueItem> = {}): QueueItem =>
  ({ id: 1, text: 'check', position: 0, createdAt: NOW, type: 'loop', intervalMs: 600_000, nextFireAt: NOW + 2_000, ...over }) as QueueItem;
const schedule = (over: Partial<QueueItem> = {}) => loop({ type: 'schedule', runAt: NOW + 3_600_000, nextFireAt: NOW + 3_600_000, ...over });

const onQuietHours = vi.fn();
const draw = (items: QueueItem[], config: Partial<QueueAutomationConfig> = {}, status = 'waiting') =>
  render(<QueueStatusRow sessionId="s1" status={status} items={items} config={{ ...DEFAULT_AUTOMATION, ...config }} onQuietHours={onQuietHours} />);

describe('QueueStatusRow', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('names what is running', () => {
    draw([loop()]);
    expect(screen.getByText('Loop active')).toBeTruthy();
  });

  it('calls a queue with only schedules armed', () => {
    draw([schedule()]);
    expect(screen.getByText('Scheduler armed')).toBeTruthy();
  });

  it('counts the ones that are silent', () => {
    draw([loop(), loop({ id: 2, disabled: true })], { loopExcludeWindows: [{ id: 1, startHHMM: '09:00', endHHMM: '11:00' }] });
    expect(screen.getByText('Loop active (in quiet hours, 1 paused)')).toBeTruthy();
    expect(screen.getByText('⏰ Quiet hours (1)')).toBeTruthy();
  });

  it('says a due loop waits for a busy session, from the second it is due', () => {
    draw([loop()], { idleGuard: true }, 'working');
    expect(screen.getByText('Loop active')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(2_000); });
    expect(screen.getByText('Waiting for session to be idle (status: working)')).toBeTruthy();
  });

  it('puts the paused queue first', () => {
    draw([loop({ nextFireAt: NOW - 1 })], { paused: true }, 'working');
    expect(screen.getByText('Paused')).toBeTruthy();
  });

  it('switches the session it is for', () => {
    draw([loop()]);
    fireEvent.click(screen.getByRole('button', { name: 'Pause' }));
    expect(useQueueStore.getState().automation.get('s1')?.paused).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Quiet hours/ }));
    expect(onQuietHours).toHaveBeenCalledTimes(1);
  });
});
