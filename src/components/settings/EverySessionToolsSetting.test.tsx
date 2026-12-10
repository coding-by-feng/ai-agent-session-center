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
});
