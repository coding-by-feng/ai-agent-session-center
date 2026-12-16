import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import EverySessionToolsSetting from './EverySessionToolsSetting';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

function mockFetch(answers: Array<{ ok: boolean; body?: unknown }>) {
  const fn = vi.fn();
  for (const a of answers) fn.mockResolvedValueOnce({ ok: a.ok, status: a.ok ? 200 : 404, json: async () => a.body });
  vi.stubGlobal('fetch', fn);
  return fn;
}

afterEach(() => vi.unstubAllGlobals());

describe('EverySessionToolsSetting', () => {
  it('shows the saved switch, on by default', async () => {
    mockFetch([{ ok: true, body: { ok: true, enabled: true } }]);
    render(<EverySessionToolsSetting />);
    const box = await screen.findByRole('checkbox', { name: /every session/i });
    await waitFor(() => expect(box).not.toBeDisabled());
    expect(box).toBeChecked();
  });

  it('saves on toggle, applying from the next session (no restart note)', async () => {
    const fetchFn = mockFetch([
      { ok: true, body: { ok: true, enabled: true } },
      { ok: true, body: { ok: true, enabled: false } },
    ]);
    render(<EverySessionToolsSetting />);
    const box = await screen.findByRole('checkbox', { name: /every session/i });
    await waitFor(() => expect(box).not.toBeDisabled());
    fireEvent.click(box);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(fetchFn).toHaveBeenLastCalledWith('/api/every-session-setting', expect.objectContaining({ method: 'PUT', body: '{"enabled":false}' }));
    expect(screen.queryByText(/restart/i)).toBeNull();
  });

  it('renders nothing on a device the Mac answers 404', async () => {
    mockFetch([{ ok: false }]);
    const { container } = render(<EverySessionToolsSetting />);
    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });

  it('offers how far each session reaches, and saves the choice', async () => {
    const fetchFn = mockFetch([
      { ok: true, body: { ok: true, enabled: true, reach: 'project' } },
      { ok: true, body: { ok: true, enabled: true, reach: 'all' } },
    ]);
    render(<EverySessionToolsSetting />);
    expect(await screen.findByRole('radio', { name: 'Its project' })).toBeChecked();
    fireEvent.click(screen.getByRole('radio', { name: 'Every session' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Every session' })).toBeChecked());
    expect(fetchFn).toHaveBeenLastCalledWith('/api/every-session-setting', expect.objectContaining({ method: 'PUT', body: '{"reach":"all"}' }));
  });

  it('keeps the saved reach when the save fails, and shows none while the tools are off', async () => {
    mockFetch([{ ok: true, body: { ok: true, enabled: true, reach: 'self' } }, { ok: false }]);
    const { unmount } = render(<EverySessionToolsSetting />);
    fireEvent.click(await screen.findByRole('radio', { name: 'Every session' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Itself' })).not.toBeDisabled());
    expect(screen.getByRole('radio', { name: 'Itself' })).toBeChecked();
    unmount();
    mockFetch([{ ok: true, body: { ok: true, enabled: false, reach: 'self' } }]);
    render(<EverySessionToolsSetting />);
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeDisabled());
    expect(screen.queryByRole('radio')).toBeNull();
  });
});
