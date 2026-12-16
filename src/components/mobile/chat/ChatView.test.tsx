// ChatView.test.tsx — the phone chat (AASC-41): opens on the newest page, draws
// prompts / replies / folded tool rows, keeps a failure visible, pulls a queued
// prompt back into the draft, says when there is no transcript, searches with
// previous / next, reads again when the session moves, and Stop writes Esc only
// when this phone may type.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Session } from '@/types';
import type { ChatEntry, ChatPage } from '@/types/chat';
import type { ApiResult, PageCursor } from '@/lib/chat/chatApi';
import { resetFileRefCacheForTest } from '@/lib/fileRefResolve';

const fetchChatPage = vi.fn<(id: string, cursor?: PageCursor) => Promise<ApiResult<ChatPage>>>();
vi.mock('@/lib/chat/chatApi', () => ({ fetchChatPage: (id: string, cursor?: PageCursor) => fetchChatPage(id, cursor) }));

const writeTerminal = vi.fn(async () => ({ ok: true as const }));
vi.mock('@/lib/terminalCompose', async (orig) => ({
  ...(await orig<typeof import('@/lib/terminalCompose')>()),
  writeTerminal: (...args: unknown[]) => writeTerminal(...(args as [])),
}));

const baton = { mode: 'solo', holder: undefined as { label: string } | undefined };
vi.mock('@/hooks/useControlBaton', () => ({ useControlBaton: () => baton }));

const { default: ChatView } = await import('./ChatView');
const { useChatStore } = await import('@/stores/chatStore');
const { useQueueStore } = await import('@/stores/queueStore');
const { useComposerDraftStore } = await import('@/stores/composerDraftStore');
const { useWsStore } = await import('@/stores/wsStore');
const { ScreenSlotContext } = await import('../kit');
const { PEEK_OPEN_KEY, setPeekOpen, writePeekOpen } = await import('@/lib/chat/peekPreference');
const { resetStopSent } = await import('./useAgentStop');

/** This device's socket, as the terminal peek sees it: records what is sent, can push messages. */
class FakeSocket extends EventTarget {
  readyState = 1;
  sent: string[] = [];
  send(raw: string) {
    this.sent.push(raw);
  }
  push(msg: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
  }
}

function connectSocket(): FakeSocket {
  const socket = new FakeSocket();
  useWsStore.setState({ client: { getRawSocket: () => socket } as never, connected: true });
  return socket;
}

/** What the peek asked of the server for terminal term-1, in order. */
const peekRequests = (socket: FakeSocket) =>
  socket.sent.map((raw) => JSON.parse(raw) as { type: string; terminalId?: string }).filter((m) => m.terminalId === 'term-1').map((m) => m.type);

let n = 0;
const entry = (d: Record<string, unknown>): ChatEntry => ({ key: `${(n += 1) * 10}:0`, timestamp: 1_000_000 + n * 1000, ...d }) as ChatEntry;

function claudePage(): ApiResult<ChatPage> {
  return {
    ok: true,
    data: {
      entries: [
        entry({ kind: 'user', text: 'Centre the minimize bar', images: 1 }),
        entry({ kind: 'assistant', text: 'Checking the **SVG** first.' }),
        entry({ kind: 'tool_use', id: 'a', name: 'Read', input: { file_path: '/p/icons.tsx' } }),
        entry({ kind: 'tool_result', toolUseId: 'a', isError: false, output: 'svg', truncated: false }),
        entry({ kind: 'tool_use', id: 'b', name: 'Grep', input: { pattern: 'Minimize' } }),
        entry({ kind: 'tool_result', toolUseId: 'b', isError: false, output: 'Found 2 files', truncated: false }),
        entry({ kind: 'tool_use', id: 'c', name: 'Bash', input: { command: 'npm run lint' } }),
        entry({ kind: 'tool_result', toolUseId: 'c', isError: true, output: '1 error in icons.tsx', truncated: false }),
        entry({ kind: 'assistant', text: 'Fixed; npm test passes.' }),
      ],
      before: 'b0',
      after: 'a9',
      cli: 'claude',
      hasMore: false,
    },
  };
}

function session(over: Partial<Session> = {}): Session {
  return {
    sessionId: 's1',
    status: 'waiting',
    terminalId: 'term-1',
    promptHistory: [{ text: 'Centre the minimize bar', timestamp: Date.now() - 5000 }],
    toolLog: [],
    responseLog: [],
    lastActivityAt: 1,
    totalToolCalls: 3,
    subagentCount: 0,
    ...over,
  } as unknown as Session;
}

