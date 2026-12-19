// RemoteSessionPanel.tabs — plan Part B (Dec 19 2026): Conversation and Queue beside the terminal, and the open dialog
// answered by its id, through that computer's Peer Control as a person here, at the level it allows.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import type { RemoteRelayAPI, RemoteRelayEvent } from '@/types/electron';

const terminal = vi.hoisted(() => ({
  options: [] as Array<{ ws: unknown; remote?: boolean }>,
  attach: vi.fn(),
  detach: vi.fn(),
  output: vi.fn(),
  closed: vi.fn(),
  tap: null as import('@/hooks/useTerminal').TerminalInputTap | null,
  sendKeys: vi.fn(),
}));
vi.mock('@/hooks/useTerminal', () => ({
  useTerminal: (opts: { ws: unknown; remote?: boolean }) => {
    terminal.options.push(opts);
    return {
      containerRef: { current: null },
      attach: terminal.attach,
      detach: terminal.detach,
      focusTerminal: () => {},
      setInputTap: (t: import('@/hooks/useTerminal').TerminalInputTap | null) => { terminal.tap = t; },
      getCaretRect: () => ({ left: 100, top: 500, bottom: 518 }),
      sendKeys: terminal.sendKeys,
      handleTerminalOutput: terminal.output,
      handleTerminalReady: vi.fn(),
      handleTerminalClosed: terminal.closed,
      handleTerminalGeometry: vi.fn(),
      handleTerminalCleared: vi.fn(),
    };
  },
}));
const openWindow = vi.hoisted(() => vi.fn());
vi.mock('./openRemoteSession', () => ({ openRemoteSession: openWindow }));

import RemoteSessionPanel from './RemoteSessionPanel';
import { useRemoteViewStore } from '@/stores/remoteViewStore';
import { useComputerControlStore } from '@/stores/computerControlStore';
import { afterEach } from 'vitest';
import { waitFor, within } from '@testing-library/react';

vi.mock('@/components/ui/ToastContainer', () => ({ showToast: vi.fn() }));

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427';
const VIEW = { computerId: ID, computerName: 'Studio Mac', sessionId: 's1' };

function fakeRelay() {
  let listener: ((e: RemoteRelayEvent) => void) | null = null;
  const relay = {
    open: vi.fn(() => Promise.resolve(true)),
    close: vi.fn(() => Promise.resolve(true)),
    send: vi.fn(),
    onEvent: vi.fn((fn: (e: RemoteRelayEvent) => void) => {
      listener = fn;
      return () => { listener = null; };
    }),
  } satisfies RemoteRelayAPI;
  const emit = (e: RemoteRelayEvent) => act(() => { listener?.(e); });
  return { relay, emit };
}


beforeEach(() => {
  terminal.options = [];
  terminal.tap = null;
  vi.clearAllMocks();
  useRemoteViewStore.setState({ shown: VIEW });
});


const KEY = 'b'.repeat(64);
let level: string;
let request: unknown;
let fetchMock: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const row = () => ({
  id: 's1', title: 'Exmouth fix', status: 'approval', cli: 'claude', needsYou: true, queueCount: 1, lastActivityAt: 1,
  pinned: false, proceed: false, remark: null, roomPath: null, request,
});

beforeEach(() => {
  level = 'act';
  request = null;
  useComputerControlStore.setState({ byComputer: {}, errors: {} });
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { windowKey: () => Promise.resolve(KEY) } };
  fetchMock = vi.fn((url: string, init?: RequestInit) => {
    if (url === `/api/computers/${ID}/sessions`) return json(200, { success: true, data: { level, sessions: [row()], hidden: 0 } });
    if (url === `/api/computers/${ID}/sessions/s1`) {
      return json(200, { success: true, data: { session: { ...row(), lastPrompt: { text: 'fix the build', at: 1 }, lastAnswer: { text: 'Done: tests pass.', at: 2 }, queue: [{ id: 7, text: 'then deploy', paused: true }] } } });
    }
    if (init?.method === 'POST') return json(200, { success: true, data: { done: 'ok' } });
    return json(404, { success: false, error: 'Not found' });
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

const posts = () => fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST');

describe('RemoteSessionPanel — tabs and dialogs from that computer', () => {
  it('shows Terminal, Conversation and Queue, and reads the last turn there', async () => {
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Conversation' }));
    expect(await screen.findByText('fix the build')).toBeTruthy();
    expect(screen.getByText('Done: tests pass.')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Queue 1' })).toBeTruthy();
  });

  it('the Queue tab resumes, removes and adds through acts, at act', async () => {
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Queue 1' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe(`/api/computers/${ID}/sessions/s1/queue_pause`);
    expect(JSON.parse(String((posts()[0][1] as RequestInit).body)).args).toEqual({ itemId: 7, paused: false });
    fireEvent.change(screen.getByLabelText('Add a prompt to its queue'), { target: { value: 'and write notes' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Add' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect(posts()[1][0]).toBe(`/api/computers/${ID}/sessions/s1/queue_add`);
  });

  it('a read-only computer shows its queue with no controls', async () => {
    level = 'read';
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    fireEvent.click(await screen.findByRole('tab', { name: 'Queue 1' }));
    expect(await screen.findByText('then deploy')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    expect(screen.queryByLabelText('Add a prompt to its queue')).toBeNull();
  });

  it('answers a permission dialog by its id', async () => {
    request = { id: 'req-42', kind: 'permission', tool: 'Bash', text: 'Allow Bash(npm test)?', options: [], questions: [], canAlwaysAllow: true, canType: false };
    const { relay } = fakeRelay();
    render(<RemoteSessionPanel view={VIEW} relay={relay} />);
    const card = await screen.findByRole('group', { name: 'Its open dialog' });
    expect(card).toHaveTextContent('Allow Bash(npm test)?');
    fireEvent.click(within(card).getByRole('button', { name: 'Yes, always' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0][0]).toBe(`/api/computers/${ID}/sessions/s1/answer`);
    expect(JSON.parse(String((posts()[0][1] as RequestInit).body)).args).toEqual({ requestId: 'req-42', choice: 'allow_always' });
  });
});
