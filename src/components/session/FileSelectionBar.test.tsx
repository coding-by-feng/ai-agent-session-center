// The chosen-files bar (Dec 16 2026, VPS file management P2): each action sends the right batch, a clash keeps both,
// failures are named, and the choice ends after a move, rename or trash.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const toast = vi.fn();
vi.mock('@/components/ui/ToastContainer', () => ({ showToast: (...a: unknown[]) => toast(...a) }));

import FileSelectionBar from './FileSelectionBar';

let fetchMock: ReturnType<typeof vi.fn>;
const answer = (results: unknown[]) => { fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true, results }))); };
const sent = () => fetchMock.mock.calls.map((c) => [c[0], JSON.parse(String((c[1] as RequestInit).body))]);

beforeEach(() => {
  toast.mockClear();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const setup = (paths: string[]) => {
  const onClear = vi.fn();
  const onChanged = vi.fn();
  render(<FileSelectionBar root="/p" paths={paths} onClear={onClear} onChanged={onChanged} />);
  return { onClear, onChanged };
};

describe('FileSelectionBar', () => {
  it('shows nothing with nothing chosen; counts what is chosen, an item inside a chosen folder only once', () => {
    setup([]);
    expect(screen.queryByRole('toolbar')).toBeNull();
    cleanup();
    setup(['/src', '/src/a.ts', '/b.txt']);
    expect(screen.getByText('2 chosen')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
  });

  it('moves into a typed folder, keeping both on a clash, then ends the choice', async () => {
    answer([{ ok: true }, { ok: true }]);
    const { onClear, onChanged } = setup(['/a.txt', '/src/b.txt']);
    fireEvent.click(screen.getByRole('button', { name: 'Move…' }));
    fireEvent.change(screen.getByLabelText('Move to folder'), { target: { value: 'docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Move' }));
    await waitFor(() => expect(onClear).toHaveBeenCalled());
    expect(sent()).toEqual([['/api/files/move', {
      root: '/p', exists: 'rename', items: [{ from: '/a.txt', to: '/docs/a.txt' }, { from: '/src/b.txt', to: '/docs/b.txt' }],
    }]]);
    expect(onChanged).toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('Moved 2', 'success', 3000);
  });

  it('renames one item in its own folder; a name with / is refused before anything is sent', async () => {
    answer([{ ok: true }]);
    const { onClear } = setup(['/src/a.ts']);
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    const input = screen.getByLabelText('New name');
    expect(input).toHaveValue('a.ts');
    fireEvent.change(input, { target: { value: 'x/y' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('New name'), { target: { value: 'b.ts' } });
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => expect(onClear).toHaveBeenCalled());
    expect(sent()[0][1]).toMatchObject({ items: [{ from: '/src/a.ts', to: '/src/b.ts' }] });
  });

  it('trash names what failed and keeps the choice so it can be tried again', async () => {
    answer([{ path: '/a.txt', ok: true }, { path: '/b.txt', ok: false, error: 'Not found' }]);
    const { onClear } = setup(['/a.txt', '/b.txt']);
    fireEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Moved to the trash: 1 · 1 failed: b.txt (Not found)', 'error', 8000));
    expect(onClear).not.toHaveBeenCalled();
    expect(sent()).toEqual([['/api/files/trash', { root: '/p', paths: ['/a.txt', '/b.txt'] }]]);
  });

  it('copy keeps the choice; Escape in the field closes it without sending', async () => {
    answer([{ ok: true }]);
    const { onClear } = setup(['/a.txt']);
    fireEvent.click(screen.getByRole('button', { name: 'Copy…' }));
    fireEvent.keyDown(screen.getByLabelText('Copy to folder'), { key: 'Escape' });
    expect(screen.queryByLabelText('Copy to folder')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Copied 1', 'success', 3000));
    expect(onClear).not.toHaveBeenCalled();
  });
});
