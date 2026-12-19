// RemoteTeamMember.test.tsx — plan Part E (Dec 20 2026): a team member's Files tab and "New session" on a team
// computer, drawn only where that computer's grant allows, and every call made through this window's own server.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import RemoteFilesTab from './RemoteFilesTab';
import RemoteComputerFrames from './RemoteComputerFrames';
import { RemoteTabBar } from './RemoteSessionTabs';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useUiStore } from '@/stores/uiStore';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import type { RemoteFrame } from '@/lib/remoteStrip';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const KEY = 'a'.repeat(64);
const FRAME: RemoteFrame = {
  id: 'studio', name: 'Studio', online: true, message: null, sharedSessions: 1, needsYou: 0,
  sessions: [{ id: 's1', title: 'API refactor', status: 'waiting', agent: 'claude', lastActivityAt: null }],
};
const row = { id: 's1', title: 'API refactor', status: 'waiting', cli: 'claude', needsYou: false, queueCount: 0, lastActivityAt: 1,
  pinned: false, proceed: false, remark: null, roomPath: null, request: null, files: 'write' };
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

let start: unknown;
let fetchMock: ReturnType<typeof vi.fn>;
let saved: unknown[];

beforeEach(() => {
  start = undefined;
  saved = [];
  useComputerControlStore.setState({ byComputer: {}, errors: {} });
  useUiStore.setState({ activeModal: null });
  useRemoteViewStore.setState({ shown: null } as never);
  // `relay` present: a session opens in this window's panel (showRemoteSession), as in the desktop app.
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open: vi.fn(), relay: {}, windowKey: () => Promise.resolve(KEY) } };
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    if (headers.get('X-AASC-Window') !== KEY) return json(404, { success: false, error: 'Not found' });
    if (url === '/api/computers/studio/sessions') {
      return json(200, { success: true, data: { level: 'act', sessions: [row], hidden: 0, ...(start ? { start } : {}) } });
    }
    if (url === '/api/computers/studio/sessions/s1/files' && init?.method === 'PUT') {
      saved.push(JSON.parse(String(init.body)));
      return json(200, { success: true, data: { path: 'README.md', size: 3 } });
    }
    if (url === '/api/computers/studio/sessions/s1/files') {
      return json(200, { success: true, data: { kind: 'folder', path: '', truncated: false, canWrite: true, entries: [
        { name: 'src', kind: 'folder', size: null }, { name: 'README.md', kind: 'file', size: 6 },
      ] } });
    }
    if (url === '/api/computers/studio/sessions/s1/files?path=README.md') {
      return json(200, { success: true, data: { kind: 'file', path: 'README.md', text: '# app\n', size: 6, canWrite: true } });
    }
    if (url === '/api/computers/studio/start' && init?.method === 'POST') {
      return json(200, { success: true, data: { sessionId: 'new-1', folder: JSON.parse(String(init.body)).folder } });
    }
    return json(404, { success: false, error: 'not-found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

describe('Files tab', () => {
  it('is in the tab bar only when the grant lets this member read files', () => {
    const { rerender } = render(<RemoteTabBar tab="terminal" onTab={() => {}} queueCount={0} />);
    expect(screen.queryByRole('tab', { name: 'Files' })).toBeNull();
    rerender(<RemoteTabBar tab="terminal" onTab={() => {}} queueCount={0} files />);
    expect(screen.getByRole('tab', { name: 'Files' })).toBeTruthy();
  });

  it('lists the project folder, opens a file and saves an edit there', async () => {
    render(<RemoteFilesTab computerId="studio" sessionId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: /README\.md/ }));
    const editor = await screen.findByRole('textbox', { name: 'Edit README.md' });
    expect((editor as HTMLTextAreaElement).value).toBe('# app\n');
    const save = screen.getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(editor, { target: { value: '# changed\n' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Saved');
    expect(saved).toEqual([{ path: 'README.md', text: '# changed\n' }]);
    // The breadcrumb goes back to the project folder.
    fireEvent.click(screen.getByRole('button', { name: 'Project' }));
    expect(await screen.findByRole('button', { name: /▸ src/ })).toBeTruthy();
  });
});

describe('New session on a team computer', () => {
  it('is offered only when the grant allows starting, in its folders, and opens the new session here', async () => {
    const { unmount } = render(<RemoteComputerFrames frames={[FRAME]} />);
    await waitFor(() => expect(useComputerControlStore.getState().byComputer.studio).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'New session on Studio' })).toBeNull();
    unmount();

    start = { folders: ['/w/app', '/w/docs'] };
    useComputerControlStore.setState({ byComputer: {}, errors: {} });
    render(<RemoteComputerFrames frames={[FRAME]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'New session on Studio' }));
    const folder = await screen.findByRole('combobox', { name: 'Folder' });
    fireEvent.change(folder, { target: { value: '/w/docs' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Agent' }), { target: { value: 'codex' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start' }));
    await waitFor(() => expect(useRemoteViewStore.getState().shown).toMatchObject({ computerId: 'studio', sessionId: 'new-1' }));
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/computers/studio/start');
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ folder: '/w/docs', agent: 'codex' });
  });
});
