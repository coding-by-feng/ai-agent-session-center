// An open session's commands are on the phone before the first "/" (Dec 27 2026).
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WARM_DELAY_MS, useWarmCommands } from './usePhoneCommandIndex';

let asked: string[];
beforeEach(() => {
  vi.useFakeTimers();
  asked = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { asked.push(url); return new Response('{"entries":[]}'); }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const commands = () => asked.filter((u) => u.startsWith('/api/commands'));
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe('useWarmCommands', () => {
  it('asks once, a moment after the session opens', async () => {
    renderHook(() => useWarmCommands('claude', '/warm', true));
    await wait(WARM_DELAY_MS - 1);
    expect(commands()).toHaveLength(0);
    await wait(1);
    expect(commands()).toEqual(['/api/commands?cli=claude&projectPath=%2Fwarm']);
  });

  it('asks nothing for a shell, a covered screen, or a session left at once', async () => {
    renderHook(() => useWarmCommands(null, '/w2', true));
    renderHook(() => useWarmCommands('codex', '/w2', false));
    renderHook(() => useWarmCommands('claude', '/w2', true)).unmount();
    await wait(WARM_DELAY_MS * 2);
    expect(commands()).toHaveLength(0);
  });
});
