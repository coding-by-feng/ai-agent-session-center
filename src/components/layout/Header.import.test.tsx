// Header.import.test.tsx — importing a workspace replaces the open one (Jan 2 2027): it asks first while agents run,
// says so when the server refuses, and never empties the workspace for a file with nothing in it.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { useSessionStore } from '@/stores/sessionStore';
import { useUiStore } from '@/stores/uiStore';
import type { Session } from '@/types';

const ws = vi.hoisted(() => ({ importSnapshot: vi.fn(), loadFromConfig: vi.fn() }));
const toast = vi.hoisted(() => vi.fn());
vi.mock('@/lib/workspaceSnapshot', async (original) => ({ ...(await original<object>()), ...ws }));
vi.mock('@/components/ui/ToastContainer', () => ({ default: () => null, showToast: toast }));
vi.mock('./MemoryChip', () => ({ default: () => null }));
vi.mock('./DevicePresenceChip', () => ({ default: () => null }));

import Header from './Header';

const open = (...list: Array<[string, string]>) => useSessionStore.setState({
  sessions: new Map(list.map(([id, status]) => [id, { sessionId: id, title: id, status } as Session])),
});
const load = async () => {
  render(<MemoryRouter><Header /></MemoryRouter>);
  fireEvent.click(screen.getByTitle('Import workspace'));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /Load from AASC config/ })); });
};
const saved = (n: number) => ({ version: 1, rooms: [], sessions: Array.from({ length: n }, (_, i) => ({ originalSessionId: `s${i}` })) });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
  toast.mockClear();
  ws.importSnapshot.mockReset().mockResolvedValue({ created: 2, failed: 0, failedTitles: [] });
  ws.loadFromConfig.mockReset().mockResolvedValue(saved(2));
  act(() => { useUiStore.getState().closeModal(); open(); });
});

describe('importing a workspace', () => {
  it('goes straight ahead when nothing runs', async () => {
    open(['old', 'ended']);
    await load();
    expect(ws.importSnapshot).toHaveBeenCalledTimes(1);
  });
  it('asks before it closes open sessions, and Cancel leaves them alone', async () => {
    open(['a', 'working'], ['b', 'idle'], ['old', 'ended']);
    await load();
    expect(ws.importSnapshot).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog').textContent).toMatch(/open now: 2\. Importing closes them.*saved ones \(2\)/);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(ws.importSnapshot).not.toHaveBeenCalled();
  });
  it('imports once after a yes', async () => {
    open(['a', 'working']);
    await load();
    const yes = screen.getByRole('button', { name: 'Close them and import' });
    await act(async () => { fireEvent.click(yes); fireEvent.click(yes); });
    await waitFor(() => expect(ws.importSnapshot).toHaveBeenCalledTimes(1));
    expect(ws.importSnapshot.mock.calls[0][1].replaceConfirmed).toBe(true); // the server lets a confirmed replace through
  });
  it('says so when the server refuses', async () => {
    ws.importSnapshot.mockResolvedValue({ created: 0, failed: 0, failedTitles: [], refused: 3 });
    await load();
    expect(toast).toHaveBeenCalledWith(expect.stringMatching(/^Not imported: sessions are still open here \(3\)/), 'warning');
  });
  it('touches nothing for a save without sessions', async () => {
    ws.loadFromConfig.mockResolvedValue(saved(0));
    await load();
    expect(ws.importSnapshot).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('That workspace has no sessions in it.', 'warning');
  });
  it('closes its menu on Escape', () => {
    render(<MemoryRouter><Header /></MemoryRouter>);
    fireEvent.click(screen.getByTitle('Import workspace'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByText('IMPORT WORKSPACE')).toBeNull();
  });
});
