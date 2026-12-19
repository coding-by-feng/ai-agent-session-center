// Dec 17 2026: since each computer's page stays loaded in its own view (Dec 16), a chip's tap no longer unloads the
// page that holds it. "Opening X…" used to stay forever and every chip went dead. It now comes back on its own.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DeviceSwitcher, { OPEN_WAIT_MS, OPEN_FAILED_MS } from './DeviceSwitcher';
import type { ShellComputer } from '@/lib/chat/shellComputers';

vi.mock('@/lib/chat/shellComputers', () => ({
  shellOpenComputerUrl: (id: string) => `https://localhost/?tap=1&open=${id}`,
}));

const computers: ShellComputer[] = [
  { id: 'kason-mac-1', name: 'kason-mac', current: true },
  { id: 'air-1234567', name: 'MacBook-Air', current: false },
  { id: 'macmini-123', name: 'Macmini', current: false },
] as ShellComputer[];

describe('DeviceSwitcher: a chip never stays on "Opening…"', () => {
  let assign: ReturnType<typeof vi.fn>;
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    assign = vi.fn();
    Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign } });
    visibility = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const chip = (name: string) => screen.getByRole('button', { name: `Switch to ${name}` });

  it('says "Opening" on tap, and comes back when the page is shown again', () => {
    render(<DeviceSwitcher computers={computers} />);
    fireEvent.click(chip('Macmini'));
    expect(assign).toHaveBeenCalledWith('https://localhost/?tap=1&open=macmini-123');
    expect(chip('Macmini')).toHaveTextContent('Opening Macmini…');
    act(() => {
      visibility = 'hidden';
      document.dispatchEvent(new Event('visibilitychange'));
      visibility = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(chip('Macmini')).toHaveTextContent(/^Macmini$/);
  });

  it('says it did not open when nothing happened, then lets go', () => {
    render(<DeviceSwitcher computers={computers} />);
    fireEvent.click(chip('Macmini'));
    act(() => { vi.advanceTimersByTime(OPEN_WAIT_MS); });
    expect(chip('Macmini')).toHaveTextContent('Macmini didn’t open');
    expect(screen.getByRole('status')).toHaveTextContent('Macmini didn’t open');
    act(() => { vi.advanceTimersByTime(OPEN_FAILED_MS); });
    expect(chip('Macmini')).toHaveTextContent(/^Macmini$/);
  });

  it('keeps the other chips working while one is opening', () => {
    render(<DeviceSwitcher computers={computers} />);
    fireEvent.click(chip('Macmini'));
    fireEvent.click(chip('MacBook-Air'));
    expect(assign).toHaveBeenLastCalledWith('https://localhost/?tap=1&open=air-1234567');
    expect(chip('MacBook-Air')).toHaveTextContent('Opening MacBook-Air…');
    expect(chip('Macmini')).toHaveTextContent(/^Macmini$/);
  });

  it('ignores a second tap on the chip already opening', () => {
    render(<DeviceSwitcher computers={computers} />);
    fireEvent.click(chip('Macmini'));
    fireEvent.click(chip('Macmini'));
    expect(assign).toHaveBeenCalledTimes(1);
  });
});

describe('DeviceSwitcher: needs-you counts (Dec 19 2026)', () => {
  it('a chip shows how many sessions wait on you there, and says it', () => {
    render(<DeviceSwitcher computers={[
      { id: 'kason-mac-1', name: 'kason-mac', current: true, needsYou: 4 },
      { id: 'air-1234567', name: 'MacBook-Air', current: false, needsYou: 2 },
      { id: 'macmini-123', name: 'Macmini', current: false, needsYou: 0 },
    ]} />);
    const air = screen.getByRole('button', { name: 'Switch to MacBook-Air, 2 need you' });
    expect(air.textContent).toBe('MacBook-Air2');
    // None at zero, and none on the computer in use (its own list shows them).
    expect(screen.getByRole('button', { name: 'Switch to Macmini' }).textContent).toBe('Macmini');
    expect(screen.getByLabelText(/kason-mac, in use/).textContent).toBe('kason-mac');
  });
});
