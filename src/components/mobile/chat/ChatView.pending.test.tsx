// Dec 14 2026: a prompt sent from the composer shows in the chat at once, in the Formatted view
// even when it was queued (that view hides queue rows), and gives way to its transcript row.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import type { Session } from '@/types';
import type { ChatEntry, ChatPage } from '@/types/chat';
import type { ApiResult, PageCursor } from '@/lib/chat/chatApi';

const fetchChatPage = vi.fn<(id: string, cursor?: PageCursor) => Promise<ApiResult<ChatPage>>>();
vi.mock('@/lib/chat/chatApi', () => ({ fetchChatPage: (id: string, cursor?: PageCursor) => fetchChatPage(id, cursor) }));
vi.mock('@/hooks/useControlBaton', () => ({ useControlBaton: () => ({ mode: 'solo' }) }));

const { default: ChatView } = await import('./ChatView');
const { useChatStore } = await import('@/stores/chatStore');
const { useQueueStore } = await import('@/stores/queueStore');
const { usePendingSendStore } = await import('@/stores/pendingSendStore');

const session = (over: Partial<Session> = {}) => ({
  sessionId: 's1', status: 'working', terminalId: 'term-1', promptHistory: [], toolLog: [], responseLog: [],
  lastActivityAt: 1, totalToolCalls: 0, subagentCount: 0, ...over,
}) as unknown as Session;

const page = (entries: ChatEntry[]): ApiResult<ChatPage> => ({
  ok: true,
  data: { entries, before: null, after: 'c1', hasOlder: false, cli: 'claude' } as unknown as ChatPage,
});
const old: ChatEntry = { kind: 'assistant', key: '1:0', timestamp: 1000, text: 'Earlier answer' } as ChatEntry;

beforeEach(() => {
  fetchChatPage.mockReset();
  useChatStore.getState().clearAll();
  useQueueStore.setState({ queues: new Map() });
  usePendingSendStore.setState({ sends: {} });
});

describe('ChatView: a prompt you just sent', () => {
  it('shows at once as "Sending…", and the transcript row takes its place without a duplicate', async () => {
    fetchChatPage.mockResolvedValue(page([old]));
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Earlier answer');
    act(() => { usePendingSendStore.getState().add('s1', { id: 'phone-1', text: 'fix the bug', images: 0 }); });
    expect(screen.getByText('fix the bug')).toBeInTheDocument();
    expect(screen.getByText('Sending…')).toBeInTheDocument();

    fetchChatPage.mockResolvedValue(page([old, { kind: 'user', key: '2:0', timestamp: Date.now(), text: 'fix the bug' } as ChatEntry]));
    await act(async () => { await useChatStore.getState().refresh('s1'); });
    await waitFor(() => expect(screen.queryByText('Sending…')).not.toBeInTheDocument());
    expect(screen.getAllByText('fix the bug')).toHaveLength(1);
    await waitFor(() => expect(usePendingSendStore.getState().sends.s1).toHaveLength(0));
  });

  it('goes once the queue holds it: the agent didn’t take it', async () => {
    fetchChatPage.mockResolvedValue(page([old]));
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Earlier answer');
    act(() => { usePendingSendStore.getState().add('s1', { id: 'phone-1', text: 'then run the tests', images: 0 }); });
    expect(screen.getByText('then run the tests')).toBeInTheDocument();
    act(() => useQueueStore.setState({ queues: new Map([['s1', [{ id: 7, text: 'then run the tests', position: 0, send: { id: 'phone-1', state: 'not-taken', at: 1 } } as never]]]) }));
    await waitFor(() => expect(screen.queryByText('then run the tests')).toBeNull());
    expect(usePendingSendStore.getState().sends.s1).toHaveLength(0);
  });

  it('asks the Mac about a bubble left from before, and drops it when it went nowhere', async () => {
    fetchChatPage.mockResolvedValue(page([old]));
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ success: true, data: { key: 'phone-1', state: 'failed' } }) })));
    usePendingSendStore.getState().add('s1', { id: 'phone-1', text: 'left behind', images: 0 });
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await waitFor(() => expect(usePendingSendStore.getState().sends.s1).toHaveLength(0));
    expect(screen.queryByText('left behind')).toBeNull();
    vi.unstubAllGlobals();
  });
});
