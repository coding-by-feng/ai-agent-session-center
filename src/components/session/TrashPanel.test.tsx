// A project's trash (Dec 16 2026): lists what was trashed, restores one or all, and empties only on a second press.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

import TrashPanel from './TrashPanel';
import { formatBytes, TRASH_MODAL_ID } from '@/lib/fileOpsApi';
import { useUiStore } from '@/stores/uiStore';

let fetchMock: ReturnType<typeof vi.fn>;
const items = [
  { id: '11111111-1111-1111-1111-111111111111', path: '/a.txt', isDir: false, size: 2048, at: 2 },
  { id: '22222222-2222-2222-2222-222222222222', path: '/src', isDir: true, size: 10, at: 1 },
];

beforeEach(() => {
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).startsWith('/api/files/trash?')) return new Response(JSON.stringify({ ok: true, items }));
    if (url === '/api/files/trash/empty') return new Response(JSON.stringify({ ok: true, removed: 2 }));
    return new Response(JSON.stringify({ ok: true, results: [{ ok: true }] }));
  });
  vi.stubGlobal('fetch', fetchMock);
  useUiStore.getState().openModal(TRASH_MODAL_ID);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useUiStore.getState().closeModal(); });

describe('TrashPanel', () => {
  it('lists the items with size, restores one, and empties only after a second press', async () => {
    const onChanged = vi.fn();
    render(<TrashPanel root="/p" onChanged={onChanged} />);
    expect(await screen.findByText('/src/')).toBeInTheDocument();
    expect(screen.getAllByText(/2\.0 KB/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Restore /a.txt' }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith('/api/files/trash/restore', expect.objectContaining({ body: JSON.stringify({ root: '/p', ids: [items[0].id] }) }));

    fireEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
    expect(fetchMock).not.toHaveBeenCalledWith('/api/files/trash/empty', expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Remove for good?' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/files/trash/empty', expect.objectContaining({ body: JSON.stringify({ root: '/p' }) })));
  });

  it('formatBytes', () => {
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(4.2 * 1024 ** 2)).toBe('4.2 MB');
    expect(formatBytes(30 * 1024 ** 3)).toBe('30 GB');
  });
});
