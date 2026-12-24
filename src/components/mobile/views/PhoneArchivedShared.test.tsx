// PhoneArchivedShared.test.tsx — plan D12 (Dec 19 2026): a remote phone's Archived, by room, with Resume all.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));
const requestSessionResume = vi.hoisted(() => vi.fn(async (id: string) => ({ ok: id !== 'bad', message: 'Resuming' })));
vi.mock('@/lib/sessionActions', async (orig) => ({ ...(await orig<typeof import('@/lib/sessionActions')>()), requestSessionResume }));

import PhoneArchivedShared from './PhoneArchivedShared';
import { useRoomStore } from '@/stores/roomStore';
import { useFullControlStore } from '@/stores/fullControlStore';

const room = '{"id":"r1","name":"Mobile","path":"Mobile"}';
const rows = [
  { id: 'a', title: 'Release notes', project_name: 'p', archived_at: Date.now() - 3_600_000, archive_room: room },
  { id: 'b', title: 'Build', project_name: 'p', archived_at: Date.now() - 7_200_000, archive_room: room },
  { id: 'c', title: 'Loose', project_name: 'q', archived_at: Date.now(), archive_room: null },
];

function renderIt() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><PhoneArchivedShared search="" /></QueryClientProvider>);
}

beforeEach(() => {
  requestSessionResume.mockClear();
  useRoomStore.setState({ rooms: [{ id: 'r1', name: 'Mobile', sessionIds: [], collapsed: false, createdAt: 0, roomIndex: 0 }] as never });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, data: rows }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('PhoneArchivedShared', () => {
  it('groups by the room each was archived from, No room last', async () => {
    renderIt();
    const headings = (await screen.findAllByRole('heading', { level: 2 })).map((h) => h.textContent);
    expect(headings).toEqual(['Mobile · 2', 'No room · 1']);
  });

  it('Resume all resumes a room’s sessions one at a time', async () => {
    renderIt();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resume all 2 from Mobile' }));
    expect(requestSessionResume.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
  });

  it('resumes one', async () => {
    renderIt();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Resume Loose' }));
    expect(requestSessionResume.mock.calls.map((c) => c[0])).toEqual(['c']);
  });
});

// Dec 24 2026
it('Delete unlocks Full control, then asks, then deletes', async () => {
  const user = userEvent.setup();
  const ask = vi.spyOn(useFullControlStore.getState(), 'ask').mockResolvedValueOnce(false).mockResolvedValue(true);
  useFullControlStore.setState({ ask });
  renderIt();
  await user.click(await screen.findByRole('button', { name: 'Delete Build' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Delete Build' }));
  await screen.findByText('Delete this session from history?');
  await user.click(screen.getByRole('button', { name: 'Delete' }));
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/db/sessions/b', expect.objectContaining({ method: 'DELETE' })));
});