beforeEach(() => {
  localStorage.removeItem(PEEK_OPEN_KEY);
  resetStopSent();
  fetchChatPage.mockReset();
  writeTerminal.mockClear();
  baton.mode = 'solo';
  baton.holder = undefined;
  useChatStore.getState().clearAll();
  useQueueStore.setState({ queues: new Map() });
  useComposerDraftStore.setState({ drafts: {} });
  useWsStore.setState({ client: null, connected: false });
});

describe('ChatView', () => {
  it('opens on the newest page: prompts, replies, folded calls, a visible failure', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session()} onTerminal={() => {}} />);
    expect(await screen.findByText('Centre the minimize bar')).toBeInTheDocument();
    expect(fetchChatPage).toHaveBeenCalledWith('s1', undefined);
    expect(screen.getByText('1 image')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Read 1 file, searched once/ })).toHaveAttribute('aria-expanded', 'false');
    const failed = screen.getByRole('button', { name: /Ran npm run lint.*Failed/ });
    await userEvent.click(failed);
    expect(failed).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByLabelText('Error')).toHaveTextContent('1 error in icons.tsx');
  });

  // Dec 15 2026: Read aloud went with Cloud Voice; the answer keeps Copy.
  it('gives the answer Copy, and only the answer, with no Read aloud', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Centre the minimize bar');
    expect(screen.getAllByRole('button', { name: 'Copy this answer' })).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /Read aloud/ })).toBeNull();
  });

  it('pulls a queued prompt back into the composer draft', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 7, sessionId: 's1', text: 'then commit', position: 0, createdAt: 1 }]]]) });
    render(<ChatView session={session()} onTerminal={() => {}} />);
    expect(await screen.findByText('then commit')).toBeInTheDocument();
    expect(screen.getByText(/Queued · 1st/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Pull back the 1st queued prompt/ }));
    expect(useQueueStore.getState().queues.get('s1')).toEqual([]);
    expect(useComposerDraftStore.getState().drafts.s1).toBe('then commit');
  });

  it('shows no queued rows in the desktop Formatted view, where the QUEUE strip lists them (Dec 4 2026)', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    useQueueStore.setState({ queues: new Map([['s1', [{ id: 7, sessionId: 's1', text: 'then commit', position: 0, createdAt: 1 }]]]) });
    render(<ChatView session={session()} onTerminal={() => {}} hideQueued />);
    await screen.findByText('Centre the minimize bar');
    expect(screen.queryByText('then commit')).toBeNull();
    expect(screen.queryByText(/Queued · 1st/)).toBeNull();
  });

  // Oct 23 2026: a chat with nothing in it yet shows the session's terminal, live, so a prompt
  // sent from the phone shows what the CLI prints at once.
  /** Terminal bytes as the server sends them: UTF-8, base64. */
  const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));
  const emptyPage = (cli: ChatPage['cli']): ApiResult<ChatPage> => ({
    ok: true,
    data: { entries: [], before: null, after: null, cli, hasMore: false },
  });
  it('a shell (no CLI) shows its terminal in the chat and still offers the Terminal', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage(null));
    const onTerminal = vi.fn();
    render(<ChatView session={session()} onTerminal={onTerminal} />);
    const panel = await screen.findByTestId('chat-terminal-start');
    expect(within(panel).getByText('Terminal')).toBeInTheDocument();
    expect(within(panel).getByText('Waiting for output…')).toBeInTheDocument();
    act(() => socket.push({ type: 'terminal_output', terminalId: 'term-1', data: b64('$ ls\r\nREADME.md src\r\n') }));
    expect(await within(panel).findByText('README.md src')).toBeInTheDocument();
    await userEvent.click(within(panel).getByRole('button', { name: 'Open Terminal' }));
    expect(onTerminal).toHaveBeenCalled();
  });

  it('a Claude session whose transcript is not found yet waits for it, showing its terminal — never "a shell"', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage('claude'));
    render(<ChatView session={session()} onTerminal={() => {}} />);
    const panel = await screen.findByTestId('chat-terminal-start');
    expect(within(panel).getByText('Waiting for the conversation')).toBeInTheDocument();
    expect(screen.queryByText(/a shell or another tool/)).toBeNull();
    act(() => socket.push({ type: 'terminal_output', terminalId: 'term-1', data: b64('> which krt ticket is for 3D?\r\n● It is EE-92.\r\n') }));
    expect(await within(panel).findByText('● It is EE-92.')).toBeInTheDocument();
  });

  // Dec 11 2026: a new agent session shows a formatted start card, not the raw terminal.
  // Dec 17 2026: ready follows the Mac (out of `connecting`), not the banner, which can scroll out of the peek.
  it('a new session shows a start card: agent, version and folder from the banner, then Ready', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage('codex'));
    const { rerender } = render(<ChatView session={session({ promptHistory: [], status: 'connecting' })} onTerminal={() => {}} />);
    const card = await screen.findByTestId('chat-start-card');
    expect(within(card).getByText('Starting Codex…')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-terminal-start')).toBeNull();
    rerender(<ChatView session={session({ promptHistory: [], status: 'idle' })} onTerminal={() => {}} />);
    expect(await within(card).findByText('Ready. Send a prompt below.')).toBeInTheDocument();
    act(() => socket.push({
      type: 'terminal_output', terminalId: 'term-1',
      data: b64('>_ OpenAI Codex (v0.175.0)\r\n   ~/Documents/claude/aasc/public/website\r\n'),
    }));
    expect(await within(card).findByText('v0.175.0')).toBeInTheDocument();
    expect(within(card).getByText('~/Documents/claude/aasc/public/website')).toBeInTheDocument();
    expect(within(card).queryByText(/OpenAI Codex \(/)).toBeNull();
  });

  it('a Codex the Mac has Idle is Ready even when its banner never reached the phone', async () => {
    connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage('codex'));
    render(<ChatView session={session({ promptHistory: [], status: 'idle', projectPath: '/Users/me/Library/Application Support/x/builtin/global' })} onTerminal={() => {}} />);
    const card = await screen.findByTestId('chat-start-card');
    expect(within(card).getByText('Ready. Send a prompt below.')).toBeInTheDocument();
    expect(within(card).queryByText('Starting Codex…')).toBeNull();
  });

  it('a start-up error shows as an error with Restart, saying when AASC already retried', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage('codex'));
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ ok: true, terminalId: 'term-2' })));
    render(<ChatView
      session={session({
        promptHistory: [], status: 'idle',
        startupError: { line: 'Error: account/read failed: account/read failed: workspace routing discovery timed out (code -32603)', retried: true, at: 1 },
      })}
      onTerminal={() => {}}
    />);
    const card = await screen.findByTestId('chat-start-card');
    act(() => socket.push({ type: 'terminal_output', terminalId: 'term-1', data: b64('>_ OpenAI Codex (v0.175.0)\r\n') }));
    const alert = await within(card).findByRole('alert');
    expect(within(alert).getByText('Codex couldn’t start')).toBeInTheDocument();
    expect(within(alert).getByText('account/read failed: workspace routing discovery timed out (code -32603)')).toBeInTheDocument();
    expect(within(alert).getByText('AASC relaunched it once, and it failed again.')).toBeInTheDocument();
    await userEvent.click(within(alert).getByRole('button', { name: 'Restart session' }));
    expect(fetchSpy).toHaveBeenCalledWith('/api/sessions/s1/restart-terminal', expect.objectContaining({ method: 'POST' }));
    fetchSpy.mockRestore();
  });

  it('keeps one terminal subscription when the conversation replaces the panel', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(emptyPage('claude'));
    const view = (status: Session['status']) => <ChatView session={session({ status })} onTerminal={() => {}} />;
    const { rerender } = render(view('waiting'));
    await screen.findByTestId('chat-terminal-start');
    fetchChatPage.mockResolvedValue(claudePage());
    rerender(view('working')); // activity moves: the chat reads again and finds the transcript
    expect(await screen.findByText('Centre the minimize bar', {}, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId('chat-terminal-start')).toBeNull();
    expect(peekRequests(socket)).toEqual(['terminal_subscribe']);
  });

  it('with no terminal on this device, keeps the plain empty state', async () => {
    fetchChatPage.mockResolvedValue(emptyPage(null));
    render(<ChatView session={session({ terminalId: null } as Partial<Session>)} onTerminal={() => {}} />);
    expect(await screen.findByText('This session has no transcript')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-terminal-start')).toBeNull();
  });

  it('searches with a count and previous / next', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Centre the minimize bar');
    await userEvent.click(screen.getByRole('button', { name: 'Search this chat' }));
    const search = screen.getByRole('search');
    await userEvent.type(within(search).getByRole('searchbox'), 'npm');
    expect(within(search).getByText('0/2')).toHaveAttribute('aria-label', '0 of 2');
    await userEvent.keyboard('{Enter}');
    expect(within(search).getByText('1/2')).toHaveAttribute('aria-label', '1 of 2');
    const current = document.querySelector('[data-current]');
    expect(current).toHaveTextContent('npm run lint');
    await userEvent.click(within(search).getByRole('button', { name: 'Next match' }));
    expect(within(search).getByText('2/2')).toHaveAttribute('aria-label', '2 of 2');
    expect(document.querySelector('[data-current]')).toHaveTextContent('npm test passes');
  });

  // Oct 21 2026: the bar pulled itself down over the conversation whenever you scrolled up.
  describe('the search bar opens only when asked', () => {
    const bar = () => screen.getByTestId('chat-search');

    it('stays away while you read back from the newest', async () => {
      fetchChatPage.mockResolvedValue(claudePage());
      const { container } = render(<ChatView session={session()} onTerminal={() => {}} />);
      await screen.findByText('Centre the minimize bar');
      // Scroll well up from the newest (jsdom has no layout: give the scroller its sizes).
      const scroller = container.querySelector<HTMLElement>('[data-phone-scroll]')!;
      Object.defineProperties(scroller, {
        scrollHeight: { configurable: true, get: () => 3000 },
        clientHeight: { configurable: true, get: () => 600 },
      });
      scroller.scrollTop = 1200;
      act(() => { scroller.dispatchEvent(new Event('scroll')); });
      expect(bar()).toHaveAttribute('aria-hidden', 'true');
    });

    it('opens, focused, when the session menu asks for this session, and ✕ puts it away', async () => {
      fetchChatPage.mockResolvedValue(claudePage());
      render(<ChatView session={session()} onTerminal={() => {}} />);
      await screen.findByText('Centre the minimize bar');
      act(() => useChatStore.getState().requestSearch('another-session'));
      expect(bar()).toHaveAttribute('aria-hidden', 'true');
      act(() => useChatStore.getState().requestSearch('s1'));
      await waitFor(() => expect(bar()).not.toHaveAttribute('aria-hidden'));
      expect(document.activeElement).toBe(within(bar()).getByRole('searchbox'));
      expect(useChatStore.getState().searchRequest).toBeNull();
      await userEvent.click(within(bar()).getByRole('button', { name: 'Close search' }));
      expect(bar()).toHaveAttribute('aria-hidden', 'true');
    });

    it('takes a request made before the chat mounted (the menu switched to Chat first)', async () => {
      fetchChatPage.mockResolvedValue(claudePage());
      useChatStore.getState().requestSearch('s1');
      render(<ChatView session={session()} onTerminal={() => {}} />);
      await screen.findByText('Centre the minimize bar');
      await waitFor(() => expect(bar()).not.toHaveAttribute('aria-hidden'));
    });
  });

  it('opens a folded group, and the call in it, that a search step lands on', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Centre the minimize bar');
    await userEvent.click(screen.getByRole('button', { name: 'Search this chat' }));
    const search = screen.getByRole('search');
    await userEvent.type(within(search).getByRole('searchbox'), 'found 2');
    await userEvent.keyboard('{Enter}');
    expect(screen.getByRole('button', { name: /Read 1 file, searched once/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: /Searched “Minimize”/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByLabelText('Output').map((o) => o.textContent)).toContain('Found 2 files');
    expect(screen.getByRole('button', { name: /Read icons\.tsx/ })).toHaveAttribute('aria-expanded', 'false');
  });

  it('says an open call waits for you while the session waits for an approval', async () => {
    fetchChatPage.mockResolvedValue({ ok: true, data: { entries: [entry({ kind: 'user', text: 'clean up' }), entry({ kind: 'tool_use', id: 'z', name: 'Bash', input: { command: 'rm -rf dist' } })], before: 'b', after: 'a', cli: 'claude', hasMore: false } });
    render(<ChatView session={session({ status: 'approval' })} onTerminal={() => {}} />);
    expect(await screen.findByText('Waiting for you')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-status-strip')).toBeNull();
  });

  it('draws a command that only names a secret file by its note, with a lock and no input', async () => {
    fetchChatPage.mockResolvedValue({ ok: true, data: { entries: [
      entry({ kind: 'assistant', text: 'Checking.' }),
      entry({ kind: 'tool_use', id: 'h', name: 'Bash', input: { redacted: true, note: 'Ran a command that touches a secret file' }, secret: true }),
      entry({ kind: 'tool_result', toolUseId: 'h', isError: false, output: '[Hidden on phones: this touched a secret file]', truncated: false, secret: true }),
    ], before: 'b', after: 'a', cli: 'claude', hasMore: false } });
    render(<ChatView session={session()} onTerminal={() => {}} />);
    const row = await screen.findByRole('button', { name: /Ran a command that touches a secret file.*a secret file/ });
    await userEvent.click(row);
    expect(screen.getByText('Hidden on phones: this touched a secret file.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Input')).toBeNull();
    expect(screen.queryByText(/"note"/)).toBeNull();
  });

  it('reads what was written since when the session moves', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    const { rerender } = render(<ChatView session={session()} onTerminal={() => {}} />);
    await screen.findByText('Centre the minimize bar');
    fetchChatPage.mockResolvedValue({ ok: true, data: { entries: [entry({ kind: 'assistant', text: 'One more thing.' })], before: 'b0', after: 'a10', cli: 'claude', hasMore: false } });
    rerender(<ChatView session={session({ lastActivityAt: 2 })} onTerminal={() => {}} />);
    expect(await screen.findByText('One more thing.')).toBeInTheDocument();
    expect(fetchChatPage).toHaveBeenLastCalledWith('s1', { after: 'a9' });
  });

  it('while working: the strip, and Stop writes Esc to the terminal', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'working', toolLog: [{ tool: 'Bash', input: 'npm test', timestamp: Date.now() }] })} onTerminal={() => {}} />);
    const strip = await screen.findByTestId('chat-status-strip');
    expect(strip).toHaveTextContent('Working · Bash');
    await userEvent.click(within(strip).getByRole('button', { name: 'Stop the agent (Esc)' }));
    expect(writeTerminal).toHaveBeenCalledWith('term-1', '\x1b');
  });

  it('while compacting, even idle: the strip says so, with its trigger and time, and Stop still sends Esc', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'idle', compacting: { since: Date.now() - 23_000, trigger: 'auto' } })} onTerminal={() => {}} />);
    const strip = await screen.findByTestId('chat-status-strip');
    expect(strip).toHaveTextContent(/^Compacting context · auto · 0:2\d/);
    expect(strip).not.toHaveTextContent('Working');
    await userEvent.click(within(strip).getByRole('button', { name: 'Stop the agent (Esc)' }));
    expect(writeTerminal).toHaveBeenCalledWith('term-1', '\x1b');
  });

  it('shows no strip for a compaction whose end hook never came (stale)', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'idle', compacting: { since: Date.now() - 60 * 60_000, trigger: null } })} onTerminal={() => {}} />);
    await waitFor(() => expect(fetchChatPage).toHaveBeenCalled());
    expect(screen.queryByTestId('chat-status-strip')).toBeNull();
    expect(screen.queryByTestId('chat-compacting')).toBeNull();
  });

  it('while compacting, the conversation ends in a live Compacting row', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'working', compacting: { since: Date.now() - 23_000, trigger: 'auto' } })} onTerminal={() => {}} />);
    const row = await screen.findByTestId('chat-compacting');
    expect(row).toHaveTextContent(/^Compacting context · auto · 0:2\d/);
  });

  it('while Claude still runs its Stop hooks after the answer: the strip says Finishing up', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'waiting', stopHooksSince: Date.now() - 8_000 })} onTerminal={() => {}} />);
    const strip = await screen.findByTestId('chat-status-strip');
    expect(strip).toHaveTextContent(/^Finishing up · Stop hooks · 0:0\d/);
  });

  it('shows no strip for a finished turn once its Stop hooks are done', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'waiting', stopHooksSince: null })} onTerminal={() => {}} />);
    await waitFor(() => expect(fetchChatPage).toHaveBeenCalled());
    expect(screen.queryByTestId('chat-status-strip')).toBeNull();
  });

  describe('files named in the chat open in the Project tab', () => {
    const filesPage = (): ApiResult<ChatPage> => ({
      ok: true,
      data: {
        entries: [
          entry({ kind: 'user', text: 'write the plan to a md file' }),
          entry({ kind: 'tool_use', id: 'w', name: 'Write', input: { file_path: '/p/docs/plans/plan.md', content: '# Plan' } }),
          entry({ kind: 'tool_result', toolUseId: 'w', isError: false, output: 'File created', truncated: false }),
          entry({
            kind: 'assistant',
            text: 'The plan is in `docs/plans/plan.md`; see [the plan](docs/plans/plan.md) and `/p/reports/q3.pdf:4`. Ran `npm test`; `plan.md` alone, `/elsewhere/x.md` and [site](https://example.com) stay as they are.',
          }),
        ],
        before: 'b0',
        after: 'a9',
        cli: 'claude',
        hasMore: false,
      },
    });
    const render$ = (onOpenFile = vi.fn()) => {
      fetchChatPage.mockResolvedValue(filesPage());
      render(<ChatView session={session({ projectPath: '/p' })} onTerminal={() => {}} onOpenFile={onOpenFile} />);
      return onOpenFile;
    };
    const fileLinks = () => Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-file-link]'));

    it('makes inline code paths and relative links taps, and nothing else', async () => {
      const onOpenFile = render$();
      await screen.findByRole('link', { name: 'site' }); // the lazy Markdown has rendered
      expect(fileLinks().map((b) => b.dataset.fileLink)).toEqual(['/docs/plans/plan.md', '/docs/plans/plan.md', '/reports/q3.pdf']);
      expect(screen.getByText('npm test').closest('a')).toBeNull();
      const bare = screen.getAllByText('plan.md').filter((el) => el.tagName === 'CODE');
      expect(bare).toHaveLength(1);
      expect(bare[0].closest('a')).toBeNull();
      expect(screen.getByRole('link', { name: 'site' })).toHaveAttribute('href', 'https://example.com');
      await userEvent.click(screen.getByRole('link', { name: /^the plan\s*\(open in Project\)$/ }));
      expect(onOpenFile).toHaveBeenCalledWith('/docs/plans/plan.md', expect.objectContaining({ anchor: expect.anything() }));
      await userEvent.click(screen.getByRole('link', { name: /^\/p\/reports\/q3\.pdf:4\s*\(open in Project\)$/ }));
      expect(onOpenFile).toHaveBeenLastCalledWith('/reports/q3.pdf', expect.anything());
    });

    it('opens the file a tool wrote from its expanded row', async () => {
      const onOpenFile = render$();
      const row = (await screen.findAllByRole('button', { expanded: false })).find((b) => b.textContent?.includes('plan.md'));
      await userEvent.click(row!);
      await userEvent.click(screen.getByRole('link', { name: /^\/p\/docs\/plans\/plan\.md\s*\(open in Project\)$/ }));
      expect(onOpenFile).toHaveBeenCalledWith('/docs/plans/plan.md', expect.anything());
    });

    // Nov 18 2026 (the Exmouth Video screenshot): "Files are in `<folder>`:" then bare names in a list.
    describe('a folder, and bare names listed under it', () => {
      const listed = (): ApiResult<ChatPage> => ({
        ok: true,
        data: {
          entries: [entry({
            kind: 'assistant',
            text: 'Files are in `/p/docs`:\n\n- video-series-plan.md\n- video-series-plan.zh-CN.md\n- missing-one.md\n\nAlso see docs/guide.md and Node.js, or [site](https://example.com).',
          })],
          before: 'b0', after: 'a9', cli: 'claude', hasMore: false,
        },
      });
      const onMac: Record<string, 'file' | 'dir'> = {
        '/p/docs': 'dir', '/p/docs/video-series-plan.md': 'file', '/p/docs/video-series-plan.zh-CN.md': 'file',
      };
      const stubMac = () => vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
        const url = new URL(String(input), 'http://x');
        const path = url.searchParams.get('path') ?? '';
        if (url.pathname === '/api/files/resolve' && onMac[path]) return new Response(JSON.stringify({ absolute: path, kind: onMac[path] }), { status: 200 });
        if (url.pathname === '/api/files/search') return new Response(JSON.stringify({ results: [] }), { status: 200 });
        return new Response(JSON.stringify({ error: 'Path does not exist' }), { status: 404 });
      }));

      it('links the folder, the names found in it and a path in plain prose; the rest stays text', async () => {
        resetFileRefCacheForTest();
        stubMac();
        fetchChatPage.mockResolvedValue(listed());
        const onOpenFile = vi.fn();
        render(<ChatView session={session({ projectPath: '/p' })} onTerminal={() => {}} onOpenFile={onOpenFile} />);
        await screen.findByRole('link', { name: 'site' });
        await waitFor(() => expect(fileLinks().map((a) => [a.dataset.fileKind, a.dataset.fileLink])).toEqual([
          ['dir', '/docs'],
          ['file', '/docs/video-series-plan.md'],
          ['file', '/docs/video-series-plan.zh-CN.md'],
          ['file', '/docs/guide.md'],
        ]));
        expect(screen.getByText(/missing-one\.md/).closest('a')).toBeNull();
        expect(screen.getByText(/Node\.js/).closest('a')).toBeNull();
        await userEvent.click(screen.getByRole('link', { name: /^\/p\/docs\s*\(open in Project\)$/ }));
        expect(onOpenFile).toHaveBeenLastCalledWith('/docs', expect.objectContaining({ kind: 'dir' }));
        await userEvent.click(screen.getByRole('link', { name: /^video-series-plan\.md\s*\(open in Project\)$/ }));
        expect(onOpenFile).toHaveBeenLastCalledWith('/docs/video-series-plan.md', expect.not.objectContaining({ kind: 'dir' }));
        vi.unstubAllGlobals();
      });

      it('a folder outside the project stays text on a phone, and is a link where the chat may open it (Reader)', async () => {
        resetFileRefCacheForTest();
        vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo) => {
          const path = new URL(String(input), 'http://x').searchParams.get('path') ?? '';
          return path === '/elsewhere/notes'
            ? new Response(JSON.stringify({ absolute: path, kind: 'dir' }), { status: 200 })
            : new Response('{}', { status: 404 });
        }));
        const page = (): ApiResult<ChatPage> => ({ ok: true, data: { entries: [entry({ kind: 'assistant', text: 'Look in `/elsewhere/notes` or [site](https://example.com).' })], before: 'b0', after: 'a9', cli: 'claude', hasMore: false } });
        fetchChatPage.mockResolvedValue(page());
        const { unmount } = render(<ChatView session={session({ projectPath: '/p' })} onTerminal={() => {}} onOpenFile={vi.fn()} />);
        await screen.findByRole('link', { name: 'site' });
        await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
        expect(fileLinks()).toEqual([]);
        unmount();
        fetchChatPage.mockResolvedValue(page());
        const onOpenFile = vi.fn();
        render(<ChatView session={session({ projectPath: '/p' })} onTerminal={() => {}} onOpenFile={onOpenFile} openOutsideFiles />);
        await waitFor(() => expect(fileLinks().map((a) => a.dataset.fileLink)).toEqual(['/elsewhere/notes']));
        await userEvent.click(fileLinks()[0]);
        expect(onOpenFile).toHaveBeenLastCalledWith('/elsewhere/notes', expect.objectContaining({ kind: 'dir', outside: true }));
        vi.unstubAllGlobals();
      });
    });

    it('leaves every name plain without a way to open it', async () => {
      fetchChatPage.mockResolvedValue(filesPage());
      render(<ChatView session={session({ projectPath: '/p' })} onTerminal={() => {}} />);
      await screen.findByRole('link', { name: 'site' });
      expect(fileLinks()).toEqual([]);
      expect(screen.queryByRole('link', { name: /open in Project/ })).toBeNull();
      expect(screen.getByText(/see the plan and/)).toBeInTheDocument();
    });
  });

  it('hides the terminal’s last lines until ⌄ asks for them, and the phone remembers (Oct 19 2026)', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    const { unmount } = render(<ChatView session={session({ status: 'working' })} onTerminal={() => {}} />);
    const strip = await screen.findByTestId('chat-status-strip');
    expect(screen.queryByTestId('chat-terminal-peek')).toBeNull();
    const toggle = within(strip).getByRole('button', { name: 'Show the terminal’s last lines' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(toggle);
    expect(screen.getByTestId('chat-terminal-peek')).toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    unmount();

    render(<ChatView session={session({ status: 'working' })} onTerminal={() => {}} />);
    expect(await screen.findByTestId('chat-terminal-peek')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the terminal’s last lines' }));
    expect(screen.queryByTestId('chat-terminal-peek')).toBeNull();
  });

  it('opens the terminal from the live preview’s "Open terminal" (AASC-56)', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    const onTerminal = vi.fn();
    render(<ChatView session={session({ status: 'working' })} onTerminal={onTerminal} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Show the terminal’s last lines' }));
    await userEvent.click(await screen.findByTestId('chat-terminal-peek'));
    await userEvent.click(screen.getByRole('button', { name: 'Open terminal' }));
    expect(onTerminal).toHaveBeenCalledTimes(1);
  });

  it('stays subscribed to the terminal across turns: a status flip never re-downloads the scrollback', async () => {
    const socket = connectSocket();
    writePeekOpen(true); // the lines are on show
    fetchChatPage.mockResolvedValue(claudePage());
    const view = (status: Session['status']) => <ChatView session={session({ status })} onTerminal={() => {}} />;
    const { rerender } = render(view('working'));
    await screen.findByTestId('chat-status-strip');
    rerender(view('waiting'));
    expect(screen.queryByTestId('chat-status-strip')).toBeNull();
    // Output while the strip is down still reaches the peek.
    act(() => socket.push({ type: 'terminal_output', terminalId: 'term-1', data: btoa('npm test: 3 passed\r\n') }));
    rerender(view('approval'));
    rerender(view('working'));
    expect(await screen.findByText('npm test: 3 passed')).toBeInTheDocument();
    rerender(view('waiting'));
    rerender(view('prompting'));
    expect(peekRequests(socket)).toEqual(['terminal_subscribe']);
  });

  it('lets go of the terminal when the chat leaves the top, and when it unmounts', async () => {
    const socket = connectSocket();
    fetchChatPage.mockResolvedValue(claudePage());
    const view = (isTop: boolean) => (
      <ScreenSlotContext.Provider value={{ isTop, registerScroller: () => {} }}>
        <ChatView session={session({ status: 'working' })} onTerminal={() => {}} />
      </ScreenSlotContext.Provider>
    );
    const { rerender, unmount } = render(view(true));
    await screen.findByTestId('chat-status-strip');
    rerender(view(false));
    expect(peekRequests(socket)).toEqual(['terminal_subscribe', 'terminal_disconnect']);
    rerender(view(true));
    unmount();
    expect(peekRequests(socket)).toEqual(['terminal_subscribe', 'terminal_disconnect', 'terminal_subscribe', 'terminal_disconnect']);
  });

  it('keeps Stop off, saying who drives, while another device has control', async () => {
    baton.mode = 'spectator';
    baton.holder = { label: 'MacBook' };
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'working' })} onTerminal={() => {}} />);
    const strip = await screen.findByTestId('chat-status-strip');
    const stop = within(strip).getByRole('button', { name: 'Stop the agent (Esc)' });
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    expect(strip).toHaveTextContent('MacBook is driving');
    await userEvent.click(stop);
    expect(writeTerminal).not.toHaveBeenCalled();
  });

  it('says so when the first read fails, and tries again', async () => {
    fetchChatPage.mockResolvedValueOnce({ ok: false, status: 0, message: 'Couldn’t reach your Mac.' });
    render(<ChatView session={session()} onTerminal={() => {}} />);
    expect(await screen.findByText('Couldn’t reach your Mac.')).toBeInTheDocument();
    fetchChatPage.mockResolvedValueOnce(claudePage());
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Centre the minimize bar')).toBeInTheDocument();
  });
});

