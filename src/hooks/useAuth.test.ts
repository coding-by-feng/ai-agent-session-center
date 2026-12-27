import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { authFetch, getAuthToken } from './useAuth';
import { clearLocalStorage } from '../__tests__/setup';

describe('useAuth utilities', () => {
  beforeEach(() => {
    clearLocalStorage();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('getAuthToken', () => {
    it('returns null when no token stored', () => {
      expect(getAuthToken()).toBe(null);
    });

    it('returns stored token', () => {
      localStorage.setItem('auth_token', 'test-token-123');
      expect(getAuthToken()).toBe('test-token-123');
    });
  });

  describe('authFetch', () => {
    it('adds Authorization header when token exists', async () => {
      localStorage.setItem('auth_token', 'my-token');

      const mockFetch = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', mockFetch);

      await authFetch('/api/sessions');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [, init] = mockFetch.mock.calls[0];
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer my-token');
    });

    it('does not add Authorization header when no token', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', mockFetch);

      await authFetch('/api/sessions');

      expect(mockFetch).toHaveBeenCalledTimes(1);
      const [, init] = mockFetch.mock.calls[0];
      // init should be undefined or have no Authorization header
      if (init?.headers) {
        const headers = new Headers(init.headers);
        expect(headers.has('Authorization')).toBe(false);
      }
    });

    it('does not override existing Authorization header', async () => {
      localStorage.setItem('auth_token', 'my-token');

      const mockFetch = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', mockFetch);

      await authFetch('/api/sessions', {
        headers: { Authorization: 'Bearer custom-token' },
      });

      const [, init] = mockFetch.mock.calls[0];
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer custom-token');
    });

    it('passes through other init options', async () => {
      const mockFetch = vi.fn().mockResolvedValue(new Response('ok'));
      vi.stubGlobal('fetch', mockFetch);

      await authFetch('/api/sessions', { method: 'POST', body: '{}' });

      const [url, init] = mockFetch.mock.calls[0];
      expect(url).toBe('/api/sessions');
      expect(init.method).toBe('POST');
      expect(init.body).toBe('{}');
    });
  });
});

// ---------------------------------------------------------------------------
// Periodic re-login regression.
//
// The session lives in an HttpOnly cookie that JS cannot read, so
// `getStoredToken()` is always null. Two places required it anyway: the
// refresh was never SCHEDULED (gated on a stored token), and `doRefreshToken`
// returned early before sending the request. The token then hit its absolute
// 1-hour TTL and the next status check bounced the user to the login screen —
// the periodic password prompt.
//
// These drive the real hook through its real timer rather than calling the
// private helper, because "is a refresh scheduled at all" is the half that
// actually broke and is only observable from the outside.
// ---------------------------------------------------------------------------
describe('useAuth — silent refresh keeps a cookie-only session alive', () => {
  const REFRESH_DELAY_MS = 3600 * 1000 - 5 * 60 * 1000; // TTL minus buffer

  function mockAuthServer(refreshBody: Record<string, unknown>) {
    return vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) {
        // The real shape when a password is set and the cookie is valid.
        return new Response(JSON.stringify({ passwordRequired: true, authenticated: true }));
      }
      if (String(url).includes('/api/auth/refresh')) {
        return new Response(JSON.stringify(refreshBody));
      }
      return new Response('{}');
    });
  }

  beforeEach(() => {
    clearLocalStorage();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('SCHEDULES and SENDS a refresh even with no token in localStorage', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    // Deliberately empty — this is the real state, since login only ever set
    // an HttpOnly cookie.
    expect(localStorage.getItem('auth_token')).toBeNull();

    const mockFetch = mockAuthServer({ success: true, expiresIn: 3600 });
    vi.stubGlobal('fetch', mockFetch);

    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.needsLogin).toBe(false);

    await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1000); });

    const refreshed = mockFetch.mock.calls.some((c) => String(c[0]).includes('/api/auth/refresh'));
    expect(refreshed).toBe(true);        // was never even attempted before
    expect(result.current.needsLogin).toBe(false); // and must not bounce to login
  });

  it('accepts a refresh response that carries NO token field', async () => {
    // The server sets the rotated token as an HttpOnly cookie and responds
    // `{ success, expiresIn }`. Requiring `data.token` made every refresh
    // read as a failure.
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const mockFetch = mockAuthServer({ success: true, expiresIn: 3600 });
    vi.stubGlobal('fetch', mockFetch);

    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1000); });

    expect(result.current.needsLogin).toBe(false);
  });
  it('honors a hosted session’s remaining lifetime on status and subsequent refreshes', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    let refreshes = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) return new Response(JSON.stringify({ passwordRequired: true, authenticated: true, expiresIn: 90 }));
      refreshes++;
      return new Response(JSON.stringify({ success: true, expiresIn: 60 }));
    }));
    renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(refreshes).toBe(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(refreshes).toBe(2);
  });

  it('DOES force re-login when the server genuinely rejects the refresh', async () => {
    // The failure path must still work — otherwise an expired session would
    // silently keep pretending it is authenticated.
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const mockFetch = vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) {
        return new Response(JSON.stringify({ passwordRequired: true, authenticated: true }));
      }
      return new Response(JSON.stringify({ error: 'Token expired' }), { status: 401 });
    });
    vi.stubGlobal('fetch', mockFetch);

    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(REFRESH_DELAY_MS + 1000); });

    expect(result.current.needsLogin).toBe(true);
  });
});

