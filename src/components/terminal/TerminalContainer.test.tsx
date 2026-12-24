import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';

import TerminalContainer from './TerminalContainer';
import { useSessionStore } from '@/stores/sessionStore';

// Mock the useTerminal hook
const mockAttach = vi.fn();
const mockDetach = vi.fn();
const mockToggleFullscreen = vi.fn();
const mockSendEscape = vi.fn();
const mockRefitTerminal = vi.fn();
const mockSetTheme = vi.fn();
const mockHandleTerminalOutput = vi.fn();
const mockHandleTerminalReady = vi.fn();
const mockHandleTerminalClosed = vi.fn();
const mockReparent = vi.fn();
const mockScrollToBottom = vi.fn();
const mockClearOutput = vi.fn();
const mockHandleTerminalCleared = vi.fn();
const mockContainerRef = { current: null };
const mockFocusTerminal = vi.fn();
const mockSearchAddon = {
  findNext: vi.fn(), findPrevious: vi.fn(), clearDecorations: vi.fn(),
  onDidChangeResults: vi.fn(() => ({ dispose: vi.fn() })),
};
let mockSelection: string | null = null;
const mockClearSelection = vi.fn();
let mockIsFullscreen = false;
/** What the terminal calls on ⌘F (useTerminal's key handler). */
let findRequest: (() => void) | undefined;

vi.mock('@/hooks/useTerminal', () => ({
  useTerminal: (opts: { onFindRequest?: () => void }) => {
    findRequest = opts.onFindRequest;
    return {
    containerRef: mockContainerRef,
    attach: mockAttach,
    detach: mockDetach,
    isAttached: false,
    isFullscreen: mockIsFullscreen,
    toggleFullscreen: mockToggleFullscreen,
    sendEscape: mockSendEscape,
    refitTerminal: mockRefitTerminal,
    setTheme: mockSetTheme,
    handleTerminalOutput: mockHandleTerminalOutput,
    handleTerminalReady: mockHandleTerminalReady,
    handleTerminalClosed: mockHandleTerminalClosed,
    handleTerminalCleared: mockHandleTerminalCleared,
    clearOutput: mockClearOutput,
    reparent: mockReparent,
    scrollToBottom: mockScrollToBottom,
    getSearchAddon: () => mockSearchAddon,
    focusTerminal: mockFocusTerminal,
    getTerminal: () => null,
    getXtermSelection: () => mockSelection,
    clearXtermSelection: mockClearSelection,
    activeTerminalId: 'term-1',
    };
  },
}));

// Mock TerminalToolbar
vi.mock('./TerminalToolbar', () => ({
  default: ({
    onFullscreen,
    onSendEscape,
    onReconnect,
    showReconnect,
    onClearOutput,
    onRestart,
    restartPending,
    onToggleSearch,
    searchOpen,
    onToggleReader,
  }: {
    onFullscreen: () => void;
    onSendEscape: () => void;
    onReconnect?: () => void;
    showReconnect?: boolean;
    onClearOutput?: () => void;
    onRestart?: () => void;
    restartPending?: boolean;
    onToggleSearch?: () => void;
    searchOpen?: boolean;
    onToggleReader?: () => void;
  }) => (
    <div data-testid="terminal-toolbar">
      <button data-testid="escape-btn" onClick={onSendEscape}>ESC</button>
      <button data-testid="fullscreen-btn" onClick={onFullscreen}>Fullscreen</button>
      {onClearOutput && <button data-testid="clear-btn" onClick={onClearOutput}>Clear</button>}
      {onRestart && <button data-testid="restart-btn" onClick={onRestart} disabled={restartPending}>Restart</button>}
      {onToggleReader && <button data-testid="reader-btn" onClick={onToggleReader}>Formatted</button>}
      {onToggleSearch && <button data-testid="search-btn" aria-pressed={!!searchOpen} onClick={onToggleSearch}>Find</button>}
      {showReconnect && onReconnect && (
        <button data-testid="reconnect-btn" onClick={onReconnect}>Reconnect</button>
      )}
    </div>
  ),
}));

