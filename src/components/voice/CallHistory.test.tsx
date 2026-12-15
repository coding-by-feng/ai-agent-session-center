import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CallHistory from './CallHistory';
import type { SavedCall } from '@/lib/voice/callHistoryApi';

const NOW = new Date('2026-12-15T15:00:00').getTime();
const call = (id: string, over: Partial<SavedCall> = {}): SavedCall => ({
  id, sessionId: 's1', title: 'build-fix', device: 'remote', startedAt: NOW - 60 * 60_000, endedAt: NOW - 54 * 60_000,
  endReason: 'close_requested', reviewedAt: null, ...over,
});

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'DELETE') return new Response('{}', { status: 200 });
    return new Response(JSON.stringify({ data: { call: { ...call(String(url).split('/').pop() ?? ''), lines: [{ role: 'you', text: 'how is the build' }, { role: 'central', text: 'Tests pass.' }] } } }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('CallHistory (Dec 15 2026)', () => {
  it('lists saved calls with a dot for the unreviewed, and nothing when there are none', () => {
    const { container, rerender } = render(<CallHistory calls={[call('c1'), call('c2', { reviewedAt: NOW, device: 'mac' })]} onChanged={vi.fn()} sessionTitle="build-fix" />);
    expect(screen.getByText(/6 min · phone/)).toBeTruthy();
    expect(screen.getByText(/6 min · this Mac/)).toBeTruthy();
    expect(screen.getAllByLabelText('Not reviewed yet')).toHaveLength(1);
    rerender(<CallHistory calls={[]} onChanged={vi.fn()} sessionTitle="build-fix" />);
    expect(container.textContent).toBe('');
  });

  it('opens a call read-only, marks it reviewed, and deletes it after asking', async () => {
    const user = userEvent.setup();
    const onChanged = vi.fn();
    render(<CallHistory calls={[call('c1')]} onChanged={onChanged} sessionTitle="build-fix" />);
    await user.click(screen.getByRole('button', { name: /6 min · phone/ }));
    expect(await screen.findByText('how is the build')).toBeTruthy();
    expect(screen.getByText('build-fix')).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/voice/calls/c1/reviewed', { method: 'POST' }));
    expect(onChanged).toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this call?')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/voice/calls/c1', { method: 'DELETE' }));
    expect(screen.queryByText('how is the build')).toBeNull();
  });
});
