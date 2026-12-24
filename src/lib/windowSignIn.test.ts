// src/lib/windowSignIn.test.ts — the app window's own sign-in is shared and capped (Dec 24 2026 security review):
// a socket that keeps answering 4001 must not mint a session token per reconnect.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const KEY = 'k'.repeat(64);

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { windowKey: () => Promise.resolve(KEY) } };
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as unknown as { electronAPI?: unknown }).electronAPI;
});

function okServer() {
  return vi.fn(async () => new Response(JSON.stringify({ success: true, expiresIn: 3600 })));
}

describe('windowSignIn', () => {
  it('shares one request between callers that ask at the same time', async () => {
    const fetchMock = okServer();
    vi.stubGlobal('fetch', fetchMock);
    const { windowSignIn } = await import('./windowSignIn');
    const results = await Promise.all([windowSignIn(), windowSignIn(), windowSignIn()]);
    expect(results).toEqual([3600, 3600, 3600]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('makes at most 3 sign-ins a minute, then answers null until the minute has passed', async () => {
    const fetchMock = okServer();
    vi.stubGlobal('fetch', fetchMock);
    const { windowSignIn } = await import('./windowSignIn');
    for (let i = 0; i < 3; i++) expect(await windowSignIn()).toBe(3600);
    expect(await windowSignIn()).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(60_001);
    expect(await windowSignIn()).toBe(3600);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