describe('useAuth — the phone app keeps no token in web storage (AASC-22)', () => {
  const APP_UA = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148 AASC-Mobile/1 (ios)';

  function loginServer() {
    return vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) {
        return new Response(JSON.stringify({ passwordRequired: true, authenticated: false }));
      }
      if (String(url).includes('/api/auth/login')) {
        return new Response(JSON.stringify({ success: true, token: 'session-token', expiresIn: 3600 }));
      }
      return new Response('{}');
    });
  }

  async function logIn() {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    vi.stubGlobal('fetch', loginServer());
    const { result } = renderHook(() => useAuth());
    await act(async () => { await result.current.login('pw'); });
    return result;
  }

  beforeEach(() => {
    clearLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('logs in inside the app without writing the token to localStorage', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(APP_UA);
    const result = await logIn();
    expect(result.current.needsLogin).toBe(false);
    expect(localStorage.getItem('auth_token')).toBeNull();
  });

  it('still stores it in a browser (the desktop behaviour is unchanged)', async () => {
    await logIn();
    expect(localStorage.getItem('auth_token')).toBe('session-token');
  });
});

// Oct 28 2026: the login screen shows tries left and a countdown, so the hook passes the
// server's numbers through instead of only its sentence.
describe('useAuth — wrong passwords and the block', () => {
  function server(status: Record<string, unknown>, login: { status: number; body: Record<string, unknown> }) {
    return vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) return new Response(JSON.stringify(status));
      if (String(url).includes('/api/auth/login')) return new Response(JSON.stringify(login.body), { status: login.status });
      return new Response('{}');
    });
  }

  // Inside act(): an earlier block loads React under fake timers, so React's scheduler holds a
  // dead setTimeout and only act() flushes the status check's update.
  async function mount(fetchMock: ReturnType<typeof server>) {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    vi.stubGlobal('fetch', fetchMock);
    const hook = renderHook(() => useAuth());
    for (let i = 0; i < 50 && hook.result.current.loading; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    expect(hook.result.current.loading).toBe(false);
    return hook.result;
  }

  beforeEach(() => {
    clearLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns the tries left with a wrong password', async () => {
    const { act } = await import('@testing-library/react');
    const result = await mount(server(
      { passwordRequired: true, authenticated: false },
      { status: 401, body: { error: 'Wrong password', attemptsLeft: 2 } },
    ));
    let answer: Awaited<ReturnType<typeof result.current.login>> | undefined;
    await act(async () => { answer = await result.current.login('nope'); });
    expect(answer).toEqual({ success: false, error: 'Wrong password', attemptsLeft: 2 });
  });

  it('returns the seconds left of a block', async () => {
    const { act } = await import('@testing-library/react');
    const result = await mount(server(
      { passwordRequired: true, authenticated: false },
      { status: 429, body: { error: 'Too many wrong passwords. Try again in 15 minutes.', retryAfter: 900 } },
    ));
    let answer: Awaited<ReturnType<typeof result.current.login>> | undefined;
    await act(async () => { answer = await result.current.login('nope'); });
    expect(answer).toEqual({ success: false, error: 'Too many wrong passwords. Try again in 15 minutes.', retryAfter: 900 });
  });

  it('carries a block already running when the page loads', async () => {
    const result = await mount(server(
      { passwordRequired: true, authenticated: false, lockedFor: 640 },
      { status: 429, body: {} },
    ));
    expect(result.current.needsLogin).toBe(true);
    expect(result.current.lockedFor).toBe(640);
  });
});

describe('useAuth — fingerprint / face sign-in (Dec 18 2026)', () => {
  beforeEach(() => { vi.useRealTimers(); clearLocalStorage(); sessionStorage.clear(); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('reads `passkeys` from the status, and a password sign-in marks the tab for the one-time offer', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const { recentPasswordSignIn } = await import('@/lib/passkeyClient');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) return new Response(JSON.stringify({ passwordRequired: true, authenticated: false, passkeys: true }));
      return new Response(JSON.stringify({ success: true, expiresIn: 3600 }));
    }));
    const { result } = renderHook(() => useAuth());
    // As in 'wrong passwords and the block': React's scheduler needs act() here.
    for (let i = 0; i < 50 && result.current.loading; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    expect(result.current.needsLogin).toBe(true);
    expect(result.current.passkeys).toBe(true);
    await act(async () => { await result.current.login('Tr1cky-pass'); });
    expect(result.current.needsLogin).toBe(false);
    expect(recentPasswordSignIn()).toBe(true);
  });

  it('a passkey sign-in that fails on the server keeps the login screen and does not mark the offer', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const { recentPasswordSignIn } = await import('@/lib/passkeyClient');
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/auth/status')) return new Response(JSON.stringify({ passwordRequired: true, authenticated: false, passkeys: true }));
      return new Response(JSON.stringify({ success: false, error: 'No passkey for this address yet.', code: 'NONE' }), { status: 404 });
    }));
    const { result } = renderHook(() => useAuth());
    // As in 'wrong passwords and the block': React's scheduler needs act() here.
    for (let i = 0; i < 50 && result.current.loading; i++) {
      await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    }
    expect(result.current.needsLogin).toBe(true);
    let outcome: Awaited<ReturnType<typeof result.current.passkeyLogin>> | undefined;
    await act(async () => { outcome = await result.current.passkeyLogin(); });
    expect(outcome).toMatchObject({ success: false, error: 'No passkey for this address yet.' });
    expect(result.current.needsLogin).toBe(true);
    expect(recentPasswordSignIn()).toBe(false);
  });
});

