// TerminalContainer.phone.test.tsx — the terminal on a phone (AASC-18): no
// toolbar, a key bar and compose box instead, and the server's terminal_error
// shown next to them. Desktop keeps its toolbar and gets none of it.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const platform = vi.hoisted(() => ({ isMobile: true }));
vi.mock('@/lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/platform')>()),
  useIsMobile: () => platform.isMobile,
}));
vi.mock('@/lib/deviceIdentity', () => ({ getClientId: () => 'phone', getClientLabel: () => 'iPhone' }));

const mockSendKeys = vi.fn();
const mockClearOutput = vi.fn();
// Stable across renders, as the real hook's callbacks are: TerminalContainer
// re-attaches (and resets its closed state) whenever attach/detach change.
const mockAttach = vi.fn();
const mockDetach = vi.fn();
const mockContainerRef = { current: null };
vi.mock('@/hooks/useTerminal', () => ({
  useTerminal: vi.fn(() => ({
    containerRef: mockContainerRef,
    attach: mockAttach,
    detach: mockDetach,
    terminalClosed: null,
    isFullscreen: false,
    toggleFullscreen: vi.fn(),
    sendEscape: vi.fn(),
    sendArrowUp: vi.fn(),
    sendArrowDown: vi.fn(),
    sendEnter: vi.fn(),
    sendKeys: mockSendKeys,
    pasteToTerminal: vi.fn(),
    refitTerminal: vi.fn(),
    setTheme: vi.fn(),
    handleTerminalOutput: vi.fn(),
    handleTerminalGeometry: vi.fn(),
    widthMode: 'pan',
    setWidthMode: vi.fn(),
    handleTerminalReady: vi.fn(),
    handleTerminalClosed: vi.fn(),
    handleTerminalCleared: vi.fn(),
    reparent: vi.fn(),
    scrollToBottom: vi.fn(),
    refreshOutput: vi.fn(),
    clearOutput: mockClearOutput,
    scrollPageUp: vi.fn(),
    scrollPageDown: vi.fn(),
    autoScrollEnabled: false,
    toggleAutoScroll: vi.fn(),
    readRecentText: () => ({ text: '', absBottom: 0 }),
    getXtermSelection: () => null,
    hasXtermSelection: () => false,
  })),
}));
vi.mock('./TerminalToolbar', () => ({ default: () => <div data-testid="terminal-toolbar" /> }));
vi.mock('./LocalEchoOverlay', () => ({
  default: ({ enabled }: { enabled: boolean }) => <div data-testid="local-echo" data-enabled={String(enabled)} />,
}));
vi.mock('@xterm/xterm/css/xterm.css', () => ({}));

import { useTerminal } from '@/hooks/useTerminal';
import { phoneTerminalTheme } from '@/lib/chat/phoneThemes';
import { settleLazy } from '@/__tests__/settleLazy';
import TerminalContainer from './TerminalContainer';
import { useSettingsStore } from '@/stores/settingsStore';

function fakeSocket() {
  const listeners: Array<(e: MessageEvent) => void> = [];
  const ws = {
    addEventListener: (type: string, fn: (e: MessageEvent) => void) => { if (type === 'message') listeners.push(fn); },
    removeEventListener: vi.fn(),
  } as unknown as WebSocket;
  const push = (msg: unknown) => act(() => listeners.forEach((fn) => fn({ data: JSON.stringify(msg) } as MessageEvent)));
  return { ws, push };
}

beforeEach(() => {
  vi.clearAllMocks();
  platform.isMobile = true;
});

