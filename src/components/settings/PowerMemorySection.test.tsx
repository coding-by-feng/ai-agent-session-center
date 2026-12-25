import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PowerMemorySection from './PowerMemorySection';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

/** This computer's server: sleep after 2 h, awake while busy, unless `remote` (404 for both). */
function mockServer({ remote = false, refuse = false } = {}) {
  const fn = vi.fn(async (url: string, init?: RequestInit) => {
    if (remote) return new Response('', { status: 404 });
    if (init?.method && refuse) return new Response('', { status: 500 });
    if (url.endsWith('/keep-awake')) return new Response(JSON.stringify({ success: true, data: { mode: 'busy', saved: true } }));
    return new Response(JSON.stringify({ ok: true, idleMinutes: 120 }));
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

const pick = async (setting: string, option: string) => {
  fireEvent.click(await screen.findByRole('combobox', { name: new RegExp(setting) }));
  fireEvent.mouseDown(screen.getByRole('option', { name: option })); // Select picks on mousedown
};

afterEach(() => vi.unstubAllGlobals());

describe('PowerMemorySection', () => {
  it('offers day-length choices and saves the minutes of the one picked', async () => {
    const fetchFn = mockServer();
    render(<PowerMemorySection />);
    fireEvent.click(await screen.findByRole('combobox', { name: /Sleep idle sessions/ }));
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels.slice(-4)).toEqual(['After 1 day idle', 'After 2 days idle', 'After 3 days idle', 'After 7 days idle']);
    fireEvent.mouseDown(screen.getByRole('option', { name: 'After 2 days idle' })); // Select picks on mousedown
    await waitFor(() =>
      expect(fetchFn).toHaveBeenLastCalledWith('/api/session-sleep-setting', expect.objectContaining({ method: 'PUT', body: '{"idleMinutes":2880}' })),
    );
  });

  it('saves the keep-awake choice, and puts the old one back when the save fails', async () => {
    const fetchFn = mockServer();
    const { unmount } = render(<PowerMemorySection />);
    await pick('Keep this computer awake', 'Always, while AASC runs');
    await waitFor(() => expect(fetchFn).toHaveBeenLastCalledWith('/api/config/keep-awake', expect.objectContaining({ method: 'POST', body: '{"mode":"always"}' })));
    unmount();
    mockServer({ refuse: true });
    render(<PowerMemorySection />);
    await pick('Keep this computer awake', 'Off');
    expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t save. Try again.');
    expect(screen.getByRole('combobox', { name: /Keep this computer awake/ })).toHaveTextContent('While an agent is busy');
  });

  it('shows nothing on another device', async () => {
    const fetchFn = mockServer({ remote: true });
    const { container } = render(<PowerMemorySection />);
    await waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2));
    expect(container).toBeEmptyDOMElement();
  });
});