// Mock xterm CSS
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
// The Formatted view itself (lazy): a stand-in is enough to see it come and go.
vi.mock('./TerminalReader', () => ({ default: () => <div data-testid="terminal-reader" /> }));
vi.mock('./TerminalCommandMenu', () => ({ default: () => null }));

describe('TerminalContainer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('the find button opens the find bar over the terminal, seeded with a one-line selection, and closes it', () => {
    mockSelection = '  BatchMode  ';
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.queryByTestId('terminal-search-bar')).toBeNull();
    act(() => { screen.getAllByTestId('search-btn')[0].click(); });
    expect(screen.getByTestId('terminal-search-bar')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Find in terminal' })).toHaveValue('BatchMode');
    expect(screen.getAllByTestId('search-btn')[0]).toHaveAttribute('aria-pressed', 'true');
    act(() => { screen.getAllByTestId('search-btn')[0].click(); });
    expect(screen.queryByTestId('terminal-search-bar')).toBeNull();
    expect(mockFocusTerminal).toHaveBeenCalled();
    mockSelection = null;
  });

  it('⌘F on an open bar only refocuses it: the addon\'s selected match never overwrites a regex', () => {
    mockSelection = null;
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    act(() => { findRequest?.(); });
    const field = screen.getByRole('textbox', { name: 'Find in terminal' });
    fireEvent.change(field, { target: { value: 'err\\w+' } });
    fireEvent.click(screen.getByRole('button', { name: 'Use regular expression' }));
    mockSelection = 'errors'; // what the addon selected for the current match
    act(() => { findRequest?.(); });
    expect(screen.getByRole('textbox', { name: 'Find in terminal' })).toHaveValue('err\\w+');
    expect(screen.getByRole('button', { name: 'Use regular expression' })).toHaveAttribute('aria-pressed', 'true');
    mockSelection = null;
  });

  it('keeps the query and toggles when the terminal goes fullscreen (the bar remounts there)', () => {
    mockSelection = null;
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    act(() => { findRequest?.(); });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in terminal' }), { target: { value: 'ECONNRESET' } });
    fireEvent.click(screen.getByRole('button', { name: 'Match case' }));
    const before = screen.getByRole('textbox', { name: 'Find in terminal' });
    mockIsFullscreen = true;
    try {
      // memo(TerminalContainer) ignores a same-props rerender: a state change re-renders it.
      fireEvent.click(screen.getByRole('button', { name: 'Use regular expression' }));
      expect(screen.getAllByTestId('terminal-search-bar')).toHaveLength(1);
      const after = screen.getByRole('textbox', { name: 'Find in terminal' });
      expect(after).not.toBe(before); // really remounted, in the fullscreen overlay
      expect(after).toHaveValue('ECONNRESET');
      expect(screen.getByRole('button', { name: 'Match case' })).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByRole('button', { name: 'Use regular expression' })).toHaveAttribute('aria-pressed', 'true');
    } finally {
      mockIsFullscreen = false;
    }
  });

  it('closing drops the match the addon left selected, and reopening brings the last query back', () => {
    mockSelection = null;
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    act(() => { findRequest?.(); });
    fireEvent.change(screen.getByRole('textbox', { name: 'Find in terminal' }), { target: { value: 'ssh' } });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Find in terminal' }), { key: 'Escape' });
    expect(screen.queryByTestId('terminal-search-bar')).toBeNull();
    expect(mockClearSelection).toHaveBeenCalledTimes(1);
    expect(mockFocusTerminal).toHaveBeenCalled();
    act(() => { findRequest?.(); });
    expect(screen.getByRole('textbox', { name: 'Find in terminal' })).toHaveValue('ssh');
  });

  it('a multi-line selection does not become the query', () => {
    mockSelection = 'line one\nline two';
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    act(() => { screen.getAllByTestId('search-btn')[0].click(); });
    expect(screen.getByRole('textbox', { name: 'Find in terminal' })).toHaveValue('');
    mockSelection = null;
  });

  it('shows placeholder when no terminalId', () => {
    render(<TerminalContainer terminalId={null} ws={null} />);
    expect(screen.getByText(/No terminal attached/)).toBeInTheDocument();
  });

  // TerminalContainer mounts the toolbar TWICE by design: the inline one, and a
  // second copy inside the fullscreen overlay portal. That overlay stays mounted
  // and is toggled with `display` (TerminalContainer.tsx:632) so the xterm
  // element is never orphaned by unmounting the portal while it lives inside it.
  // Queries here therefore match all copies and assert on the inline one.
  it('renders toolbar and container when terminalId is set', () => {
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.getAllByTestId('terminal-toolbar')[0]).toBeInTheDocument();
    expect(screen.queryByText(/No terminal attached/)).not.toBeInTheDocument();
  });

  it('calls attach when terminalId changes', () => {
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(mockAttach).toHaveBeenCalledWith('term-1');
  });

  it('calls detach when terminalId becomes null', () => {
    const { rerender } = render(<TerminalContainer terminalId="term-1" ws={null} />);
    rerender(<TerminalContainer terminalId={null} ws={null} />);
    expect(mockDetach).toHaveBeenCalled();
  });

  it('does not show reconnect button by default', () => {
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.queryByTestId('reconnect-btn')).not.toBeInTheDocument();
  });

  it('shows reconnect button when showReconnect is true', () => {
    const onReconnect = vi.fn();
    render(
      <TerminalContainer
        terminalId="term-1"
        ws={null}
        showReconnect
        onReconnect={onReconnect}
      />,
    );
    expect(screen.getAllByTestId('reconnect-btn')[0]).toBeInTheDocument();
  });

  // Both toolbar copies (inline and the fullscreen overlay's) offer it.
  it('offers Clear output on both toolbars', () => {
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    const buttons = screen.getAllByTestId('clear-btn');
    expect(buttons).toHaveLength(2);
    buttons[1].click();
    expect(mockClearOutput).toHaveBeenCalledTimes(1);
  });

  it('offers Restart on both toolbars only when the host supplies a handler', () => {
    const { unmount } = render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.queryAllByTestId('restart-btn')).toHaveLength(0);
    unmount();

    const onRestart = vi.fn();
    render(<TerminalContainer terminalId="term-1" ws={null} onRestart={onRestart} />);
    const buttons = screen.getAllByTestId('restart-btn');
    expect(buttons).toHaveLength(2);
    buttons[1].click();
    expect(onRestart).toHaveBeenCalledTimes(1);
  });

  it('hands restartPending to BOTH toolbars, so the double-click protection survives the pass-through', () => {
    render(<TerminalContainer terminalId="term-1" ws={null} onRestart={vi.fn()} restartPending />);
    const buttons = screen.getAllByTestId('restart-btn');
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button).toBeDisabled();
  });

  it("hands the server's terminal_cleared to the terminal", () => {
    const mockWs = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as WebSocket;
    render(<TerminalContainer terminalId="term-1" ws={mockWs} />);
    const handler = (mockWs.addEventListener as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => c[0] === 'message')?.[1] as (e: MessageEvent) => void;
    handler({ data: JSON.stringify({ type: 'terminal_cleared', terminalId: 'term-1' }) } as MessageEvent);
    expect(mockHandleTerminalCleared).toHaveBeenCalledWith('term-1');
  });

  it('hands a binary output frame to the terminal as its bytes, and terminal_ready with its stream position', () => {
    const mockWs = { addEventListener: vi.fn(), removeEventListener: vi.fn() } as unknown as WebSocket;
    render(<TerminalContainer terminalId="term-1" ws={mockWs} />);
    const handler = (mockWs.addEventListener as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => c[0] === 'message')?.[1] as (e: MessageEvent) => void;
    const id = [...'term-1'].map((c) => c.charCodeAt(0));
    handler({ data: new Uint8Array([1, id.length, ...id, 104, 105]).buffer } as MessageEvent);
    const [terminalId, bytes] = mockHandleTerminalOutput.mock.calls.at(-1) as [string, Uint8Array];
    expect(terminalId).toBe('term-1');
    expect(Array.from(bytes)).toEqual([104, 105]);
    handler({ data: JSON.stringify({ type: 'terminal_ready', terminalId: 'term-1', stream: 'abc', offset: 7, mode: 'tail' }) } as MessageEvent);
    expect(mockHandleTerminalReady).toHaveBeenCalledWith('term-1', expect.objectContaining({ stream: 'abc', offset: 7 }));
  });

  it('listens for WS terminal messages', () => {
    const mockWs = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as WebSocket;

    render(<TerminalContainer terminalId="term-1" ws={mockWs} />);
    expect(mockWs.addEventListener).toHaveBeenCalledWith('message', expect.any(Function));
  });

  it('turning the Formatted view off puts the caret back in the live terminal (Dec 4 2026)', async () => {
    localStorage.removeItem('aasc.terminalReader.s-reader');
    useSessionStore.setState({
      sessions: new Map([['s-reader', { sessionId: 's-reader', terminalId: 'term-1', status: 'idle', cliSource: 'codex' } as never]]),
    });
    render(<TerminalContainer terminalId="term-1" ws={null} controlSessionId="s-reader" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('terminal-reader')).toBeNull(); // Terminal by default (Dec 17 2026)
    act(() => { screen.getAllByTestId('reader-btn')[0].click(); });
    expect(await screen.findByTestId('terminal-reader')).toBeInTheDocument(); // on only once clicked
    expect(localStorage.getItem('aasc.terminalReader.s-reader')).toBe('1');
    mockFocusTerminal.mockClear();
    act(() => { screen.getAllByTestId('reader-btn')[0].click(); });
    expect(screen.queryByTestId('terminal-reader')).toBeNull();
    await act(async () => { await new Promise((r) => requestAnimationFrame(() => r(null))); });
    expect(mockFocusTerminal).toHaveBeenCalled();
    useSessionStore.setState({ sessions: new Map() });
  });

  it('a terminal keeps its view when its session id changes under it (Dec 10 / Dec 17 2026)', async () => {
    for (const id of ['s-old', 's-new', 's-other']) localStorage.removeItem(`aasc.terminalReader.${id}`);
    const row = (sessionId: string, terminalId: string) => [sessionId, { sessionId, terminalId, status: 'idle', cliSource: 'codex' } as never] as const;
    useSessionStore.setState({ sessions: new Map([row('s-old', 'term-1'), row('s-new', 'term-1'), row('s-other', 'term-2')]) });
    const { rerender } = render(<TerminalContainer terminalId="term-1" ws={null} controlSessionId="s-old" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('terminal-reader')).toBeNull();
    act(() => { screen.getAllByTestId('reader-btn')[0].click(); });
    expect(await screen.findByTestId('terminal-reader')).toBeInTheDocument();
    // Same terminal, new session id (a re-key): the clicked Formatted view stays, and is kept for the new id.
    rerender(<TerminalContainer terminalId="term-1" ws={null} controlSessionId="s-new" />);
    expect(await screen.findByTestId('terminal-reader')).toBeInTheDocument();
    await waitFor(() => expect(localStorage.getItem('aasc.terminalReader.s-new')).toBe('1'));
    // Another card's terminal reads its own choice: nothing clicked, so Terminal.
    rerender(<TerminalContainer terminalId="term-2" ws={null} controlSessionId="s-other" />);
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('terminal-reader')).toBeNull();
    expect(localStorage.getItem('aasc.terminalReader.s-other')).toBeNull();
    useSessionStore.setState({ sessions: new Map() });
  });

  it('🔍 in the Formatted view opens the chat\'s search, not the hidden terminal bar (Dec 4 2026)', async () => {
    const { useChatStore } = await import('@/stores/chatStore');
    useChatStore.setState({ searchRequest: null });
    localStorage.setItem('aasc.terminalReader.s-find', '1');
    useSessionStore.setState({
      sessions: new Map([['s-find', { sessionId: 's-find', terminalId: 'term-1', status: 'idle', cliSource: 'codex' } as never]]),
    });
    render(<TerminalContainer terminalId="term-1" ws={null} controlSessionId="s-find" />);
    expect(await screen.findByTestId('terminal-reader')).toBeInTheDocument();
    const find = screen.getAllByTestId('search-btn')[0];
    act(() => { find.click(); });
    await waitFor(() => expect(useChatStore.getState().searchRequest).toEqual({ sessionId: 's-find' }));
    expect(find).toHaveAttribute('aria-pressed', 'false'); // never lit over nothing
    useChatStore.setState({ searchRequest: null });
    useSessionStore.setState({ sessions: new Map() });
  });
});