describe('TerminalContainer on a phone', () => {
  it('labels its page scroll controls on keyboard focus', async () => {
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    await settleLazy();
    act(() => { screen.getByRole('button', { name: 'Scroll terminal up' }).focus(); });
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Scroll terminal up');
  });

  it('draws no toolbar: keys and a compose box instead', async () => {
    render(<TerminalContainer terminalId="term-1" ws={null} originSessionId="s1" controlSessionId="s1" />);
    expect(await screen.findByRole('group', { name: 'Terminal keys' })).toBeInTheDocument();
    expect(screen.queryByTestId('terminal-toolbar')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message to send to the terminal' })).toBeInTheDocument();
  });

  it('a key goes straight to the terminal', async () => {
    render(<TerminalContainer terminalId="term-1" ws={null} originSessionId="s1" controlSessionId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Choose 1' }));
    expect(mockSendKeys).toHaveBeenCalledWith('1');
  });

  it('shows the server\'s terminal_error for this terminal by the compose box', async () => {
    const { ws, push } = fakeSocket();
    render(<TerminalContainer terminalId="term-1" ws={ws} originSessionId="s1" controlSessionId="s1" />);
    await screen.findByRole('textbox', { name: 'Message to send to the terminal' });
    push({ type: 'terminal_error', terminalId: 'term-other', error: 'not mine' });
    expect(screen.queryByRole('alert')).toBeNull();
    push({ type: 'terminal_error', terminalId: 'term-1', error: 'A phone can type only while the agent is running' });
    expect(screen.getByRole('alert')).toHaveTextContent('A phone can type only while the agent is running');
  });

  it('the terminal actions sheet clears output only after its confirm', async () => {
    render(<TerminalContainer terminalId="term-1" ws={null} originSessionId="s1" controlSessionId="s1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal actions' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Clear output…' }));
    expect(mockClearOutput).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Clear output' }));
    expect(mockClearOutput).toHaveBeenCalledTimes(1);
  });

  it('offers Reconnect only for a closed terminal: on a live one it would start a second agent', async () => {
    const { ws, push } = fakeSocket();
    render(<TerminalContainer terminalId="term-1" ws={ws} originSessionId="s1" controlSessionId="s1" onReconnect={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Terminal actions' }));
    await screen.findByRole('button', { name: 'Clear output…' }); // the sheet is open
    expect(screen.queryByRole('button', { name: 'Reconnect terminal' })).toBeNull();
    push({ type: 'terminal_closed', terminalId: 'term-1', reason: 'exited' });
    expect(screen.getByRole('button', { name: 'Reconnect terminal' })).toBeInTheDocument();
  });
});

describe('TerminalContainer on a desktop', () => {
  it('keeps its toolbar and gets no phone input', async () => {
    platform.isMobile = false;
    render(<TerminalContainer terminalId="term-1" ws={null} originSessionId="s1" controlSessionId="s1" />);
    await settleLazy(() => import('@/components/mobile/PhoneTerminalInput'));
    expect(screen.getAllByTestId('terminal-toolbar').length).toBeGreaterThan(0);
    expect(screen.queryByRole('group', { name: 'Terminal keys' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Message to send to the terminal' })).toBeNull();
  });

  // Instant typing (Nov 2026): the desktop draws keys before their echo; a phone types through its compose box.
  it('draws typed keys before their echo while Instant typing is on', () => {
    platform.isMobile = false;
    useSettingsStore.setState({ instantTyping: true });
    const { unmount } = render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.getByTestId('local-echo')).toHaveAttribute('data-enabled', 'true');
    unmount();
    useSettingsStore.setState({ instantTyping: false });
    render(<TerminalContainer terminalId="term-1" ws={null} />);
    expect(screen.getByTestId('local-echo')).toHaveAttribute('data-enabled', 'false');
    useSettingsStore.setState({ instantTyping: true });
  });
});

describe('Instant typing on a phone', () => {
  it('is never drawn: the phone types through its compose box', () => {
    useSettingsStore.setState({ instantTyping: true });
    render(<TerminalContainer terminalId="term-1" ws={null} originSessionId="s1" controlSessionId="s1" />);
    expect(screen.queryByTestId('local-echo')).toBeNull();
  });
});

it('uses the local phone palette for the AI popup, including a live change', async () => {
  const saved = useSettingsStore.getState().themeName;
  localStorage.setItem('terminal-theme', 'github-dark');
  try {
    useSettingsStore.setState({ themeName: 'warm' });
    const view = render(<TerminalContainer terminalId="term-2" ws={null} inSheet />);
    await screen.findByRole('textbox', { name: 'Message to send to the terminal' });
    expect(useTerminal).toHaveBeenLastCalledWith(expect.objectContaining({ palette: phoneTerminalTheme('warm') }));
    act(() => useSettingsStore.setState({ themeName: 'nord' }));
    expect(useTerminal).toHaveBeenLastCalledWith(expect.objectContaining({ palette: phoneTerminalTheme('nord') }));
    expect(localStorage.getItem('terminal-theme')).toBe('github-dark');
    view.unmount();
  } finally {
    localStorage.removeItem('terminal-theme');
    useSettingsStore.setState({ themeName: saved });
  }
});