describe('useAuth — the desktop app window signs itself in (Dec 24 2026)', () => {
  const KEY = 'k'.repeat(64);
  let windowCalls: Array<string | null> = [];

  function server(opts: { status: Record<string, unknown>; window: number; refresh?: number }) {
    windowCalls = [];
    return vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('/api/auth/status')) return new Response(JSON.stringify(opts.status));
      if (u.includes('/api/auth/window')) {
        windowCalls.push(new Headers(init?.headers).get('X-AASC-Window'));
        return opts.window === 200
          ? new Response(JSON.stringify({ success: true, expiresIn: 3600 }))
          : new Response(JSON.stringify({ success: false }), { status: opts.window });
      }
      if (u.includes('/api/auth/refresh')) return new Response('{}', { status: opts.refresh ?? 401 });
      return new Response('{}');
    });
  }
  function withKey(key: string | null) {
    vi.stubGlobal('electronAPI', { remotes: { windowKey: () => Promise.resolve(key) } });
    (window as unknown as { electronAPI: unknown }).electronAPI = { remotes: { windowKey: () => Promise.resolve(key) } };
  }

  beforeEach(() => { clearLocalStorage(); vi.useFakeTimers(); });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    delete (window as unknown as { electronAPI?: unknown }).electronAPI;
  });

  it('never shows the login screen in the app window: it signs in with the window key', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    withKey(KEY);
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: false }, window: 200 }));
    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(windowCalls).toEqual([KEY]);
    expect(result.current.needsLogin).toBe(false);
  });

  it('shows the login screen in a browser tab (no window key), and when the server refuses the key', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: false }, window: 200 }));
    const tab = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(windowCalls).toEqual([]);
    expect(tab.result.current.needsLogin).toBe(true);
    tab.unmount();

    withKey(KEY);
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: false }, window: 404 }));
    const refused = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(refused.result.current.needsLogin).toBe(true);
  });

  it('signs in again with the key when a refresh is refused, instead of asking for the password', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    withKey(KEY);
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: true }, window: 200, refresh: 401 }));
    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { await vi.advanceTimersByTimeAsync(3600 * 1000); });
    expect(windowCalls.length).toBeGreaterThan(0);
    expect(result.current.needsLogin).toBe(false);
  });

  it('signs in again with the key when the socket is refused (4001)', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    withKey(KEY);
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: true }, window: 200 }));
    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { document.dispatchEvent(new CustomEvent('ws-auth-failed')); await vi.advanceTimersByTimeAsync(0); });
    // Hooks rendered by earlier tests in this file still listen too; every call carries the key.
    expect(windowCalls.length).toBeGreaterThan(0);
    expect(windowCalls.every((k) => k === KEY)).toBe(true);
    expect(result.current.needsLogin).toBe(false);
  });

  it('takes the lists kept on this device with it when the Mac signs it out (4001)', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const { readList, saveList } = await import('@/lib/phoneListCache');
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: true }, window: 401 }));
    const { result } = renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    saveList('commands.claude|/p', ['rar']);
    await act(async () => { document.dispatchEvent(new CustomEvent('ws-auth-failed')); await vi.advanceTimersByTimeAsync(0); });
    expect(result.current.needsLogin).toBe(true);
    expect(readList('commands.claude|/p', (v) => v)).toBeNull();
  });

  it('keeps them when the sign-in can’t be renewed because the Mac can’t be reached', async () => {
    const { renderHook, act } = await import('@testing-library/react');
    const { useAuth } = await import('./useAuth');
    const { readList, saveList } = await import('@/lib/phoneListCache');
    vi.stubGlobal('fetch', server({ status: { passwordRequired: true, authenticated: true }, window: 401 }));
    renderHook(() => useAuth());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    saveList('commands.claude|/p', ['rar']);
    const offline = vi.fn(async () => { throw new TypeError('Load failed'); });
    vi.stubGlobal('fetch', offline);
    await act(async () => { await vi.advanceTimersByTimeAsync(3600 * 1000); });
    expect(offline).toHaveBeenCalled();
    expect(readList('commands.claude|/p', (v) => v)).toEqual(['rar']);
  });
});
