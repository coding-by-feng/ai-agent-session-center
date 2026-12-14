import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useWsStore } from '@/stores/wsStore';
import { holdTerminal, releaseTerminal } from '@/lib/terminalSocketHolds';
import { useTerminalPeek } from './useTerminalPeek';

function fakeSocket() {
  return { readyState: 1, send: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
}

const sent = (ws: ReturnType<typeof fakeSocket>) => ws.send.mock.calls.map(([raw]) => JSON.parse(raw as string).type);

function useSocket(ws: ReturnType<typeof fakeSocket>) {
  useWsStore.setState({ client: { getRawSocket: () => ws } as never, connected: true });
}

describe('useTerminalPeek on a socket the xterm shares (desktop Formatted view)', () => {
  beforeEach(() => vi.restoreAllMocks());

  it('neither subscribes nor disconnects while the xterm holds the terminal', () => {
    const ws = fakeSocket();
    useSocket(ws);
    const xterm = {};
    holdTerminal(ws, 'term-1', xterm);
    const { unmount } = renderHook(() => useTerminalPeek('term-1', true, true));
    unmount();
    // Closing the Formatted view used to send terminal_disconnect here and cut the xterm off (Dec 3 2026).
    expect(sent(ws)).toEqual([]);
    expect(releaseTerminal(ws, 'term-1', xterm)).toBe(true);
  });

  it('subscribes and disconnects on its own when nobody else holds the terminal (the phone)', () => {
    const ws = fakeSocket();
    useSocket(ws);
    const { unmount } = renderHook(() => useTerminalPeek('term-2', true, true));
    expect(sent(ws)).toEqual(['terminal_subscribe']);
    unmount();
    expect(sent(ws)).toEqual(['terminal_subscribe', 'terminal_disconnect']);
  });
});