// Nov 13 2026: with the composer below, the status and Stop live in it (the chip at the
// bottom-left of its chips row, ■ beside the send button), so the chat draws no strip. The
// terminal's last lines still open above the box, from the chip. Full-screen Chat has no
// composer, so it keeps the strip (the tests above render ChatView alone, like full screen).
describe('ChatView with the composer below it', () => {
  it('draws no strip while the agent works', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    render(<ChatView session={session({ status: 'working' })} onTerminal={() => {}} composer />);
    await screen.findByText('Centre the minimize bar');
    expect(screen.queryByTestId('chat-status-strip')).toBeNull();
    expect(screen.queryByRole('button', { name: /Stop the agent/ })).toBeNull();
    expect(screen.queryByTestId('chat-terminal-peek')).toBeNull();
  });

  it('shows the terminal’s last lines above the box when the chip opens them, with the status', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    const onTerminal = vi.fn();
    render(<ChatView session={session({ status: 'working', toolLog: [{ tool: 'Bash', timestamp: Date.now() }] } as Partial<Session>)} onTerminal={onTerminal} composer />);
    await screen.findByText('Centre the minimize bar');
    act(() => setPeekOpen(true));
    const panel = await screen.findByTestId('chat-peek-panel');
    expect(panel).toHaveTextContent(/^Working · Bash/);
    await userEvent.click(within(panel).getByTestId('chat-terminal-peek'));
    await userEvent.click(within(panel).getByRole('button', { name: 'Open terminal' }));
    expect(onTerminal).toHaveBeenCalledTimes(1);
    act(() => setPeekOpen(false));
    expect(screen.queryByTestId('chat-peek-panel')).toBeNull();
  });

  it('keeps the peek closed once the turn ends, even when it was left open', async () => {
    fetchChatPage.mockResolvedValue(claudePage());
    act(() => setPeekOpen(true));
    render(<ChatView session={session()} onTerminal={() => {}} composer />);
    await screen.findByText('Centre the minimize bar');
    expect(screen.queryByTestId('chat-peek-panel')).toBeNull();
  });
});
