// RemoteComputerFrames.actions.test.tsx — plan Part B (Dec 19 2026): another computer's shared session is acted on in
// place, as a person here, at the level that computer's owner set for people: Proceed (ask), pin (act), kill (manage,
// asked first, naming the computer). Every call goes to this window's own server with its launch key.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import RemoteComputerFrames from './RemoteComputerFrames';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { useUiStore } from '@/stores/uiStore';
import { useRemoteRailStore } from '@/stores/remoteRailStore';
import type { RemoteFrame } from '@/lib/remoteStrip';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const KEY = 'a'.repeat(64);
const FRAME: RemoteFrame = {
  id: 'studio', name: 'Studio', online: true, message: null, sharedSessions: 1, needsYou: 0,
  sessions: [{ id: 's1', title: 'API refactor', status: 'waiting', agent: 'claude', lastActivityAt: null }],
};
const row = (over: Record<string, unknown> = {}) => ({
  id: 's1', title: 'API refactor', status: 'waiting', cli: 'claude', needsYou: false, queueCount: 0, lastActivityAt: 1,
  pinned: false, proceed: true, remark: null, roomPath: null, request: null, ...over,
});

let level: string;
/** What the other computer holds: a pin there is read back on the next list. */
let pinned: boolean;
let fetchMock: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));

beforeEach(() => {
  level = 'act';
  pinned = false;
  useComputerControlStore.setState({ byComputer: {}, errors: {} });
  useUiStore.setState({ activeModal: null, frameGroupFolds: new Set(), sessionSortMode: 'room', cardDisplayMode: 'card', navPosition: 'left', maximized: false, pinnedRoomFlat: true });
  useRemoteRailStore.setState({ computerId: null, rooms: new Set(), projects: new Set(), killing: null });
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open: vi.fn(), windowKey: () => Promise.resolve(KEY) } };
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === '/api/computers/studio/sessions') return json(200, { success: true, data: { level, sessions: [row({ pinned })], hidden: 0 } });
    if (url.startsWith('/api/computers/studio/sessions/s1/') && init?.method === 'POST') {
      if (url.endsWith('/pin')) pinned = JSON.parse(String(init.body)).args.pinned;
      return json(200, { success: true, data: { done: 'ok' } });
    }
    return json(404, { success: false, error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

describe('RemoteComputerFrames — acting on another computer’s card', () => {
  // Dec 31 2026. An older window reads the same answer as `manage`.
  it('says Full control and offers a new session in any folder where that computer gave it', async () => {
    fetchMock.mockImplementation((url: string) => (url === '/api/computers/studio/sessions'
      ? json(200, { success: true, data: { level: 'manage', full: true, start: { folders: 'any' }, sessions: [row({ files: 'write' })], hidden: 0 } })
      : json(404, { success: false, error: 'Not found' })));
    render(<RemoteComputerFrames frames={[FRAME]} vertical />);
    expect(await screen.findByText('Full control')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'New session on Studio' }));
    expect(await screen.findByRole('textbox', { name: 'Folder' })).toHaveAttribute('placeholder', '~/Documents/project');
  });

  it('is the list’s own card: two lines on the rail, its buttons beside the opener', async () => {
    level = 'manage';
    pinned = true;
    render(<RemoteComputerFrames frames={[FRAME]} vertical />);
    const pin = (await screen.findAllByRole('button', { name: 'Unpin API refactor on Studio' }))[0];
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    const open = screen.getByTestId('remote-card-s1');
    expect(open.className).toContain('sessionTabCardCompact');
    expect(open.querySelector('[class*="railSummary"]')).toHaveTextContent('Asks you to proceed');
    expect(open.contains(pin)).toBe(false);
  });

  it('reads what that computer allows with this launch’s key, and draws Proceed and pin, not kill, at act', async () => {
    render(<RemoteComputerFrames frames={[FRAME]} />);
    expect(await screen.findByRole('button', { name: 'Pin API refactor on Studio' })).toBeTruthy();
    // A real button beside the opener, so the keyboard reaches it; a second click while it asks sends nothing.
    const proceed = screen.getByRole('button', { name: 'Proceed API refactor on Studio' });
    fireEvent.click(proceed);
    fireEvent.click(proceed);
    await waitFor(() => expect(posts().map(([url]) => url)).toEqual(['/api/computers/studio/sessions/s1/proceed']));
    expect(screen.queryByRole('button', { name: 'Kill API refactor on Studio' })).toBeNull();
    expect(screen.getByTestId('remote-frame-studio')).toHaveTextContent('Allows changes');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>)['X-AASC-Window']).toBe(KEY);
  });

  it('pin sends one act with a write key, and shows pinned at once', async () => {
    render(<RemoteComputerFrames frames={[FRAME]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pin API refactor on Studio' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    const [url, init] = posts()[0] as [string, RequestInit];
    expect(url).toBe('/api/computers/studio/sessions/s1/pin');
    const body = JSON.parse(String(init.body));
    expect(body.args).toEqual({ pinned: true });
    expect(body.key).toMatch(/^w-[0-9a-f-]{36}$/);
    expect((await screen.findByRole('button', { name: 'Unpin API refactor on Studio' })).getAttribute('aria-pressed')).toBe('true');
  });

  it('a watch-only computer gets no controls on its cards', async () => {
    level = 'read';
    render(<RemoteComputerFrames frames={[FRAME]} />);
    await waitFor(() => expect(screen.getByTestId('remote-frame-studio')).toHaveTextContent('Watch only'));
    expect(screen.queryByRole('button', { name: /^(Pin|Unpin|Kill) / })).toBeNull();
  });

  it('kill asks first, naming the computer, and only then sends it', async () => {
    level = 'manage';
    render(<RemoteComputerFrames frames={[FRAME]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Kill API refactor on Studio' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Kill API refactor on Studio?');
    expect(posts()).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Kill' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe('/api/computers/studio/sessions/s1/kill');
  });

  it('a computer reached only over plain HTTP says so and stays watch-only', async () => {
    fetchMock.mockImplementation(() => json(403, { success: false, error: 'insecure' }));
    render(<RemoteComputerFrames frames={[FRAME]} />);
    await waitFor(() => expect(screen.getByTestId('remote-frame-studio')).toHaveTextContent('Watch only: needs Tailscale or HTTPS'));
    expect(screen.queryByRole('button', { name: /^(Pin|Unpin|Kill) / })).toBeNull();
  });

  it('a window without the key (a browser) never asks', async () => {
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { open: vi.fn() } };
    render(<RemoteComputerFrames frames={[FRAME]} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('watch only: the P tells, and a click on it opens the session instead of answering', async () => {
    level = 'read';
    render(<RemoteComputerFrames frames={[FRAME]} />);
    fireEvent.click(await screen.findByTestId('session-tab-proceed'));
    expect(screen.queryByRole('button', { name: /^Proceed / })).toBeNull();
    await waitFor(() => expect(screen.getByTestId('remote-frame-studio')).toHaveTextContent('Watch only'));
    expect(posts()).toHaveLength(0);
  });

  it('puts a pin back when that computer refuses it', async () => {
    const answer = fetchMock.getMockImplementation() as (url: string, init?: RequestInit) => Promise<Response>;
    fetchMock.mockImplementation((url: string, init?: RequestInit) =>
      (init?.method === 'POST' ? json(403, { success: false, error: 'not-allowed' }) : answer(url, init)));
    render(<RemoteComputerFrames frames={[FRAME]} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Pin API refactor on Studio' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(await screen.findByRole('button', { name: 'Pin API refactor on Studio' })).toHaveAttribute('aria-pressed', 'false');
  });
});
