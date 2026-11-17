// useTerminalPeek.test.tsx — the chat's terminal preview reads output whichever way it travels: base64 in a
// JSON message (an older server) or a binary frame (Nov 2026, lib/terminalFrame.ts).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useTerminalPeek } from './useTerminalPeek';
import { useWsStore } from '@/stores/wsStore';

type Handler = (e: MessageEvent) => void;

function fakeSocket() {
  const handlers: Handler[] = [];
  const socket = {
    readyState: 1,
    send: vi.fn(),
    addEventListener: (type: string, fn: Handler) => { if (type === 'message') handlers.push(fn); },
    removeEventListener: vi.fn(),
  };
  const push = (data: unknown) => act(() => { handlers.forEach((fn) => fn({ data } as MessageEvent)); });
  return { socket, push };
}

function frame(terminalId: string, text: string): ArrayBuffer {
  const id = [...terminalId].map((c) => c.charCodeAt(0));
  return new Uint8Array([1, id.length, ...id, ...new TextEncoder().encode(text)]).buffer;
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  useWsStore.setState({ client: null, connected: false });
});

function mount() {
  const { socket, push } = fakeSocket();
  useWsStore.setState({ client: { getRawSocket: () => socket } as never, connected: true });
  const hook = renderHook(() => useTerminalPeek('term-1', true, true));
  const lines = () => { act(() => { vi.advanceTimersByTime(300); }); return hook.result.current; };
  return { socket, push, lines };
}

describe('useTerminalPeek', () => {
  it('shows output sent as base64 in a JSON message', () => {
    const { push, lines } = mount();
    push(JSON.stringify({ type: 'terminal_output', terminalId: 'term-1', data: btoa('first line\r\nsecond line') }));
    expect(lines().join('\n')).toContain('second line');
  });

  it('shows output sent as a binary frame', () => {
    const { push, lines } = mount();
    push(frame('term-1', 'from a frame\r\nlast line'));
    expect(lines().join('\n')).toContain('from a frame');
    expect(lines().join('\n')).toContain('last line');
  });

  it('ignores another terminal\'s output, in either form', () => {
    const { push, lines } = mount();
    push(frame('term-2', 'not mine'));
    push(JSON.stringify({ type: 'terminal_output', terminalId: 'term-2', data: btoa('nor this') }));
    expect(lines().join('\n')).not.toContain('not mine');
    expect(lines().join('\n')).not.toContain('nor this');
  });
});
