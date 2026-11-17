/**
 * After a reconnect the terminal asks only for what it has not seen (Nov 2026).
 *
 * Every new socket used to mean "send the whole scrollback again": up to the ring's megabyte per open
 * terminal on each blip of a slow link, and the scrollback then held that megabyte twice. The server now
 * names the stream and the position its bytes start at (`terminal_ready`), the hook counts what arrives,
 * and a resubscribe of the SAME xterm on a new socket carries that position. Anything that gives the
 * terminal a new copy (a fresh xterm, Refresh, a clear) asks for everything, as before.
 *
 * The real hook and a real xterm, as in useTerminal.wsSubscribeRace.test.ts.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useTerminal } from './useTerminal';

beforeAll(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
  class NoopObserver {
    observe() { /* noop */ }
    unobserve() { /* noop */ }
    disconnect() { /* noop */ }
  }
  (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver ??= NoopObserver;
  (globalThis as unknown as { IntersectionObserver?: unknown }).IntersectionObserver ??= NoopObserver;
});

function openSocket() {
  return { readyState: 1, send: vi.fn() } as unknown as WebSocket;
}

function sizedContainer() {
  const div = document.createElement('div');
  document.body.appendChild(div);
  Object.defineProperty(div, 'offsetWidth', { value: 400, configurable: true });
  Object.defineProperty(div, 'offsetHeight', { value: 200, configurable: true });
  return div;
}

const subscribes = (ws: WebSocket) => (ws.send as ReturnType<typeof vi.fn>).mock.calls
  .map((c) => JSON.parse(String(c[0])) as Record<string, unknown>)
  .filter((m) => m.type === 'terminal_subscribe');

async function attached(terminalId: string) {
  const ws = openSocket();
  const hook = renderHook(({ ws }) => useTerminal({ ws }), { initialProps: { ws } });
  act(() => { hook.result.current.containerRef.current = sizedContainer(); });
  await act(async () => {
    hook.result.current.attach(terminalId);
    await new Promise((r) => setTimeout(r, 300));
  });
  return { ws, ...hook };
}

describe('useTerminal — resuming a terminal after a reconnect', () => {
  it('asks for everything the first time', async () => {
    const { ws } = await attached('term-resume-1');
    expect(subscribes(ws)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-1' }]);
  });

  it('resubscribes on a new socket with the stream and the position it reached, counting base64 and binary output alike', async () => {
    const { result, rerender } = await attached('term-resume-2');
    act(() => {
      result.current.handleTerminalReady('term-resume-2', { stream: 'abc123', offset: 100 });
      result.current.handleTerminalOutput('term-resume-2', btoa('hello')); // 5 bytes
      result.current.handleTerminalOutput('term-resume-2', new Uint8Array([27, 91, 65])); // 3 bytes
      result.current.handleTerminalOutput('some-other-terminal', btoa('not counted'));
    });
    const ws2 = openSocket();
    rerender({ ws: ws2 });
    expect(subscribes(ws2)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-2', resume: { stream: 'abc123', offset: 108 } }]);
  });

  it('asks for everything from a server that names no stream (an older one)', async () => {
    const { result, rerender } = await attached('term-resume-3');
    act(() => {
      result.current.handleTerminalReady('term-resume-3');
      result.current.handleTerminalOutput('term-resume-3', btoa('hello'));
    });
    const ws2 = openSocket();
    rerender({ ws: ws2 });
    expect(subscribes(ws2)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-3' }]);
  });

  it('asks for everything when Refresh repaints from the server, then resumes from the new position', async () => {
    const { ws, result, rerender } = await attached('term-resume-4');
    act(() => {
      result.current.handleTerminalReady('term-resume-4', { stream: 's1', offset: 50 });
      result.current.handleTerminalOutput('term-resume-4', btoa('abc'));
      result.current.refreshOutput();
    });
    expect(subscribes(ws).at(-1)).toEqual({ type: 'terminal_subscribe', terminalId: 'term-resume-4' });
    act(() => {
      result.current.handleTerminalReady('term-resume-4', { stream: 's1', offset: 10 });
      result.current.handleTerminalOutput('term-resume-4', btoa('abcd'));
    });
    const ws2 = openSocket();
    rerender({ ws: ws2 });
    expect(subscribes(ws2)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-4', resume: { stream: 's1', offset: 14 } }]);
  });

  it('offers no position after the terminal was cleared: the old stream is gone', async () => {
    const { result, rerender } = await attached('term-resume-5');
    act(() => {
      result.current.handleTerminalReady('term-resume-5', { stream: 's1', offset: 0 });
      result.current.handleTerminalOutput('term-resume-5', btoa('abc'));
      result.current.handleTerminalCleared('term-resume-5');
    });
    const ws2 = openSocket();
    rerender({ ws: ws2 });
    expect(subscribes(ws2)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-5' }]);
  });

  it('ignores a position that is not one', async () => {
    const { result, rerender } = await attached('term-resume-6');
    act(() => {
      result.current.handleTerminalReady('term-resume-6', { stream: '', offset: 5 });
      result.current.handleTerminalReady('term-resume-6', { stream: 's', offset: -1 });
      result.current.handleTerminalReady('term-resume-6', { stream: 's', offset: 1.5 });
    });
    const ws2 = openSocket();
    rerender({ ws: ws2 });
    expect(subscribes(ws2)).toEqual([{ type: 'terminal_subscribe', terminalId: 'term-resume-6' }]);
  });
});
